import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { tr } from "@/i18n/server-text";
import { aiModelFor, isAIAvailable, parseEmailToTask } from "@/lib/ai";
import {
  aiQuickClassify,
  getCachedClassification,
  updateClassificationCache,
} from "@/lib/ai/email-classifier";
import { detectInjectionAttempt, sanitizeForPrompt } from "@/lib/ai/sanitize";
import { analyzeAttachments } from "@/lib/ai/task-parser";
import { createAIMeter, logModelName, meterAI } from "@/lib/ai/usage";
import { resolvePrimaryOrgId } from "@/lib/auth/active-org";
import { db } from "@/lib/db";
import {
  aiProcessingLogs,
  emailFilterRules,
  emailIntegrations,
  emailSyncQueue,
  emailThreads,
  tasks,
  users,
} from "@/lib/db/schema";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { storeAttachments } from "@/lib/email/store-attachments";
import { toLocalDateStr } from "@/lib/format";
import { matchCustomer } from "@/lib/services/customer-matcher";
import type { EmailMessage } from "@/lib/services/imap-client";
import { ImapClientService } from "@/lib/services/imap-client";
import {
  hashSubjectDomain,
  resolveConversationId,
} from "@/lib/services/thread-resolver";
import { isDisposableEmail } from "@/lib/utils/email-blocklist";
import { decrypt, isEncrypted } from "@/lib/utils/encryption";
import { fitEmailToColumns } from "@/lib/workers/email-columns";
import { findNearDuplicateTaskId } from "@/lib/workers/email-near-duplicate";
import { failStaleProcessingJobs } from "@/lib/workers/email-sync-queue-maintenance";

const DEFAULT_SYNC_LOOKBACK_DAYS = 7;
const MATCH_CONFIDENCE_THRESHOLD = 0.5;
/** Så mange kørsler prøver en mail, der fejler, før den opgives. */
const MAX_EMAIL_ATTEMPTS = 3;
const MAX_INT4 = 2_147_483_647;

export type EmailSyncJobType = "incremental_sync" | "process_email";

export async function enqueueEmailSyncJob(
  userId: string,
  jobType: EmailSyncJobType,
  payload: Record<string, unknown> = {},
) {
  await db.insert(emailSyncQueue).values({
    userId,
    jobType,
    payload,
    status: "pending",
    priority: 5,
    scheduledFor: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

export async function processEmailSyncQueue(): Promise<{ processed: number }> {
  const now = new Date();

  // Et hængende `processing`-job blokerer planlæggeren for brugeren
  await failStaleProcessingJobs(db, now);

  // Cleanup completed/failed/cancelled jobs older than 7 days
  await db
    .delete(emailSyncQueue)
    .where(
      and(
        inArray(emailSyncQueue.status, ["completed", "failed", "cancelled"]),
        lte(
          emailSyncQueue.completedAt,
          new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
        ),
      ),
    );

  await enqueueDueIntegrations(now);
  const pending = await db.query.emailSyncQueue.findMany({
    where: and(
      eq(emailSyncQueue.status, "pending"),
      lte(emailSyncQueue.scheduledFor, now),
    ),
    orderBy: [asc(emailSyncQueue.priority), asc(emailSyncQueue.scheduledFor)],
    limit: 5,
  });

  let processed = 0;

  for (const job of pending) {
    const startedAt = new Date();
    // Kravet er selve opdateringen: to samtidige kørsler får ikke samme job.
    const [claimed] = await db
      .update(emailSyncQueue)
      .set({
        status: "processing",
        startedAt,
        attemptCount: sql`${emailSyncQueue.attemptCount} + 1`,
        updatedAt: startedAt,
      })
      .where(
        and(
          eq(emailSyncQueue.id, job.id),
          eq(emailSyncQueue.status, "pending"),
        ),
      )
      .returning({ id: emailSyncQueue.id });
    if (!claimed) continue;

    try {
      if (job.jobType === "incremental_sync") {
        const sinceDays = (job.payload as Record<string, unknown>)?.sinceDays as
          | number
          | undefined;
        await runIncrementalSync(job.userId, sinceDays);
      }

      await db
        .update(emailSyncQueue)
        .set({
          status: "completed",
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(emailSyncQueue.id, job.id));
      processed++;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      const stack = error instanceof Error ? error.stack : null;

      const [updated] = await db
        .update(emailSyncQueue)
        .set({
          status: "failed",
          errorMessage: message,
          errorStack: stack,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(emailSyncQueue.id, job.id))
        .returning({
          attemptCount: emailSyncQueue.attemptCount,
          max: emailSyncQueue.maxAttempts,
        });

      const attemptCount = updated?.attemptCount ?? job.attemptCount + 1;
      const maxAttempts = updated?.max ?? job.maxAttempts;

      if (attemptCount < maxAttempts) {
        const backoffMinutes =
          Math.min(60, 2 ** attemptCount) * (0.5 + Math.random() * 0.5);
        await db
          .update(emailSyncQueue)
          .set({
            status: "pending",
            scheduledFor: new Date(Date.now() + backoffMinutes * 60 * 1000),
            updatedAt: new Date(),
          })
          .where(eq(emailSyncQueue.id, job.id));
      }
    }
  }

  return { processed };
}

async function enqueueDueIntegrations(now: Date) {
  const integrations = await db.query.emailIntegrations.findMany({
    where: eq(emailIntegrations.syncEnabled, true),
  });

  for (const integration of integrations) {
    if (integration.syncDisabledUntil && integration.syncDisabledUntil > now) {
      continue;
    }

    const lastSync = integration.lastSyncedAt
      ? new Date(integration.lastSyncedAt)
      : null;
    const minutesSinceLastSync = lastSync
      ? (now.getTime() - lastSync.getTime()) / 60000
      : Infinity;

    if (minutesSinceLastSync < integration.syncFrequencyMinutes) {
      continue;
    }

    const existingJob = await db.query.emailSyncQueue.findFirst({
      where: and(
        eq(emailSyncQueue.userId, integration.userId),
        inArray(emailSyncQueue.status, ["pending", "processing"]),
      ),
      columns: { id: true },
    });

    if (existingJob) continue;

    await enqueueEmailSyncJob(integration.userId, "incremental_sync");
  }
}

/**
 * Quick domain lookup against client database.
 * Returns whether the sender domain belongs to a known client.
 */
async function quickDomainLookup(
  domain: string,
  userId: string,
  domainCache: Map<string, { isKnown: boolean; clientId: string | null }>,
): Promise<{ isKnown: boolean; clientId: string | null }> {
  const cached = domainCache.get(domain);
  if (cached) {
    return cached;
  }

  const result = await matchCustomer(`lookup@${domain}`, userId, {
    skipAi: true,
  });
  const entry = {
    isKnown: result.clientId !== null && result.confidence >= 0.6,
    clientId: result.clientId,
  };
  domainCache.set(domain, entry);
  return entry;
}

async function runIncrementalSync(
  userId: string,
  overrideSinceDays?: number,
): Promise<void> {
  const integration = await db.query.emailIntegrations.findFirst({
    where: eq(emailIntegrations.userId, userId),
  });

  if (!integration?.syncEnabled) {
    return;
  }

  if (
    integration.syncDisabledUntil &&
    integration.syncDisabledUntil > new Date()
  ) {
    return;
  }

  const user = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: {
      id: true,
      aiEmailProcessing: true,
      aiAutonomyLevel: true,
    },
  });

  if (!user) {
    return;
  }

  // Resolve org for task inserts
  const orgId = await resolvePrimaryOrgId({ db, userId });
  // AI-kald sker under samme organisation som opgaven, mailen lander i:
  // det er den organisations samtykke, der gælder (#1355). Nye opgaver lander
  // i orgId; svar i en eksisterende tråd følger trådens opgave (se løkken).

  const decryptedPassword = decrypt(integration.imapPassword);
  if (isEncrypted(decryptedPassword)) {
    throw new Error(
      "IMAP password could not be decrypted — encryption key may have changed",
    );
  }

  const connect = () =>
    new ImapClientService({
      host: integration.imapHost,
      port: integration.imapPort,
      user: integration.imapUsername,
      password: decryptedPassword,
      tls: integration.imapUseSSL,
      mailbox: integration.targetMailbox,
    });
  const client = connect();

  const startedAt = new Date();
  let processedCount = 0;

  // Write heartbeat at sync start
  await db
    .update(emailIntegrations)
    .set({ lastHeartbeat: startedAt })
    .where(eq(emailIntegrations.id, integration.id));

  try {
    // F3: UID-based fetch if uidValidity matches, else date-based fallback
    // Dato-vejen bruges første gang, ved nyt uidValidity og ved et bedt
    // tilbageblik; den gemmer, hvor UID-vejen fortsætter.
    const sinceDate = overrideSinceDays
      ? new Date(Date.now() - overrideSinceDays * 24 * 60 * 60 * 1000)
      : integration.lastSyncedAt
        ? new Date(integration.lastSyncedAt)
        : new Date(
            Date.now() - DEFAULT_SYNC_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
          );
    let fetched =
      !overrideSinceDays &&
      integration.uidValidity &&
      integration.highestProcessedUid
        ? await client.fetchNewEmailsByUid(integration.highestProcessedUid)
        : null;
    if (!fetched || fetched.uidValidity !== integration.uidValidity) {
      // En ny klient: imapflow kan ikke forbinde igen efter logout.
      fetched = await (fetched ? connect() : client).fetchNewEmails(sinceDate);
    }
    const emails = fetched.messages;
    let highestUid = fetched.highestUid;

    // F4: Domain cache for known customer fast-path
    const domainCache = new Map<
      string,
      { isKnown: boolean; clientId: string | null }
    >();

    const handleEmail = async (email: EmailMessage): Promise<void> => {
      const senderEmail = email.from.email.toLowerCase();
      const senderDomain = senderEmail.split("@")[1] || "";

      // F4: Quick domain lookup for known customers
      const domainInfo = await quickDomainLookup(
        senderDomain,
        userId,
        domainCache,
      );
      let isKnownCustomer = domainInfo.isKnown;

      // Even from known customer domains, skip automated/noreply senders
      if (isKnownCustomer) {
        const automatedSenderPatterns = [
          /^(noreply|no-reply|donotreply|wordpress|backup|alert|monitor|cron|daemon|system|mailer-daemon|postmaster)@/i,
          /wordpress@/i,
          /wpvivid/i,
          /wordfence/i,
        ];

        const isAutomatedSender = automatedSenderPatterns.some((p) =>
          p.test(senderEmail),
        );

        // Also check subject for automated alert patterns
        const automatedSubjectPatterns = [
          /\[.*\]\s*(Advarsel|Warning|Alert|Backup|Error)/i,
          /Backup (Failed|Completed|Succeeded)/i,
          /Advarsel om filændring/i,
          /Wordfence/i,
          /Administrator Toolkit/i,
          /Uptime (Monitoring|Alert)/i,
        ];

        const isAutomatedSubject = automatedSubjectPatterns.some((p) =>
          p.test(email.subject),
        );

        if (isAutomatedSender || isAutomatedSubject) {
          // Don't fast-track — run through normal classification pipeline instead
          isKnownCustomer = false;
        }
      }

      // Client domains only mode: skip emails from non-client domains
      if (integration.clientDomainsOnly && !isKnownCustomer) {
        return;
      }

      // For unknown senders: full filter pipeline
      if (!isKnownCustomer) {
        if (!passesEmailFilters(integration, email.from.email, email.subject)) {
          return;
        }
        const passesLearned = await passesLearnedRules(
          userId,
          email.from.email,
          email.subject,
        );
        if (!passesLearned) {
          return;
        }
      }

      // Dedup check
      const existing = await db.query.emailThreads.findFirst({
        where: and(
          eq(emailThreads.userId, userId),
          eq(emailThreads.messageId, email.messageId),
        ),
      });
      if (existing) {
        return;
      }

      // F2: Resolve conversation/thread
      const { conversationId, existingTaskId, threadPosition } =
        await resolveConversationId(email, userId);

      // Svar i en eksisterende tråd opdaterer en opgave, der kan ligge i en
      // anden organisation end orgId: dens samtykke og kunder gælder (#1355)
      const threadTask = existingTaskId
        ? await db.query.tasks.findFirst({
            where: eq(tasks.id, existingTaskId),
            columns: { organizationId: true },
          })
        : undefined;
      const emailAiContext = {
        userId,
        orgId: threadTask ? (threadTask.organizationId ?? null) : orgId,
      };

      // Injection detection (always runs, even for known customers)
      const parseStart = Date.now();
      const injectionDetected =
        detectInjectionAttempt(email.subject) ||
        detectInjectionAttempt(email.bodyText);

      if (injectionDetected) {
        await db.insert(aiProcessingLogs).values({
          userId,
          organizationId: emailAiContext.orgId,
          sourceType: "email",
          sourceId: email.messageId,
          operation: "parse_email",
          model: "rule-based",
          inputData: {
            subject: email.subject,
            from: email.from.email,
            bodyLength: email.bodyText.length,
          },
          outputData: null,
          confidence: null,
          status: "rejected",
          errorMessage: "Prompt injection suspected",
          processingTimeMs: Date.now() - parseStart,
        });

        // The mail is still handled, but by rules only and with clean content
        email.subject = sanitizeForPrompt(email.subject, {
          maxLength: 500,
          allowNewlines: false,
          context: "email-subject",
        });
        email.bodyText = sanitizeForPrompt(email.bodyText, {
          maxLength: 5000,
          allowNewlines: true,
          context: "email-body",
        });
        console.warn(
          `[EmailSync] Injection suspected in mail ${email.messageId} — content sanitized, AI skipped`,
        );
      }

      const shouldUseAI =
        user.aiEmailProcessing &&
        user.aiAutonomyLevel !== "manual" &&
        !injectionDetected &&
        // Mailindhold er kundedata: kun med org-samtykke og en model (#1355)
        (await isAIAvailable(emailAiContext));
      // Den faktiske model til aiProcessingLogs (ikke en fast OpenAI-model)
      const aiModel = shouldUseAI
        ? logModelName((await aiModelFor(emailAiContext)) ?? "unknown")
        : "rule-based";
      const parseMeter = createAIMeter();

      let parsed: Awaited<ReturnType<typeof parseEmailToTask>>;
      let senderPriority: "high" | "normal" = "normal";

      if (isKnownCustomer) {
        // F4: Fast-path for known customers — skip classification, always create task
        senderPriority = "high";
        parsed = await meterAI(parseMeter, () =>
          parseEmailToTask(
            {
              subject: email.subject,
              body: email.bodyText,
              from: email.from.email,
              receivedAt: email.receivedDate.toISOString(),
              headers: email.headers,
            },
            shouldUseAI ? emailAiContext : undefined,
          ),
        );
      } else {
        // Pre-fetch sender reputation for rule-based classification
        const cachedReputation = await getCachedClassification(
          userId,
          senderDomain,
        );

        parsed = await meterAI(parseMeter, () =>
          parseEmailToTask(
            {
              subject: email.subject,
              body: email.bodyText,
              from: email.from.email,
              receivedAt: email.receivedDate.toISOString(),
              headers: email.headers,
            },
            shouldUseAI ? emailAiContext : undefined,
            { senderReputation: cachedReputation },
          ),
        );

        // F1: AI fallback for uncertain classifications
        if (
          parsed.isUncertain &&
          parsed.isActionable &&
          user.aiEmailProcessing &&
          shouldUseAI
        ) {
          try {
            // Use pre-fetched cache
            if (cachedReputation) {
              if (!cachedReputation.actionable) {
                parsed = { ...parsed, isActionable: false };
              }
            } else {
              // AI quick classify
              const classifyMeter = createAIMeter();
              const aiResult = await meterAI(classifyMeter, () =>
                aiQuickClassify(
                  email.subject,
                  email.bodyText.slice(0, 300),
                  email.from.email,
                  emailAiContext,
                ),
              );

              // Update cache
              await updateClassificationCache(
                userId,
                senderDomain,
                aiResult.actionable,
                aiResult.confidence,
              );

              if (!aiResult.actionable) {
                parsed = { ...parsed, isActionable: false };
              }

              // Log AI classification
              await db.insert(aiProcessingLogs).values({
                userId,
                sourceType: "email",
                sourceId: email.messageId,
                operation: "quick_classify",
                organizationId: emailAiContext.orgId,
                model: aiModel,
                tokenCount: classifyMeter.tokens,
                inputData: {
                  subject: email.subject,
                  from: email.from.email,
                  bodyLength: email.bodyText.length,
                },
                outputData: aiResult,
                confidence: String(aiResult.confidence),
                status: aiResult.actionable ? "success" : "skipped",
                processingTimeMs: Date.now() - parseStart,
              });
            }
          } catch {
            // AI fallback failed — treat as actionable (current behavior)
          }
        }
      }

      const matched = isKnownCustomer
        ? {
            clientId: domainInfo.clientId,
            confidence: 0.9,
            matchReason: "domain_cache",
          }
        : await matchCustomer(email.from.email, emailAiContext, {
            skipAi: injectionDetected,
          });

      const storedAttachments = await storeAttachments(
        email.attachments,
        email.messageId,
      );

      // Opgaven og tråden sammen: tråden er det, der kender mailen næste gang,
      // så en opgave uden tråd ville blive lavet igen.
      await db.transaction(async (tx) => {
        let taskId = existingTaskId;

        // F2: If this email belongs to an existing thread, update the task instead of creating
        if (existingTaskId) {
          const existingTask = await tx.query.tasks.findFirst({
            where: eq(tasks.id, existingTaskId),
            columns: {
              priority: true,
              status: true,
              threadEmailCount: true,
              lastThreadUpdate: true,
              description: true,
            },
          });

          const updates: Record<string, unknown> = {
            threadEmailCount: sql`COALESCE(${tasks.threadEmailCount}, 1) + 1`,
            lastThreadUpdate: new Date(),
            updatedAt: new Date(),
          };

          // K1: Priority escalation — only for non-automated emails, max once per 24h
          const isAutoReply =
            email.headers.autoSubmitted !== null ||
            email.headers.xAutoResponseSuppress !== null ||
            email.headers.precedence === "bulk";

          const lastUpdate = existingTask?.lastThreadUpdate
            ? new Date(existingTask.lastThreadUpdate).getTime()
            : 0;
          const hoursSinceLastEscalation =
            (Date.now() - lastUpdate) / (1000 * 60 * 60);

          if (
            existingTask &&
            existingTask.status !== "done" &&
            existingTask.priority &&
            !isAutoReply &&
            hoursSinceLastEscalation >= 24
          ) {
            const escalation: Record<string, string> = {
              low: "medium",
              medium: "high",
              high: "urgent",
            };
            const newPriority =
              escalation[existingTask.priority] || existingTask.priority;
            if (newPriority !== existingTask.priority) {
              updates.priority = newPriority;
            }
          }

          // K2: Thread summary — bounded to prevent unlimited growth
          const emailCount = (existingTask?.threadEmailCount ?? 1) + 1;
          const currentDescLen = existingTask?.description?.length ?? 0;
          if (currentDescLen < 8000) {
            const summaryLine = `\n\n---\n📧 ${emailCount} emails i tråden. Seneste (${toLocalDateStr(email.receivedDate)}): ${email.subject}`;
            updates.description = sql`COALESCE(${tasks.description}, '') || ${summaryLine}`;
          }

          await tx
            .update(tasks)
            .set(updates)
            .where(eq(tasks.id, existingTaskId));
        } else if (parsed.isActionable) {
          // Near-duplicate detection: same sender + similar subject within 10 minutes
          const tenMinutesAgo = new Date(
            email.receivedDate.getTime() - 10 * 60 * 1000,
          );
          const dupHash = hashSubjectDomain(email.subject, senderDomain);
          // Kun i den organisation, hvis AI-samtykke mailen er behandlet under
          // og som en ny opgave ville blive oprettet i (#1355)
          const nearDuplicateTaskId = await findNearDuplicateTaskId(tx, {
            userId,
            orgId: emailAiContext.orgId,
            subjectDomainHash: dupHash,
            since: tenMinutesAgo,
          });
          const nearDuplicate = nearDuplicateTaskId
            ? { taskId: nearDuplicateTaskId }
            : undefined;

          if (nearDuplicate?.taskId) {
            // Merge into existing task instead of creating new
            await tx
              .update(tasks)
              .set({
                threadEmailCount: sql`COALESCE(${tasks.threadEmailCount}, 1) + 1`,
                lastThreadUpdate: new Date(),
                updatedAt: new Date(),
              })
              .where(eq(tasks.id, nearDuplicate.taskId));
            taskId = nearDuplicate.taskId;
          }

          if (!nearDuplicate?.taskId) {
            // Attachment-aware prioritization
            const attachmentHint = analyzeAttachments(
              email.attachments.map((a) => ({
                filename: a.filename,
                contentType: a.contentType,
                size: a.size,
              })),
            );

            let taskTitle = parsed.title;
            let taskPriority = parsed.priority;

            if (
              attachmentHint.titlePrefix &&
              !taskTitle.toLowerCase().includes("faktura") &&
              !taskTitle.toLowerCase().includes("kontrakt")
            ) {
              taskTitle = `${attachmentHint.titlePrefix}${taskTitle}`;
            }
            if (attachmentHint.priorityBoost) {
              const priorityOrder = ["low", "medium", "high", "urgent"];
              const currentIdx = priorityOrder.indexOf(taskPriority);
              const boostIdx = priorityOrder.indexOf(
                attachmentHint.priorityBoost,
              );
              if (boostIdx > currentIdx) {
                taskPriority =
                  attachmentHint.priorityBoost as typeof taskPriority;
              }
            }

            const maxPositionResult = await tx
              .select({ maxPos: sql<number>`COALESCE(MAX(position), 0)` })
              .from(tasks)
              .where(eq(tasks.userId, userId));
            const position = (maxPositionResult[0]?.maxPos ?? 0) + 1;

            const [createdTask] = await tx
              .insert(tasks)
              .values({
                userId,
                organizationId: orgId,
                title: taskTitle.slice(0, 255),
                description:
                  parsed.description || email.bodyText.slice(0, 2000),
                priority: taskPriority,
                deadline: parsed.deadline ? new Date(parsed.deadline) : null,
                estimatedMinutes: parsed.estimatedMinutes || null,
                status: "backlog",
                position,
                sourceType: "email",
                sourceId: email.messageId,
                aiConfidence: String(parsed.confidence),
                aiProcessedAt: new Date(),
                aiSuggestedClient: matched.clientId,
                clientId:
                  matched.clientId &&
                  matched.confidence >= MATCH_CONFIDENCE_THRESHOLD
                    ? matched.clientId
                    : null,
              })
              .returning({ id: tasks.id });

            taskId = createdTask.id;
          } // end !nearDuplicate
        }

        // Store email thread record with F2 conversation tracking
        // senderDomain already defined above in the loop
        await tx.insert(emailThreads).values({
          userId,
          taskId,
          messageId: email.messageId,
          threadId: email.threadId,
          inReplyTo: email.inReplyTo || null,
          references: email.references,
          conversationId,
          threadPosition,
          senderPriority,
          subject: email.subject,
          fromEmail: email.from.email,
          fromName: email.from.name || null,
          toEmails: email.to,
          ccEmails: email.cc,
          receivedDate: email.receivedDate,
          bodyText: email.bodyText,
          bodyHtml: email.bodyHtml,
          attachments: storedAttachments,
          isProcessed: true,
          matchedClientId: matched.clientId,
          matchConfidence: String(matched.confidence),
          subjectDomainHash: hashSubjectDomain(email.subject, senderDomain),
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      });

      await db.insert(aiProcessingLogs).values({
        userId,
        sourceType: "email",
        sourceId: email.messageId,
        operation: "parse_email",
        organizationId: emailAiContext.orgId,
        model: aiModel,
        tokenCount: parseMeter.tokens,
        inputData: {
          subject: email.subject,
          from: email.from.email,
          bodyLength: email.bodyText.length,
          isKnownCustomer,
          senderPriority,
        },
        outputData: parsed,
        confidence: String(parsed.confidence),
        status: parsed.isActionable ? "success" : "skipped",
        processingTimeMs: Date.now() - parseStart,
      });

      processedCount++;
    };

    for (const email of emails) {
      try {
        fitEmailToColumns(email);
        await handleEmail(email);
      } catch (error) {
        // Én mail må ikke spærre for resten. Den prøves igen i de næste
        // kørsler og opgives efter MAX_EMAIL_ATTEMPTS.
        const attempts = await recordEmailFailure(userId, email, error);
        if (attempts < MAX_EMAIL_ATTEMPTS && email.uid) {
          highestUid = Math.min(highestUid, email.uid - 1);
        }
      }
    }

    // Update integration with sync results and UID tracking
    const updateData: Record<string, unknown> = {
      lastSyncedAt: startedAt,
      lastSyncStatus: "success",
      lastSyncError: null,
      processedEmailsCount: sql`${emailIntegrations.processedEmailsCount} + ${processedCount}`,
      consecutiveSyncFailures: 0,
      syncDisabledUntil: null,
      lastHeartbeat: new Date(),
      updatedAt: new Date(),
    };

    // UID'er er 32-bit uden fortegn, kolonnerne er med. Uden for området
    // bruges dato-vejen fortsat.
    if (
      fetched.uidValidity > 0 &&
      highestUid > 0 &&
      Math.max(fetched.uidValidity, highestUid) <= MAX_INT4
    ) {
      updateData.uidValidity = fetched.uidValidity;
      updateData.highestProcessedUid = highestUid;
    }

    await db
      .update(emailIntegrations)
      .set(updateData)
      .where(eq(emailIntegrations.id, integration.id));
  } catch (error) {
    // SSRF-værnet ved forbindelsen: teksten vises i indstillingerne, så den
    // gemmes på ejerens sprog. Andre IMAP-fejl gemmes som biblioteket gav dem.
    const message =
      (error as { code?: string } | null)?.code === "ESSRFBLOCKED"
        ? await tr(
            "serverErrors",
            "emailIntegration.hostBlocked",
            undefined,
            await getRecipientLocale({ userId: integration.userId }),
          )
        : error instanceof Error
          ? error.message
          : "Unknown error";

    const [updatedIntegration] = await db
      .update(emailIntegrations)
      .set({
        lastSyncStatus: "error",
        lastSyncError: message,
        consecutiveSyncFailures: sql`${emailIntegrations.consecutiveSyncFailures} + 1`,
        lastHeartbeat: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(emailIntegrations.id, integration.id))
      .returning({
        consecutiveSyncFailures: emailIntegrations.consecutiveSyncFailures,
      });

    // Circuit breaker: disable sync temporarily after repeated failures
    const failures = updatedIntegration?.consecutiveSyncFailures ?? 0;
    if (failures >= 3) {
      const backoffMinutes = Math.min(
        60 * 24, // max 24 hours
        5 * 2 ** (failures - 3), // 5, 10, 20, 40, 80... minutes
      );
      const disableUntil = new Date(Date.now() + backoffMinutes * 60 * 1000);

      await db
        .update(emailIntegrations)
        .set({ syncDisabledUntil: disableUntil })
        .where(eq(emailIntegrations.id, integration.id));

      console.warn(
        `[EmailSync] Integration ${integration.id} disabled until ${disableUntil.toISOString()} after ${failures} consecutive failures`,
      );
    }

    throw error;
  }
}

/** Gem den fejlede mail, og svar, hvor mange gange den nu er fejlet. */
async function recordEmailFailure(
  userId: string,
  email: EmailMessage,
  error: unknown,
): Promise<number> {
  const message = error instanceof Error ? error.message : "Unknown error";
  console.error(`[EmailSync] Mail with UID ${email.uid} failed: ${message}`);
  await db.insert(aiProcessingLogs).values({
    userId,
    sourceType: "email",
    sourceId: email.messageId.slice(0, 255),
    operation: "sync_email",
    model: "rule-based",
    status: "error",
    errorMessage: message,
  });
  return db.$count(
    aiProcessingLogs,
    and(
      eq(aiProcessingLogs.userId, userId),
      eq(aiProcessingLogs.operation, "sync_email"),
      eq(aiProcessingLogs.sourceId, email.messageId.slice(0, 255)),
    ),
  );
}

async function passesLearnedRules(
  userId: string,
  fromEmail: string,
  subject: string,
): Promise<boolean> {
  const rules = await db.query.emailFilterRules.findMany({
    where: and(
      eq(emailFilterRules.userId, userId),
      eq(emailFilterRules.isActive, true),
    ),
    columns: { id: true, ruleType: true, pattern: true },
  });

  const sender = fromEmail.toLowerCase();
  const lowerSubject = subject.toLowerCase();
  const senderDomain = sender.split("@")[1] || "";

  for (const rule of rules) {
    let matched = false;
    switch (rule.ruleType) {
      case "sender_email":
        matched = sender === rule.pattern;
        break;
      case "sender_domain":
        matched =
          senderDomain === rule.pattern ||
          senderDomain.endsWith(`.${rule.pattern}`);
        break;
      case "subject_contains":
        matched = lowerSubject.includes(rule.pattern);
        break;
    }

    if (matched) {
      // Increment match count async (fire-and-forget)
      db.update(emailFilterRules)
        .set({
          matchCount: sql`${emailFilterRules.matchCount} + 1`,
          lastMatchedAt: new Date(),
        })
        .where(eq(emailFilterRules.id, rule.id))
        .catch(() => {});
      return false;
    }
  }

  return true;
}

function passesEmailFilters(
  integration: typeof emailIntegrations.$inferSelect,
  fromEmail: string,
  subject?: string,
): boolean {
  const sender = fromEmail.toLowerCase();
  const subjectText = subject?.toLowerCase() || "";

  // Block disposable/temporary email addresses
  if (isDisposableEmail(sender)) {
    return false;
  }

  if (
    integration.senderBlacklist?.some((blocked) =>
      sender.includes(blocked.toLowerCase()),
    )
  ) {
    return false;
  }

  if (
    integration.senderWhitelist &&
    integration.senderWhitelist.length > 0 &&
    !integration.senderWhitelist.some((allowed) =>
      sender.includes(allowed.toLowerCase()),
    )
  ) {
    return false;
  }

  if (integration.subjectFilters && integration.subjectFilters.length > 0) {
    const hasMatch = integration.subjectFilters.some((pattern) => {
      const trimmed = pattern.trim();
      if (!isSafeSubjectFilter(trimmed)) {
        return false;
      }
      try {
        return new RegExp(trimmed, "i").test(subjectText);
      } catch {
        return false;
      }
    });
    if (!hasMatch) {
      return false;
    }
  }

  return true;
}

const MAX_SUBJECT_FILTER_LENGTH = 120;
const UNSAFE_REGEX_PATTERN =
  /(\([^)]*[+*][^)]*\)[+*{])|(\.\*){2,}|(\+|\*){2,}|\{\d+,\d*\}\s*[+*]/;

function isSafeSubjectFilter(pattern: string): boolean {
  if (!pattern) return false;
  if (pattern.length > MAX_SUBJECT_FILTER_LENGTH) return false;
  if (UNSAFE_REGEX_PATTERN.test(pattern)) return false;
  return true;
}

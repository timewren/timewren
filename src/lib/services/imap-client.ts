import type { LookupFunction } from "node:net";
import { isIP } from "node:net";
import { ImapFlow } from "imapflow";
import type {
  AddressObject,
  EmailAddress,
  Headers,
  StructuredHeader,
} from "mailparser";
import { simpleParser } from "mailparser";
import { createSafeLookup } from "@/lib/utils/pinned-fetch";
import { isBlockedAddress } from "@/lib/utils/ssrf-protection";

export interface ImapConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  tls: boolean;
  mailbox: string;
}

export interface EmailMessage {
  messageId: string;
  uid?: number;
  threadId?: string | null;
  inReplyTo?: string | null;
  references: string[];
  subject: string;
  from: { email: string; name?: string | null };
  to: string[];
  cc: string[];
  receivedDate: Date;
  bodyText: string;
  bodyHtml: string;
  attachments: {
    filename: string;
    contentType: string;
    size: number;
    content?: Buffer;
  }[];
  headers: {
    listUnsubscribe?: string | null;
    precedence?: string | null;
    autoSubmitted?: string | null;
    xAutoResponseSuppress?: string | null;
    xMailer?: string | null;
    contentType?: string | null;
    xSpamStatus?: string | null;
    xSpamScore?: string | null;
    xSpamFlag?: string | null;
    returnPath?: string | null;
  };
}

export interface UidFetchResult {
  messages: EmailMessage[];
  uidValidity: number;
  highestUid: number;
}

export class ImapClientService {
  private client: ImapFlow;
  private mailbox: string;
  private port: number;
  private host: string;
  private blockedHostError: Error | null;

  /**
   * Hosten blev SSRF-tjekket, da den blev gemt, men DNS kan svare anderledes
   * nu (rebinding). Derfor afvises interne adresser også ved selve
   * forbindelsen: en IP-literal tjekkes direkte, et navn via `lookup`, så den
   * adresse, der kontrolleres, er den, der forbindes til. `options.lookup`
   * findes kun til tests.
   */
  constructor(config: ImapConfig, options: { lookup?: LookupFunction } = {}) {
    this.mailbox = config.mailbox;
    this.port = config.port;
    this.host = config.host;
    this.blockedHostError = null;
    if (isIP(config.host) && isBlockedAddress(config.host)) {
      // Samme kode som createSafeLookup, så kalderen kan oversætte begge
      const error: NodeJS.ErrnoException = new Error(
        `IMAP host blocked: ${config.host} is an internal address`,
      );
      error.code = "ESSRFBLOCKED";
      this.blockedHostError = error;
    }
    this.client = new ImapFlow({
      host: config.host,
      port: config.port,
      secure: config.tls,
      // ImapFlow fletter `tls` ind i både net.connect og tls.connect
      tls: {
        lookup:
          options.lookup ?? createSafeLookup(undefined, undefined, "IMAP host"),
      },
      auth: {
        user: config.user,
        pass: config.password,
      },
      // The customer's mail server does not need our kernel version.
      clientInfo: { "os-version": false },
      logger: false,
      connectionTimeout: 15_000,
    });
    // Without a listener, a reset connection is an unhandled error event and
    // ends the process. The call in progress still rejects on its own.
    this.client.on("error", (err: Error & { code?: string }) => {
      console.error(`[IMAP] Connection error: ${err.code ?? err.name}`);
    });
  }

  /** IP-literaler slås ikke op (lookup kaldes ikke); de tjekkes her */
  private async connect(): Promise<void> {
    if (this.blockedHostError) throw this.blockedHostError;
    await this.client.connect();
  }

  async testConnection(): Promise<void> {
    try {
      await this.connect();
    } catch (err) {
      const code =
        err instanceof Error ? (err as { code?: string }).code : undefined;
      if (code === "ETIMEDOUT" || code === "ECONNREFUSED") {
        throw new Error(
          `Could not connect to IMAP server (${code}). Check that the host and port are correct, and that outgoing port ${this.port} is not blocked by a firewall.`,
        );
      }
      if (err instanceof Error && !err.message) {
        throw new Error(
          code
            ? `Could not connect to IMAP server (${code})`
            : "Could not connect to IMAP server — check host, port, and TLS settings",
        );
      }
      throw err;
    }
    try {
      const lock = await this.client.getMailboxLock(this.mailbox);
      lock.release();
    } finally {
      await this.client.logout();
    }
  }

  /** Mails from the date on, and where the next run can continue by UID. */
  async fetchNewEmails(sinceDate: Date): Promise<UidFetchResult> {
    await this.connect();

    try {
      const lock = await this.client.getMailboxLock(this.mailbox);
      try {
        const { uidValidity, uidNext } = this.mailboxState();
        const uids =
          (await this.client.search({ since: sinceDate }, { uid: true })) || [];
        const messages =
          uids.length > 0 ? await this.parseMessages(uids, uidValidity) : [];
        return {
          messages,
          uidValidity,
          // Older mail than `sinceDate` is left out on purpose.
          highestUid: Math.max(uidNext - 1, 0, ...uids),
        };
      } finally {
        lock.release();
      }
    } finally {
      await this.client.logout();
    }
  }

  async fetchNewEmailsByUid(sinceUid: number): Promise<UidFetchResult> {
    await this.connect();

    try {
      const lock = await this.client.getMailboxLock(this.mailbox);
      try {
        const { uidValidity } = this.mailboxState();

        // Search for UIDs greater than sinceUid
        const searchUid = sinceUid + 1;
        // Without `uid: true` the answer is sequence numbers, not UIDs.
        const uids = await this.client.search(
          { uid: `${searchUid}:*` },
          { uid: true },
        );

        // Filter out sinceUid itself (IMAP * can match the last UID)
        const filteredUids = Array.isArray(uids)
          ? uids.filter((u: number) => u > sinceUid)
          : [];

        if (filteredUids.length === 0) {
          return { messages: [], uidValidity, highestUid: sinceUid };
        }

        const messages = await this.parseMessages(filteredUids, uidValidity);
        const highestUid = Math.max(sinceUid, ...filteredUids);

        return { messages, uidValidity, highestUid };
      } finally {
        lock.release();
      }
    } finally {
      await this.client.logout();
    }
  }

  private mailboxState(): { uidValidity: number; uidNext: number } {
    const mb = this.client.mailbox;
    if (!mb || typeof mb !== "object") return { uidValidity: 0, uidNext: 0 };
    return {
      uidValidity: Number(mb.uidValidity ?? 0),
      uidNext: Number(mb.uidNext ?? 0),
    };
  }

  private async parseMessages(
    uids: number[],
    uidValidity: number,
  ): Promise<EmailMessage[]> {
    const messages: EmailMessage[] = [];

    for await (const msg of this.client.fetch(
      uids,
      {
        envelope: true,
        source: true,
        uid: true,
        flags: true,
      },
      { uid: true },
    )) {
      if (!msg.source) continue;

      // A mail that cannot be parsed stays that way, so it must not stop the
      // others.
      const parsed = await simpleParser(msg.source).catch((err: unknown) => {
        console.error(
          `[IMAP] Could not parse mail with UID ${msg.uid}:`,
          err instanceof Error ? err.name : "unknown error",
        );
        return null;
      });
      if (!parsed) continue;

      const from = parsed.from?.value?.[0];
      const to = flattenAddressObjects(parsed.to);
      const cc = flattenAddressObjects(parsed.cc);

      // Message-ID is optional. The UID is unique in the mailbox as long as
      // uidValidity is the same, so it recognises the mail on the next run.
      const messageId =
        parsed.messageId ||
        msg.envelope?.messageId ||
        `<no-message-id.${uidValidity}.${msg.uid}@${this.host}>`;

      const threadId = getHeaderValue(parsed.headers, "x-gm-thrid");
      const inReplyTo = parsed.inReplyTo || null;
      const references = Array.isArray(parsed.references)
        ? parsed.references
        : parsed.references
          ? [parsed.references]
          : [];

      const attachments = (parsed.attachments || []).map((attachment) => ({
        filename: attachment.filename || "attachment",
        contentType: attachment.contentType || "application/octet-stream",
        size: attachment.size || 0,
        content: attachment.content,
      }));

      const normalizeAddresses = (entries: EmailAddress[]) =>
        entries
          .map((entry) => entry.address?.trim())
          .filter((address): address is string => Boolean(address));

      messages.push({
        messageId,
        uid: msg.uid,
        threadId,
        inReplyTo,
        references,
        subject: parsed.subject || "(uden emne)",
        from: {
          email: from?.address || "",
          name: from?.name || null,
        },
        to: normalizeAddresses(to),
        cc: normalizeAddresses(cc),
        receivedDate: parsed.date || new Date(),
        bodyText: parsed.text || "",
        bodyHtml: parsed.html ? String(parsed.html) : "",
        attachments,
        headers: {
          listUnsubscribe: getHeaderValue(parsed.headers, "list-unsubscribe"),
          precedence: getHeaderValue(parsed.headers, "precedence"),
          autoSubmitted: getHeaderValue(parsed.headers, "auto-submitted"),
          xAutoResponseSuppress: getHeaderValue(
            parsed.headers,
            "x-auto-response-suppress",
          ),
          xMailer: getHeaderValue(parsed.headers, "x-mailer"),
          contentType: getHeaderValue(parsed.headers, "content-type"),
          xSpamStatus: getHeaderValue(parsed.headers, "x-spam-status"),
          xSpamScore:
            getHeaderValue(parsed.headers, "x-spam-score") ||
            getHeaderValue(parsed.headers, "x-rspamd-score"),
          xSpamFlag: getHeaderValue(parsed.headers, "x-spam-flag"),
          returnPath: getHeaderValue(parsed.headers, "return-path"),
        },
      });
    }

    return messages;
  }
}

function flattenAddressObjects(
  input?: AddressObject | AddressObject[],
): EmailAddress[] {
  if (!input) {
    return [];
  }

  const list = Array.isArray(input) ? input : [input];
  return list.flatMap((entry) => entry.value ?? []);
}

function getHeaderValue(headers: Headers, name: string): string | null {
  const value = headers.get(name);
  if (!value) return null;

  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === "string" ? first : null;
  }

  if (isStructuredHeader(value)) {
    return value.value ?? null;
  }

  return null;
}

function isStructuredHeader(value: unknown): value is StructuredHeader {
  return (
    typeof value === "object" &&
    value !== null &&
    "value" in value &&
    typeof (value as { value?: unknown }).value === "string"
  );
}

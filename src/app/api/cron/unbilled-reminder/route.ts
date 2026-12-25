import { and, eq, sql } from "drizzle-orm";
import { toIntlLocale } from "@/i18n/format-locale";
import { usersWithUnbilledTime } from "@/lib/cron/candidates";
import { getUserOrgId } from "@/lib/cron/get-user-org";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { emailPreferences, notificationChannels, users } from "@/lib/db/schema";
import {
  formatMailHours,
  mailT,
  normalizeMailLocale,
} from "@/lib/email/locale";
import { wasEmailSentRecently } from "@/lib/email/logger";
import { sendUnbilledReminderEmail } from "@/lib/email/reports";
import {
  sendDiscordMessage,
  sendSlackMessage,
} from "@/lib/integrations/notifications";
import { loadUnbilledByClient } from "@/lib/invoicing/unbilled";
import { isChannelActiveToday } from "@/lib/notifications";
import {
  normalizeUnbilledReminderFrequency,
  shouldSendUnbilledReminder,
} from "@/lib/notifications/unbilled-reminder";
import {
  unbilledReminderFigures,
  unbilledReminderRowLabel,
} from "@/lib/notifications/unbilled-reminder-figures";
import { decryptChannelWebhooks } from "@/lib/notifications/webhook-secrets";
import {
  type CronFailure,
  captureCronErrors,
  cronErrorText,
  cronFailure,
} from "@/lib/utils/sentry";

// Cron schedule: 0 10 * * * (dagligt kl. 10 UTC). Hvem der faktisk får mail
// i dag afgøres pr. bruger af emailPreferences.unbilledReminderFrequency
// (daily = hver hverdag, weekly = fredag, monthly = sidste hverdag i måneden).

// Discord tillader 4096 tegn i beskrivelsen og Slack 3000 i en sektion.
// Kundenavne er den eneste del uden fast længde.
const MAX_NAME_IN_CHAT = 100;
const shortName = (name: string) => {
  const chars = [...name];
  return chars.length > MAX_NAME_IN_CHAT
    ? `${chars.slice(0, MAX_NAME_IN_CHAT - 1).join("")}…`
    : name;
};

export const GET = withCronLogging("unbilled-reminder", async (_request) => {
  // Kun brugere, der ikke har fravalgt påmindelsen (ingen prefs-række eller
  // NULL tæller som til, som i løkken), og kun de kolonner, løkken bruger —
  // ikke hele user-rækken med credentials (#1115).
  const usersWithPrefs = await db
    .select({
      user: {
        id: users.id,
        email: users.email,
        name: users.name,
        locale: users.locale,
        timezone: users.timezone,
      },
      prefs: {
        unbilledReminder: emailPreferences.unbilledReminder,
        unbilledReminderFrequency: emailPreferences.unbilledReminderFrequency,
      },
    })
    .from(users)
    .leftJoin(emailPreferences, eq(users.id, emailPreferences.userId))
    .where(sql`${emailPreferences.unbilledReminder} is distinct from false`);

  let sentCount = 0;
  const errors: CronFailure[] = [];
  const now = new Date();

  const candidates = await usersWithUnbilledTime();

  for (const { user, prefs } of usersWithPrefs) {
    if (!candidates.has(user.id)) continue;
    // Skip if user has disabled unbilled reminders
    if (prefs && prefs.unbilledReminder === false) continue;

    const frequency = normalizeUnbilledReminderFrequency(
      prefs?.unbilledReminderFrequency,
    );

    // Kadence: cronen kører dagligt, brugerens valgte frekvens afgør dagen.
    if (!shouldSendUnbilledReminder(frequency, now)) continue;

    try {
      // Dedup: avoid re-sending the same reminder if the cron runs twice in a
      // day (redeploy / manual run). Kadencen styres af shouldSendUnbilledReminder.
      if (
        await wasEmailSentRecently(
          user.id,
          "unbilled_reminder",
          20 * 60 * 60 * 1000,
        )
      ) {
        continue;
      }

      const orgId = await getUserOrgId(user.id);

      // Ufaktureret tid — ÉN definition, delt med dashboard, rapporter og
      // det offentlige API (#626). Se src/lib/invoicing/unbilled.ts.
      const unbilledByClientAll = await loadUnbilledByClient(db, {
        userId: user.id,
        orgId,
        onlyOwnEntries: true,
      });

      // Skip if no unbilled entries
      if (unbilledByClientAll.length === 0) continue;

      const totalUnbilledValue = unbilledByClientAll.reduce(
        (sum, c) => sum + c.value,
        0,
      );

      // Skip if total value is very low (less than 100 DKK)
      if (totalUnbilledValue < 100) continue;

      const figures = unbilledReminderFigures(unbilledByClientAll);

      // Send email
      await sendUnbilledReminderEmail({
        to: user.email,
        userName: user.name,
        figures,
        userId: user.id,
        frequency,
      });

      // Send to Discord/Slack channels with unbilled reminders enabled
      const channels = await db
        .select()
        .from(notificationChannels)
        .where(
          and(
            eq(notificationChannels.userId, user.id),
            eq(notificationChannels.isEnabled, true),
            eq(notificationChannels.sendUnbilledReminders, true),
          ),
        );

      const locale = normalizeMailLocale(user.locale);
      const t = mailT("notifications", locale);
      const intl = toIntlLocale(locale);
      const tMail = mailT("emailsReports", locale);
      // Samme decimaler som i mailen, så linjerne summer til overskriften
      const hoursText = (hours: number) =>
        t("slack.hoursShort", { hours: formatMailHours(hours, locale) });
      const hoursLabel = hoursText(figures.totalHours);
      const valueLabel = figures.totalValue.toLocaleString(intl);

      const lines = figures.rows.map((row) =>
        t("slack.unbilledReminderLine", {
          name: shortName(unbilledReminderRowLabel(row, tMail)),
          hours: hoursText(row.hours),
          value: row.value.toLocaleString(intl),
        }),
      );
      const withoutValue = figures.rows.find(
        (row) => row.kind === "withoutValue",
      );
      if (withoutValue) {
        lines.push(
          "",
          tMail("unbilled.withoutValueNote", {
            hours: hoursText(withoutValue.hours),
          }),
        );
      }
      const clientList = lines.join("\n");

      for (const channel of decryptChannelWebhooks(channels)) {
        if (!isChannelActiveToday(channel, undefined, user.timezone)) continue;
        try {
          if (channel.channelType === "discord" && channel.discordWebhookUrl) {
            await sendDiscordMessage(channel.discordWebhookUrl, {
              embeds: [
                {
                  title: t("slack.unbilledReminderTitle", {
                    hours: hoursLabel,
                    value: valueLabel,
                  }),
                  description: t("slack.unbilledReminderDiscord", {
                    value: valueLabel,
                    list: clientList,
                  }),
                  color: 0xf59e0b,
                  footer: { text: t("slack.unbilledReminderFooter") },
                  timestamp: new Date().toISOString(),
                },
              ],
            });
          } else if (
            channel.channelType === "slack" &&
            channel.slackWebhookUrl
          ) {
            await sendSlackMessage(channel.slackWebhookUrl, {
              blocks: [
                {
                  type: "header",
                  text: {
                    type: "plain_text",
                    text: t("slack.unbilledReminderTitle", {
                      hours: hoursLabel,
                      value: valueLabel,
                    }),
                  },
                },
                {
                  type: "section",
                  text: {
                    type: "mrkdwn",
                    text: t("slack.unbilledReminderSlack", {
                      value: valueLabel,
                      list: clientList,
                    }),
                  },
                },
              ],
            });
          }
        } catch (channelError) {
          console.error(
            `Failed to send unbilled reminder to ${channel.channelType}:`,
            channelError,
          );
        }
      }

      sentCount++;
    } catch (error) {
      console.error(
        `Failed to send unbilled reminder for user ${user.id}:`,
        cronErrorText(error),
      );
      errors.push(cronFailure(user.id, error));
    }
  }

  if (errors.length > 0) {
    captureCronErrors(errors, "/api/cron/unbilled-reminder");
  }

  return {
    itemsProcessed: usersWithPrefs.length,
    itemsSucceeded: sentCount,
    itemsFailed: errors.length,
    metadata: errors.length > 0 ? { errors } : undefined,
  };
});

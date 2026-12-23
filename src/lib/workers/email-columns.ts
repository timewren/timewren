import type { EmailMessage } from "@/lib/services/imap-client";

/**
 * Header fields are chosen by the sender. A value longer than its
 * varchar(255) column, or with a NUL byte Postgres refuses, made the insert
 * fail after the task was created, so the sync stopped at that mail and
 * created the task again on every run.
 */
export function fitEmailToColumns(email: EmailMessage): void {
  const clean = (value: string) => value.replaceAll("\0", "");
  const short = (value: string) => clean(value).slice(0, 255);

  email.messageId = short(email.messageId);
  email.from.email = short(email.from.email);
  if (email.from.name) email.from.name = short(email.from.name);
  if (email.threadId) email.threadId = short(email.threadId);
  if (email.inReplyTo) email.inReplyTo = short(email.inReplyTo);
  if (email.references) email.references = email.references.map(short);
  email.to = email.to.map(clean);
  email.cc = email.cc.map(clean);
  for (const attachment of email.attachments) {
    attachment.filename = clean(attachment.filename);
  }
  email.subject = clean(email.subject);
  email.bodyText = clean(email.bodyText);
  if (email.bodyHtml) email.bodyHtml = clean(email.bodyHtml);
}

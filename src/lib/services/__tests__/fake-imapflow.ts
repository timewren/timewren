/**
 * A mailbox that answers as imapflow does: search and fetch use sequence
 * numbers unless `uid: true` is given, and one client connects only once.
 */

import { EventEmitter } from "node:events";

export interface FakeMail {
  uid: number;
  messageId?: string;
  subject: string;
  from?: string;
  date?: Date;
}

export const mailbox = {
  uidValidity: 1_700_000_000,
  mails: [] as FakeMail[],
  clients: 0,
  fetched: [] as number[],
};

export class FakeImapFlow extends EventEmitter {
  mailbox: { uidValidity: bigint; uidNext: number } | false = false;
  private used = false;

  constructor() {
    super();
    mailbox.clients++;
  }

  async connect() {
    if (this.used) throw new Error("Can not re-use ImapFlow instance");
    this.used = true;
  }

  async logout() {}

  async getMailboxLock() {
    this.mailbox = {
      uidValidity: BigInt(mailbox.uidValidity),
      uidNext: Math.max(0, ...mailbox.mails.map((m) => m.uid)) + 1,
    };
    return { release() {} };
  }

  async search(
    query: { since?: Date; uid?: string },
    options: { uid?: boolean } = {},
  ) {
    const last = Math.max(0, ...mailbox.mails.map((m) => m.uid));
    // "N:*" always includes the last mail, also when N is above it.
    const from = query.uid
      ? Math.min(Number(query.uid.split(":")[0]), last)
      : 0;
    const day = query.since ? new Date(query.since).setUTCHours(0, 0, 0, 0) : 0;
    return mailbox.mails.flatMap((mail, index) => {
      if (mail.uid < from) return [];
      if ((mail.date ?? new Date()).getTime() < day) return [];
      return [options.uid ? mail.uid : index + 1];
    });
  }

  async *fetch(
    range: number[],
    _query: unknown,
    options: { uid?: boolean } = {},
  ) {
    for (const [index, mail] of mailbox.mails.entries()) {
      if (!range.includes(options.uid ? mail.uid : index + 1)) continue;
      mailbox.fetched.push(mail.uid);
      yield {
        uid: mail.uid,
        envelope: { messageId: mail.messageId },
        source: Buffer.from(
          [
            `From: ${mail.from ?? "kunde@kunde.test"}`,
            "To: mig@firma.test",
            `Subject: ${mail.subject}`,
            `Date: ${(mail.date ?? new Date()).toUTCString()}`,
            ...(mail.messageId ? [`Message-ID: ${mail.messageId}`] : []),
            "Content-Type: text/plain; charset=utf-8",
            "",
            "Kan du rette forsiden inden fredag?",
          ].join("\r\n"),
        ),
      };
    }
  }
}

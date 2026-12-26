import { beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeImapFlow, mailbox } from "./fake-imapflow";

const instances = vi.hoisted(() => [] as unknown[]);
const optionsSeen = vi.hoisted(() => [] as unknown[]);
vi.mock("imapflow", async () => {
  const fake = await import("./fake-imapflow");
  return {
    ImapFlow: class extends fake.FakeImapFlow {
      constructor(options: unknown) {
        super();
        optionsSeen.push(options);
        instances.push(this);
      }
    },
  };
});

import { ImapClientService } from "../imap-client";

const client = () =>
  new ImapClientService({
    host: "imap.test",
    port: 993,
    user: "u",
    password: "p",
    tls: true,
    mailbox: "INBOX",
  });

describe("ImapClientService", () => {
  beforeEach(() => {
    instances.length = 0;
    // Slettede mails giver huller, så UID og rækkenummer er forskellige.
    mailbox.mails = [
      { uid: 501, messageId: "<a@k.test>", subject: "A" },
      { uid: 507, messageId: "<b@k.test>", subject: "B" },
      { uid: 510, messageId: "<c@k.test>", subject: "C" },
    ];
  });

  it("does not tell the mail server which kernel we run", () => {
    client();
    expect(optionsSeen.at(-1)).toMatchObject({
      clientInfo: { "os-version": false },
    });
  });

  it("finder nye mails på UID, ikke på rækkenummer", async () => {
    const result = await client().fetchNewEmailsByUid(501);
    expect(result.messages.map((m) => m.uid)).toEqual([507, 510]);
    expect(result.highestUid).toBe(510);
    expect(result.uidValidity).toBe(mailbox.uidValidity);

    const nothingNew = await client().fetchNewEmailsByUid(510);
    expect(nothingNew.messages).toEqual([]);
    expect(nothingNew.highestUid).toBe(510);
  });

  it("dato-søgningen siger, hvor UID-vejen kan fortsætte", async () => {
    mailbox.mails[0].date = new Date("2026-01-01T10:00:00Z");
    const result = await client().fetchNewEmails(new Date());
    expect(result.messages.map((m) => m.subject)).toEqual(["B", "C"]);
    expect(result).toMatchObject({
      highestUid: 510,
      uidValidity: mailbox.uidValidity,
    });
  });

  it("en mail uden Message-ID får et fast id", async () => {
    mailbox.mails = [{ uid: 9, subject: "Uden id" }];
    const [first] = (await client().fetchNewEmails(new Date(0))).messages;
    const [again] = (await client().fetchNewEmails(new Date(0))).messages;
    expect(first.messageId).toContain(".9@imap.test");
    expect(again.messageId).toBe(first.messageId);
  });

  it("en afbrudt forbindelse vælter ikke processen", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    client();
    const reset = Object.assign(new Error("read ECONNRESET"), {
      code: "ECONNRESET",
    });
    expect(() =>
      (instances[0] as FakeImapFlow).emit("error", reset),
    ).not.toThrow();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

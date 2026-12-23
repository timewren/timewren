import { describe, expect, it } from "vitest";
import type { EmailMessage } from "@/lib/services/imap-client";
import { fitEmailToColumns } from "../email-columns";

describe("fitEmailToColumns", () => {
  it("afkorter afsenderstyrede felter og fjerner NUL, så mailen kan gemmes", () => {
    const long = "x".repeat(400);
    const email: EmailMessage = {
      messageId: `<${long}@a.test>`,
      threadId: long,
      inReplyTo: long,
      references: [long],
      subject: `a\0${long}`,
      from: { email: `${long}@a.test`, name: `n\0${long}` },
      to: ["b@b.test"],
      cc: [],
      receivedDate: new Date(),
      bodyText: "a\0b",
      bodyHtml: "<p>a\0b</p>",
      attachments: [],
      headers: {},
    };
    fitEmailToColumns(email);
    for (const value of [
      email.messageId,
      email.threadId,
      email.inReplyTo,
      email.references[0],
      email.from.email,
      email.from.name,
    ]) {
      expect(value).toHaveLength(255);
    }
    // Emnet er en text-kolonne og beholder sin længde
    expect(email.subject).toHaveLength(401);
    expect(JSON.stringify(email)).not.toContain("\\u0000");
  });
});

import { describe, expect, it, vi } from "vitest";

// Mailafsenderen kaster ikke ved en afvisning, men svarer med `{ error }`.
const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/resend", () => ({ resend: { emails: { send } } }));
vi.mock("@/lib/email/mail-brand", () => ({
  resolveMailBrand: async () => undefined,
}));

import { sendEmailNotification } from "../email";

const mail = () =>
  sendEmailNotification({
    to: "ejer@example.invalid",
    name: "Ejer",
    template: "general" as never,
    subject: "Emne",
    data: { message: "Hej" },
  });

describe("sendEmailNotification", () => {
  it("kaster, når afsendelsen bliver afvist", async () => {
    send.mockResolvedValue({
      data: null,
      error: { name: "validation_error", message: "domain not verified" },
    });

    await expect(mail()).rejects.toThrow("domain not verified");
  });

  it("lykkes, når mailen bliver taget imod", async () => {
    send.mockResolvedValue({ data: { id: "re_1" }, error: null });

    await expect(mail()).resolves.toBeUndefined();
  });
});

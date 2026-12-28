import { beforeEach, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "TimeTrack <test@example.org>",
  resend: { emails: { send } },
}));
vi.mock("@/lib/email/transport", () => ({ isMailAvailable: () => true }));
vi.mock("@/lib/email/recipient-locale", () => ({
  getRecipientLocale: async () => "en",
}));

import { sendLicenseKeyEmail } from "./desktop-license";

const mail = {
  to: "buyer@example.org",
  licenseKey: "TT-AAAA-BBBB-CCCC-DDDD",
  tier: "lifetime",
};
const failures: [string, () => void][] = [
  [
    "answers with an error",
    () => send.mockResolvedValue({ data: null, error: { message: "down" } }),
  ],
  ["throws", () => send.mockRejectedValue(new Error("down"))],
];

beforeEach(() => {
  send.mockReset().mockResolvedValue({ data: { id: "1" }, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

it("sends the key once per idempotency key", async () => {
  await sendLicenseKeyEmail({ ...mail, idempotencyKey: "desktop-license/1" });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      to: mail.to,
      text: expect.stringContaining(mail.licenseKey),
    }),
    { idempotencyKey: "desktop-license/1" },
  );
});

it.each(failures)(
  "tells a caller that tries again when the provider %s",
  async (_name, fail) => {
    fail();
    const error = await sendLicenseKeyEmail({
      ...mail,
      idempotencyKey: "desktop-license/1",
    }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(mail.to);
    expect(String(error)).not.toContain(mail.licenseKey);
  },
);

it.each(failures)(
  "only logs for other callers when the provider %s",
  async (_name, fail) => {
    fail();
    await expect(sendLicenseKeyEmail(mail)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  },
);

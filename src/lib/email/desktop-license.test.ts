import { beforeEach, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "TimeTrack <test@example.org>",
  resend: { emails: { send } },
}));
const isMailAvailable = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/transport", () => ({ isMailAvailable }));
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
  isMailAvailable.mockReset().mockReturnValue(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

it("sends the same mail under the same key, and a changed one under a new", async () => {
  const again = { ...mail, idempotencyKey: "desktop-license/1" };
  await sendLicenseKeyEmail(again);
  await sendLicenseKeyEmail(again);
  await sendLicenseKeyEmail({ ...again, name: "New Name" });
  await sendLicenseKeyEmail({ ...again, idempotencyKey: "desktop-license/2" });
  const [first, same, changed, other] = send.mock.calls.map(
    ([, options]) => options.idempotencyKey,
  );
  expect(same).toBe(first);
  expect(new Set([first, changed, other]).size).toBe(3);
  expect(first.length).toBeLessThanOrEqual(256);
  expect(first).not.toContain(mail.to);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      to: mail.to,
      text: expect.stringContaining(mail.licenseKey),
    }),
    { idempotencyKey: expect.stringMatching(/^desktop-license\/1\/\w+$/) },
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

it("tells only a caller that tries again when no mail server is set up", async () => {
  isMailAvailable.mockReturnValue(false);
  await expect(sendLicenseKeyEmail(mail)).resolves.toBeUndefined();
  await expect(
    sendLicenseKeyEmail({ ...mail, idempotencyKey: "desktop-license/1" }),
  ).rejects.toThrow("The license key email was not sent");
  expect(send).not.toHaveBeenCalled();
});

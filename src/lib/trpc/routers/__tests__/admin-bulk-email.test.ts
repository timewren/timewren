import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/db/index", () => ({ db: {} }));
vi.mock("@/lib/auth/active-org", () => ({
  resolveActiveOrgId: async () => null,
  resolveRequestedOrgId: async () => null,
}));
vi.mock("@/lib/auth", () => ({ authForBrand: vi.fn() }));
vi.mock("@/lib/resend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/resend")>()),
  resend: { emails: { send: vi.fn() } },
}));

// Et registreret ja findes ikke endnu; her lader vi som om nogle har givet det.
const consent = vi.hoisted(() => ({ ids: null as string[] | null }));
vi.mock("@/lib/email/news-consent", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/email/news-consent")>();
  return {
    usersWithNewsConsent: async (ids: string[]) =>
      consent.ids ? new Set(consent.ids) : real.usersWithNewsConsent(ids),
  };
});

import { resend } from "@/lib/resend";
import { router } from "../../trpc";
import { adminUsersRouter } from "../admin/users";

const testRouter = router({ admin: adminUsersRouter });
const send = vi.mocked(resend.emails.send);
const recipient = {
  id: "first",
  email: "first@example.test",
  name: "Ada",
  company: "Example",
  brand: "timetrack",
};

function context(
  targets: Array<
    Omit<typeof recipient, "company"> & { company: string | null }
  >,
  optedOut: Array<{ userId: string }> = [],
) {
  const audit = vi.fn();
  const select = vi.fn(() => ({
    from: () => ({
      leftJoin: () => ({ where: async () => targets }),
    }),
  }));
  const caller = testRouter.createCaller({
    session: { user: { id: "staff" } } as never,
    db: {
      query: {
        users: { findFirst: async () => ({ role: "admin", name: "Agent" }) },
        emailPreferences: { findMany: async () => optedOut },
      },
      select,
      insert: () => ({ values: audit }),
    } as never,
    headers: null,
  });
  return { caller, audit, select };
}

beforeEach(() => {
  send.mockReset();
  consent.ids = ["first", "second"];
});

const bulk = (ctx: ReturnType<typeof context>) =>
  ctx.caller.admin.bulkEmail({
    userIds: ["first", "second"],
    subject: "Hi",
    body: "Text",
  });
const second = { ...recipient, id: "second", email: "second@example.test" };

it("sends to nobody while a yes cannot be recorded", async () => {
  consent.ids = null;
  const ctx = context([recipient, second]);
  await expect(bulk(ctx)).rejects.toMatchObject({
    code: "PRECONDITION_FAILED",
  });
  expect(send).not.toHaveBeenCalled();
  expect(ctx.audit).not.toHaveBeenCalled();
});

it("skips a user who has not said yes", async () => {
  consent.ids = ["second"];
  send.mockResolvedValue({ data: { id: "1" }, error: null, headers: null });
  await expect(bulk(context([recipient, second]))).resolves.toMatchObject({
    sent: 1,
    skipped: 1,
  });
  expect(send.mock.calls.map(([mail]) => mail.to)).toEqual([
    "second@example.test",
  ]);
});

it("a no wins over an earlier yes", async () => {
  await expect(
    bulk(
      context([recipient, second], [{ userId: "first" }, { userId: "second" }]),
    ),
  ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  expect(send).not.toHaveBeenCalled();
});

it("validates both template fields even when no recipient matches", async () => {
  const { caller, select } = context([]);
  await expect(
    caller.admin.bulkEmail({
      userIds: ["missing"],
      subject: "{ticket_subject} {first.name}",
      body: "{constructor} {first.name}",
    }),
  ).rejects.toMatchObject({
    code: "BAD_REQUEST",
    message: expect.stringContaining(
      "{ticket_subject}, {first.name}, {constructor}",
    ),
  });
  expect(select).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("rejects a batch before sending when a personalized subject is blank", async () => {
  const { caller } = context([
    recipient,
    { ...recipient, id: "second", company: null },
  ]);
  await expect(
    caller.admin.bulkEmail({
      userIds: ["first", "second"],
      subject: "{company}",
      body: "Hi {name}",
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(send).not.toHaveBeenCalled();
});

it("counts a returned transport error as failed in the response and audit", async () => {
  const { caller, audit } = context([recipient]);
  send.mockResolvedValue({
    data: null,
    error: { name: "validation_error", message: "Rejected", statusCode: 422 },
    headers: null,
  });
  const result = { sent: 0, failed: 1, skipped: 0, total: 1 };
  await expect(
    caller.admin.bulkEmail({
      userIds: ["first"],
      subject: "Hi {name}",
      body: "From {agent_name}",
    }),
  ).resolves.toEqual(result);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      subject: "Hi Ada",
      html: expect.stringContaining("From Agent"),
    }),
  );
  expect(audit).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "bulk_email",
      details: expect.objectContaining(result),
    }),
  );
});

it("sends in the shared layout with a visible unsubscribe link, header and text", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
  const { caller } = context([recipient]);
  send.mockResolvedValue({ data: { id: "1" }, error: null, headers: null });
  await caller.admin.bulkEmail({
    userIds: ["first"],
    subject: "Hi",
    body: "Line one\nLine two",
  });
  vi.unstubAllEnvs();
  const mail = send.mock.calls[0][0];
  const url = mail.headers?.["List-Unsubscribe"]?.slice(1, -1) ?? "missing";
  expect(url).toContain("/api/unsubscribe?token=");
  expect(mail.html).toContain(`href="${url}"`);
  expect(mail.text).toContain("Line two");
  expect(mail.text).toContain(url);
});

it("skips a user who has unsubscribed", async () => {
  const { caller } = context(
    [recipient, { ...recipient, id: "second", email: "second@example.test" }],
    [{ userId: "second" }],
  );
  send.mockResolvedValue({ data: { id: "1" }, error: null, headers: null });
  await expect(
    caller.admin.bulkEmail({
      userIds: ["first", "second"],
      subject: "Hi",
      body: "Text",
    }),
  ).resolves.toEqual({ sent: 1, failed: 0, skipped: 1, total: 2 });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].to).toBe("first@example.test");
});

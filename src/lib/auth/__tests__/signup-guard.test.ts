import type { AuthContext } from "better-auth";
import { afterEach, expect, it, vi } from "vitest";
import { checkSignupLimit, signupGuard } from "../signup-guard";
import { turnstileSiteKey } from "../turnstile";

const ctx = {
  options: {},
  logger: { warn: vi.fn(), error: vi.fn() },
} as unknown as AuthContext;
function request(
  ip: string,
  path = "sign-up/email",
  headers: Record<string, string> = {},
) {
  return signupGuard.onRequest(
    new Request(`https://example.test/api/auth/${path}`, {
      method: "POST",
      headers: { "x-forwarded-for": `192.0.2.1, ${ip}`, ...headers },
    }),
    ctx,
  );
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("shares hourly limits across native, API, password and magic link requests", async () => {
  for (let i = 0; i < 2; i++)
    expect(await request("203.0.113.1")).toBeUndefined();
  expect(
    (await checkSignupLimit(new Headers({ "x-real-ip": "::ffff:203.0.113.1" })))
      .allowed,
  ).toBe(true);
  expect((await request("203.0.113.1"))?.response.status).toBe(429);
  expect(
    await request("203.0.113.1", "sign-in/magic-link/", {
      "expo-origin": "timetrack://",
    }),
  ).toBeUndefined();
  expect(await request("203.0.113.1", "sign-in/email")).toBeUndefined();
});
it.each(["198.51.100.", "2001:db8:0:1::"])(
  "limits rotating addresses in %s",
  async (prefix) => {
    for (let i = 1; i <= 15; i++)
      expect(await request(prefix + i)).toBeUndefined();
    expect((await request(prefix + 16))?.response.status).toBe(429);
  },
);
it("requires both keys and verifies browser tokens on both routes", async () => {
  const browser = { origin: "https://example.test" };
  vi.stubEnv("TURNSTILE_SITE_KEY", "public");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "");
  expect(turnstileSiteKey()).toBeNull();
  expect(await request("192.0.2.2", "sign-up/email", browser)).toBeUndefined();
  vi.stubEnv("TURNSTILE_SECRET_KEY", "private");
  expect(turnstileSiteKey()).toBe("public");
  for (const path of ["sign-up/email", "sign-in/magic-link"]) {
    expect((await request("192.0.2.3", path, browser))?.response.status).toBe(
      400,
    );
    expect(
      await request("192.0.2.4", path, { "expo-origin": "timewren://" }),
    ).toBeUndefined();
    expect(await request("192.0.2.5", path)).toBeUndefined();
  }
  const verify = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ success: false }))
    .mockResolvedValueOnce(Response.json({ success: true }));
  vi.stubGlobal("fetch", verify);
  const headers = {
    "sec-fetch-site": "same-origin",
    "x-captcha-response": "token",
  };
  expect(
    (await request("192.0.2.6", "sign-up/email", headers))?.response.status,
  ).toBe(403);
  expect(
    await request("192.0.2.6", "sign-in/magic-link", headers),
  ).toBeUndefined();
  expect(verify).toHaveBeenCalledTimes(2);
});

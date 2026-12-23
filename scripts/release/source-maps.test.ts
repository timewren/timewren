import { describe, expect, it, vi } from "vitest";
import { requireToken, verifyRelease } from "./source-maps.mjs";

const env = {
  NEXT_PUBLIC_SENTRY_RELEASE: "timetrack@1.0.0-abc",
  FEJLSPOR_AUTH_TOKEN: "hemmelig-token",
};
const answer = (body: unknown, status = 200) =>
  vi.fn(async () => Response.json(body, { status }));

describe("source map-porten", () => {
  it("stopper et tag-build uden token", () => {
    expect(requireToken({}).ok).toBe(false);
    expect(requireToken(env).ok).toBe(true);
  });

  it("spørger på det præcise release-navn og godkender ok=true", async () => {
    const fetchImpl = answer({ ok: true });

    expect((await verifyRelease(env, fetchImpl)).ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://fejlspor.mahoje.dk/api/v1/projects/timetrack/releases/verify?release=timetrack%401.0.0-abc",
      expect.anything(),
    );
  });

  it.each([
    [
      "problemer",
      answer({ ok: false, problems: [{ code: "no_source_maps" }] }),
      "no_source_maps",
    ],
    ["403", answer({}, 403), "HTTP 403"],
  ])("fejler ved %s uden at vise tokenet", async (_name, fetchImpl, text) => {
    const result = await verifyRelease(env, fetchImpl);

    expect(result.ok).toBe(false);
    expect(result.message).toContain(text);
    expect(result.message).not.toContain("hemmelig-token");
  });
});

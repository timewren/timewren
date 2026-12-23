import { expect, it, vi } from "vitest";
import { importReceipts } from "../../../../scripts/import-revenuecat";

it("defaults to offline and imports Apple JWS and Google tokens only when requested", async () => {
  const rows = [
    {
      userId: "u",
      provider: "apple",
      original: "123",
      token: null,
      product: "dk.timetrack.app.solo.yearly",
    },
    {
      userId: "g",
      provider: "google",
      original: null,
      token: "token",
      product: "privat",
    },
  ];
  const lookup = vi.fn(async () => "signed");
  const post = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", post);
  vi.stubEnv("REVENUECAT_TIMETRACK_IOS_KEY", "fixture");
  vi.stubEnv("REVENUECAT_TIMETRACK_ANDROID_KEY", "fixture");
  try {
    expect(await importReceipts(rows)).toMatchObject({ eligible: 2, sent: 0 });
    expect(post).not.toHaveBeenCalled();
    expect(await importReceipts(rows, true, lookup)).toMatchObject({ sent: 2 });
    expect(lookup).toHaveBeenCalledWith("123");
    expect(post).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: expect.stringContaining('"fetch_token":"signed"'),
      }),
    );
    expect(post).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: expect.stringContaining('"fetch_token":"token"'),
      }),
    );
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

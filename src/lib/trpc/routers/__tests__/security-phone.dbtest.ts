/** Telefonfeltet i sikkerhedsindstillingerne følger samme regel som loginsiden. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/auth/providers/route";
import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

describe.runIf(enabled)("security.getPhoneStatus", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["timetrack.dk", "1", "test-key", true],
    ["timewren.com", "1", "test-key", false],
    ["timewren.com", "", "test-key", true],
    ["timetrack.dk", "1", "", false],
    [null, "1", "test-key", true],
  ])(
    "%s, TimeWren-app %j, nøgle %j: SMS er %s",
    async (host, app, key, available) => {
      vi.stubEnv("MULTIBRAND_ENABLED", "1");
      vi.stubEnv("TIMEWREN_APP_ENABLED", app);
      vi.stubEnv("BRANDS_CONFIG", "");
      vi.stubEnv("MESSAGEBIRD_API_KEY", key);
      const headers = new Headers(host ? { host } : {});

      const caller = webCaller(await seedAccount(), headers);
      const status = await caller.security.getPhoneStatus();
      expect(status.providerAvailable).toBe(available);

      const login = await GET(new Request("http://localhost/", { headers }));
      expect((await login.json()).phone).toBe(available);
    },
  );
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as serverCard } from "@/app/.well-known/mcp/server-card.json/route";
import { GET as openapi } from "@/app/api/v1/openapi.json/route";
import { GET as llms } from "./route";

vi.mock("@/lib/db", () => ({ db: {} }));

afterEach(() => vi.unstubAllEnvs());

const request = (host: string) =>
  new Request(`https://${host}/x`, { headers: { host } });

async function documents(host: string) {
  return {
    llms: await (await llms(request(host))).text(),
    openapi: await (await openapi(request(host))).text(),
    serverCard: await (await serverCard(request(host))).text(),
  };
}

function enableMultibrand() {
  vi.stubEnv("MULTIBRAND_ENABLED", "1");
  vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
}

describe("API discovery documents follow the host's brand", () => {
  it.each(["timewren.com", "app.timewren.com"])(
    "describes TimeWren on %s",
    async (host) => {
      vi.stubEnv("NEXT_PUBLIC_BRAND", "timetrack");
      enableMultibrand();

      const docs = await documents(host);

      for (const [name, text] of Object.entries(docs)) {
        expect(text, name).toContain("TimeWren");
        expect(text, name).toContain("https://timewren.com");
        expect(text, name).not.toMatch(/TimeTrack|timetrack\.dk/);
      }
    },
  );

  it("leaves the TimeTrack host's documents as without the flag", async () => {
    const before = await documents("app.timetrack.dk");
    enableMultibrand();

    expect(await documents("app.timetrack.dk")).toEqual(before);
    expect(before.llms).toContain("https://timetrack.dk/api/v1");
  });
});

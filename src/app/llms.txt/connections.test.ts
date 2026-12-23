/** De offentlige sider må ikke afvise klienter, som OAuth-laget betjener. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GET } from "./route";

describe("hvilke klienter kan forbinde via MCP", () => {
  it("llms.txt beskriver OAuth for claude.ai og ChatGPT og planen det kræver", async () => {
    const body = await GET().text();
    expect(body).not.toMatch(/does not\s+support yet|require OAuth, which/);
    expect(body).toMatch(/claude\.ai and ChatGPT[\s\S]*OAuth/);
    expect(body).toMatch(/OAuth[\s\S]*paid plan/);
  });

  it("integrationssiden gør det samme", () => {
    const page = readFileSync(
      "src/app/(marketing)/integrations/ai/page.tsx",
      "utf8",
    );
    expect(page).not.toContain("Ikke endnu");
    expect(page).not.toContain("bruger i dag API-nøgler");
    expect(page).toContain("Indstillinger → Integrationer");
    expect(page).toContain("betalt plan");
  });
});

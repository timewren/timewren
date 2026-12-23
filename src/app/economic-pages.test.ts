import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { metadata as sales } from "./(marketing)/e-conomic/page";
import { metadata as setup } from "./(marketing)/integrations/economic/page";

const source = (path: string) =>
  readFileSync(join(__dirname, `(marketing)/${path}/page.tsx`), "utf8");

describe("de to e-conomic-sider har hver sin opgave", () => {
  it("salgssiden går efter tidsregistrering, guiden efter opsætning", () => {
    expect(sales.title).toMatch(/tidsregistrering/i);
    expect(setup.title).toMatch(/opsæt/i);
    expect(setup.title).not.toMatch(/TimeTrack/);
  });

  it("de linker til hinanden, og guiden beholder installationen", () => {
    expect(source("e-conomic")).toMatch(/href(=|: )"\/integrations\/economic"/);
    expect(source("integrations/economic")).toContain('href="/e-conomic"');
    expect(source("integrations/economic")).toContain(
      '"/api/integrations/economic/start"',
    );
  });
});

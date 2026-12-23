import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { TEMPLATE_KEYS, TEMPLATES, type Template } from "./templates";

const publicDir = join(process.cwd(), "public");
const templates: Template[] = TEMPLATE_KEYS.map((key) => TEMPLATES[key]);
const EXTENSION = { Excel: ".xlsx", Word: ".docx", PDF: ".pdf" };

describe("skabeloner til download", () => {
  it("er de samme filer på listen og i public/skabeloner", () => {
    expect(templates.map((t) => t.file).sort()).toEqual(
      readdirSync(join(publicDir, "skabeloner"))
        .map((file) => `/skabeloner/${file}`)
        .sort(),
    );
  });

  it.each(templates)("$file er en rigtig $format-fil", (t) => {
    expect(t.file.endsWith(EXTENSION[t.format])).toBe(true);
    const bytes = readFileSync(join(publicDir, t.file));
    if (t.format === "PDF") {
      const pdf = bytes.toString("latin1");
      expect(pdf.startsWith("%PDF-")).toBe(true);
      // docs/BRAND.md: kun Schibsted Grotesk, og fonten er indlejret.
      const fonts = [...pdf.matchAll(/\/BaseFont \/(\S+)/g)].map((m) => m[1]);
      expect(fonts.length).toBeGreaterThan(0);
      for (const font of fonts)
        expect(font).toMatch(/^[A-Z]{6}\+SchibstedGrotesk/);
      expect(pdf).toContain("/FontFile2");
      return;
    }
    const parts = unzipSync(bytes);
    expect(Object.keys(parts)).toContain("[Content_Types].xml");
    const text = Object.entries(parts)
      .filter(([name]) => name.endsWith(".xml"))
      .map(([, data]) => Buffer.from(data).toString("utf8"))
      .join("");
    // docs/BRAND.md: ingen tankestreger, heller ikke i filerne.
    expect(text).not.toMatch(/ (?:[—–]|&#821[12];) /);
  });

  it.each(templates.filter((t) => t.page))(
    "$file har en side, der findes: $page",
    (t) => {
      expect(
        existsSync(
          join(process.cwd(), `src/app/(marketing)${t.page}/page.tsx`),
        ),
      ).toBe(true);
    },
  );
});

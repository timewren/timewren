import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { OUTLOOK_STATE_COOKIE } from "@/lib/integrations/outlook-cookies";

vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));

const { default: CookiesPage } = await import("./CookiesPage");

const SRC = join(__dirname, "../..");

/** Names in `document.cookie = ...` and `cookies.set(...)`, constants resolved. */
function cookiesSetInCode(): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file) || /test\.tsx?$/.test(file)) continue;
    const code = readFileSync(join(SRC, file), "utf8");
    const writes = code.matchAll(
      /document\.cookie = `(?:\$\{(\w+)\}|(\w+))=|cookies\.set\(\s*(?:"(\w+)"|([A-Z_]+))/g,
    );
    for (const [, constant, literal, quoted, imported] of writes) {
      const ref = constant ?? imported;
      const value = ref
        ? new RegExp(`const ${ref} = "(\\w+)"`).exec(code)?.[1]
        : (literal ?? quoted);
      if (value) names.add(value);
    }
  }
  return [...names].sort();
}

it("lists every cookie the code sets", () => {
  const html = renderToStaticMarkup(<CookiesPage />);
  const names = [...cookiesSetInCode(), OUTLOOK_STATE_COOKIE];
  expect(names).toEqual(
    expect.arrayContaining(["tt_statistics", "tt_consent", "locale"]),
  );
  // Short-lived state while an integration is being connected is one row
  const listed = names.map((name) =>
    /_oauth_|_grant_state$/.test(name)
      ? name.replace(/^[a-z]+/, "*").replace(/_oauth_\w+/, "_oauth_*")
      : name,
  );
  // Set only with a Google Ads account, which the test build does not have
  const marketing = ["tt_attr"];
  expect(
    listed.filter((n) => !marketing.includes(n) && !html.includes(n)),
  ).toEqual([]);
});

it("lists the login system's own cookies on both cookie pages", () => {
  const pages = [
    renderToStaticMarkup(<CookiesPage />),
    ...["da", "de", "en", "es"].map((locale) =>
      readFileSync(join(SRC, `i18n/timewren-site/${locale}.json`), "utf8"),
    ),
  ];
  const names = readdirSync(join(SRC, "lib/auth"), { encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) => [
      ...readFileSync(join(SRC, "lib/auth", file), "utf8").matchAll(
        /createAuthCookie\("(\w+)"/g,
      ),
    ])
    .map((match) => `better-auth.${match[1]}`);
  expect(names).toContain("better-auth.signup_browser");
  for (const page of pages) {
    expect(names.filter((name) => !page.includes(name))).toEqual([]);
  }
});

it("does not claim that the statistics choice leaves no cookie", () => {
  const html = renderToStaticMarkup(<CookiesPage />);
  expect(html).not.toContain("Ingen cookies - overhovedet");
});

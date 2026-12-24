import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { CAMPAIGN_CODES } from "./billing/campaign-codes";
import { isAdsPage } from "./google-ads-page";
import { PERSONAL_LINK_PATHS } from "./security-headers";

const at = (path: string) => new URL(path, "https://timetrack.example");
const CODE = "Abc123Def456Ghi789Jkl012Mno345Pqr678Stu901v";

describe("isAdsPage", () => {
  it.each([
    "/register",
    "/register?plan=pro&ref=toggl-alt&interval=year",
    "/login",
    "/dashboard?signup=oauth&kilde=google&landing=/pricing&statistik=1",
    "/dashboard/settings/subscription?success=true",
    "/register?ref=klippekort-skabelon&redirect=%2Fdashboard%2Fklippekort%2Fnew",
    "/dashboard/klippekort/new?signup=oauth",
    "/register?utm_campaign=timetrack-black-friday-20271127&utm_content=Search/DK/Brand",
    "/register?gclid=abc&gclsrc=aw.ds",
    "/register?gclid=abc&utm_campaign=tidsregistrering-januar-2027",
    "/register?plan=solo&statistik=1&landing=/blog/freelancer-timepris-2026",
    "/dashboard/settings/subscription?success=true&reseats=2",
    ...CAMPAIGN_CODES.map(({ code }) => `/register?kode=${code}`),
    `/register?gclid=${CODE}&utm_source=google`,
  ])("measures %s", (path) => {
    expect(isAdsPage(at(path))).toBe(true);
  });

  it.each([
    `/portal/t/${CODE}`,
    `/portal/timeseddel/${CODE}`,
    "/portal",
    `/r/${CODE}`,
    `/auth/accept-invitation?token=${CODE}`,
    `/auth/reset-password?token=${CODE}`,
    "/auth/device?state=x",
    "/login/two-factor",
    "/dashboard/clients/0b5e3a52-1111-4222-8333-944445555666",
    `/register?redirect=%2Fauth%2Faccept-invitation%3Ftoken%3D${CODE}`,
    `/login?redirect=/portal/t/${CODE}`,
    `/register?redirect=/dashboard/${CODE}`,
    `/register?redirect=/dashboard%3Ftoken%3D${CODE}`,
    "/register?redirect=https://example.com/dashboard",
    "/register?redirect=//example.com",
    `/dashboard?landing=/portal/t/${CODE}`,
    "/dashboard?landing=/r/abc123def",
    "/dashboard?landing=//r/abc",
    `/register?ref=${CODE}`,
    `/register#token=${CODE}`,
    "/register?unknown=1",
    "/a-page-nobody-has-listed",
  ])("leaves out %s", (path) => {
    expect(isAdsPage(at(path))).toBe(false);
  });

  it("takes every public page, but not a code in its address", () => {
    expect(isAdsPage(at("/pricing?utm_source=x#faq"), true)).toBe(true);
    expect(isAdsPage(at("/"), true)).toBe(true);
    expect(isAdsPage(at(`/portal/t/${CODE}`), true)).toBe(false);
    expect(isAdsPage(at(`/typo/${CODE}`), true)).toBe(false);
    expect(isAdsPage(at("/download/success?session_id=1"), true)).toBe(false);
  });

  // The marketing layout also shows the 404 page, for any address.
  it.each([
    "/invite/0b5e3a52-1111-4222-8333-944445555666",
    "/unknown/Kort1234",
    "/unknown/k3x9qp2v",
    "/portal/client@example.com",
  ])("leaves out the unknown address %s", (path) => {
    expect(isAdsPage(at(path), true)).toBe(false);
  });

  it("takes the public pages we have", () => {
    const pages = [
      ...readdirSync(join(__dirname, "../app/(marketing)"), {
        recursive: true,
        encoding: "utf8",
      })
        .map((file) => file.split("\\").join("/"))
        .filter((file) => /(?:^|\/)page\.tsx$/.test(file))
        .filter((file) => !file.includes("["))
        .map((file) => `/${file.replace(/\/?page\.tsx$/, "")}`),
    ];
    expect(pages.length).toBeGreaterThan(50);
    expect(pages.filter((path) => !isAdsPage(at(path), true))).toEqual([]);
  });
});

// A new page that takes a code from its address must be covered from day one.
describe("pages opened from a personal link", () => {
  const app = join(__dirname, "../app");
  const pages = readdirSync(app, { recursive: true, encoding: "utf8" })
    .map((file) => file.split("\\").join("/"))
    .filter((file) => file.endsWith("page.tsx"))
    .filter(
      (file) =>
        /\[\w*(?:token|code|key|secret)\w*\]/i.test(file) ||
        /(?:get\(\s*"(?:token|code)"|searchParams[^;\n]*\b(?:token|code)\b)/.test(
          readFileSync(join(app, file), "utf8"),
        ),
    );
  const routes = pages.map(
    (file) =>
      `/${relative(app, join(app, file))
        .split("\\")
        .join("/")
        .replace(/\([^)]+\)\/|\/?page\.tsx$/g, "")
        .replace(/\[[^\]]+\]/g, CODE)}`,
  );

  it("finds the known ones", () => {
    expect(routes).toEqual(
      expect.arrayContaining([
        `/portal/t/${CODE}`,
        `/portal/timeseddel/${CODE}`,
        `/r/${CODE}`,
        "/auth/accept-invitation",
        "/auth/reset-password",
      ]),
    );
  });

  it.each(routes)("%s has no ad tag and sends no full referrer", (route) => {
    expect(isAdsPage(at(route))).toBe(false);
    expect(
      PERSONAL_LINK_PATHS.some((source) =>
        `${route}/`.startsWith(`${source.replace("/:path*", "")}/`),
      ),
    ).toBe(true);
  });
});

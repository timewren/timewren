import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BRANDS,
  brandFromEnv,
  brandLocaleMessages,
  brandManifest,
  brandText,
} from "./brands";

const root = join(__dirname, "..", "..");
const readJson = (file: string) =>
  JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, unknown>;
const hostname = (origin: string) => new URL(origin).hostname;

describe("brandFromEnv", () => {
  it("defaults to TimeTrack, so existing builds stay TimeTrack", () => {
    expect(brandFromEnv(undefined).id).toBe("timetrack");
    expect(brandFromEnv("").id).toBe("timetrack");
    expect(brandFromEnv("timewren").id).toBe("timewren");
  });

  it("fails the build on an unknown brand instead of falling back", () => {
    expect(() => brandFromEnv("timewern")).toThrow(/Unknown EXT_BRAND/);
  });
});

describe("brand config", () => {
  it("TimeTrack keeps its server, origins and store ids", () => {
    const b = BRANDS.timetrack;
    expect(b.name).toBe("TimeTrack");
    expect(b.defaultLocale).toBe("da");
    expect(b.webAppUrl).toBe("https://timetrack.dk");
    expect(b.domain).toBe("timetrack.dk");
    expect(b.origins).toEqual([
      "https://timetrack.dk",
      "https://www.timetrack.dk",
      "https://app.timetrack.dk",
      "https://beta.timetrack.dk",
    ]);
    expect(b.geckoId).toBe("timetrack@timetrack.dk");
    expect(b.chromeWebStoreId).toBe("omfnfamlmdfaobhcphdfhcnihcllekof");
  });

  it("TimeWren is English, runs on its first host and is not in a store yet", () => {
    const b = BRANDS.timewren;
    expect(b.name).toBe("TimeWren");
    expect(b.defaultLocale).toBe("en");
    expect(b.webAppUrl).toBe("https://timewren.com");
    expect(b.domain).toBe("timewren.com");
    expect(b.origins[0]).toBe(b.webAppUrl);
    expect(b.origins).toEqual([
      "https://timewren.com",
      "https://www.timewren.com",
      "https://app.timewren.com",
    ]);
    expect(b.geckoId).toBe("timewren-extension@timewren.com");
    expect(b.chromeWebStoreId).toBeNull();
    expect(b.listedOnAmo).toBe(false);
  });

  it("no origin, host permission, folder or zip name is shared between brands", () => {
    const tt = BRANDS.timetrack;
    const tw = BRANDS.timewren;
    for (const origin of tw.origins) {
      expect(hostname(origin)).not.toMatch(/timetrack/);
    }
    for (const origin of tt.origins) {
      expect(hostname(origin)).not.toMatch(/timewren/);
    }
    expect(tw.hostPermissions.join()).not.toMatch(/timetrack/);
    expect(tt.hostPermissions.join()).not.toMatch(/timewren/);
    expect(tw.outDir.chrome).not.toBe(tt.outDir.chrome);
    expect(tw.outDir.firefox).not.toBe(tt.outDir.firefox);
    expect(tw.packagePrefix).not.toBe(tt.packagePrefix);
    expect(tw.geckoId).not.toBe(tt.geckoId);
  });

  it("each brand's host permissions cover its own origins", () => {
    for (const b of Object.values(BRANDS)) {
      for (const origin of b.origins) {
        const host = hostname(origin);
        const covered = b.hostPermissions.some((p) => {
          const pattern = new URL(p.replace("*.", "wildcard.")).hostname;
          return (
            pattern === host ||
            (pattern.startsWith("wildcard.") &&
              host.endsWith(pattern.slice("wildcard".length)))
          );
        });
        expect(covered, `${b.id}: ${origin}`).toBe(true);
      }
    }
  });
});

describe("brandManifest", () => {
  it.each(["manifest.json", "manifest.firefox.json"])(
    "TimeTrack gets %s unchanged",
    (file) => {
      const source = readJson(file);
      const built = brandManifest(source, BRANDS.timetrack);
      expect(built).toBe(source);
      // The snapshot was taken from the manifests before the brand split, so a
      // change to the source manifest (shortcuts, permissions) shows up here.
      expect({ ...built, version: "<version>" }).toMatchSnapshot();
    },
  );

  it.each(["manifest.json", "manifest.firefox.json"])(
    "TimeWren's %s",
    (file) => {
      const built = brandManifest(readJson(file), BRANDS.timewren);
      // The version changes with every release; the rest is the snapshot.
      expect({ ...built, version: "<version>" }).toMatchSnapshot();
      expect(JSON.stringify(built)).not.toMatch(/timetrack/i);
      expect(built.short_name).toBe("TimeWren");
    },
  );
});

describe("brand texts", () => {
  it("TimeTrack's catalogs are untouched", () => {
    const text = "Opdatér TimeTrack-udvidelsen";
    expect(brandText(text, BRANDS.timetrack)).toBe(text);
  });

  it("TimeWren gets its own name in every catalog form", () => {
    expect(brandText("Use TimeTrack Cloud", BRANDS.timewren)).toBe(
      "Use TimeWren Cloud",
    );
    expect(brandText("Opdatér TimeTrack-udvidelsen", BRANDS.timewren)).toBe(
      "Opdatér TimeWren-udvidelsen",
    );
  });

  it("every _locales file gets TimeWren's name and keeps its keys", () => {
    const langs = readdirSync(join(root, "_locales"));
    expect(langs.length).toBeGreaterThan(0);
    for (const lang of langs) {
      const source = readJson(`_locales/${lang}/messages.json`);
      const built = brandLocaleMessages(source, BRANDS.timewren);
      expect(Object.keys(built)).toEqual(Object.keys(source));
      const json = JSON.stringify(built);
      expect(json, lang).not.toMatch(/TimeTrack/);
      expect((built.extName as { message: string }).message, lang).toMatch(
        /^TimeWren/,
      );
    }
    const en = readJson("_locales/en/messages.json");
    expect(brandLocaleMessages(en, BRANDS.timewren).extName).toEqual({
      message: "TimeWren - Time tracking",
    });
    expect(brandLocaleMessages(en, BRANDS.timetrack)).toBe(en);
  });
});

describe("the build's brand (__EXT_BRAND__)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("without the define the brand is TimeTrack", async () => {
    vi.resetModules();
    const { BRAND } = await import("./index");
    expect(BRAND.id).toBe("timetrack");
  });

  it("a TimeWren build accepts only TimeWren's origins and defaults to TimeWren Cloud", async () => {
    vi.stubGlobal("__EXT_BRAND__", "timewren");
    vi.resetModules();
    const config = await import("../config");
    const { BRAND_LOCALE } = await import("../i18n/core");
    expect(config.DEFAULT_WEB_APP_URL).toBe("https://timewren.com");
    expect(config.DEFAULT_API_URL).toBe("https://timewren.com/api/trpc");
    expect(config.isFirstPartyApiUrl("https://app.timewren.com")).toBe(true);
    expect(config.isFirstPartyApiUrl("https://timetrack.dk")).toBe(false);
    expect(config.isFirstPartyApiUrl("https://app.timetrack.dk")).toBe(false);
    expect(BRAND_LOCALE).toBe("en");
  });

  it("a TimeTrack build does not accept TimeWren's origins", async () => {
    vi.stubGlobal("__EXT_BRAND__", "timetrack");
    vi.resetModules();
    const config = await import("../config");
    const { BRAND_LOCALE } = await import("../i18n/core");
    expect(config.DEFAULT_WEB_APP_URL).toBe("https://timetrack.dk");
    expect(config.isFirstPartyApiUrl("https://beta.timetrack.dk")).toBe(true);
    expect(config.isFirstPartyApiUrl("https://timewren.com")).toBe(false);
    expect(BRAND_LOCALE).toBe("da");
  });
});

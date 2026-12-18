import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  androidApkUrl,
  appStoreBadge,
  appStoreUrl,
  playStoreUrl,
  STORE_APPS,
  smartAppBanner,
} from "./app-stores";

describe("app stores", () => {
  it("links each brand to its own App Store app without a country", () => {
    expect(appStoreUrl("timetrack")).toBe(
      "https://apps.apple.com/app/id6812371822",
    );
    expect(appStoreUrl("timewren")).toBe(
      "https://apps.apple.com/app/id6832757501",
    );
  });

  it("links each brand to its Play listing on the Mahoje account", () => {
    expect(playStoreUrl("timetrack")).toBe(
      "https://play.google.com/store/apps/details?id=dk.mahoje.timetrack",
    );
    expect(playStoreUrl("timewren")).toBe(
      "https://play.google.com/store/apps/details?id=com.mahoje.timewren",
    );
  });

  it("hides Google Play while the flag is off", () => {
    const notLive = {
      ...STORE_APPS,
      timewren: { ...STORE_APPS.timewren, playLive: false },
    };
    expect(playStoreUrl("timewren", notLive)).toBeUndefined();
    expect(playStoreUrl("timetrack", notLive)).toBeDefined();
  });

  it("offers the TimeWren APK only while Play is not live", () => {
    expect(androidApkUrl("timewren")).toBeUndefined();
    expect(androidApkUrl("timetrack")).toBeUndefined();
    const notLive = {
      ...STORE_APPS,
      timewren: { ...STORE_APPS.timewren, playLive: false },
    };
    expect(androidApkUrl("timewren", notLive)).toMatch(
      /^https:\/\/github\.com\/mahope\/timetrack-releases\/releases\/download\/timewren-android-v[\d.]+\/TimeWren_[\d.]+_android\.apk$/,
    );
  });

  it("gives Safari's Smart App Banner the brand's app id", () => {
    expect(smartAppBanner("timewren")).toEqual({ appId: "6832757501" });
  });

  it("serves a local badge for every locale (English for the rest)", () => {
    for (const l of ["da", "en", "de", "es", "fr"]) {
      for (const tone of ["black", "white"] as const) {
        const src = appStoreBadge(l, tone);
        expect(existsSync(join(process.cwd(), "public", src))).toBe(true);
      }
    }
    expect(appStoreBadge("fr")).toBe("/badges/app-store/en-black.svg");
  });
});

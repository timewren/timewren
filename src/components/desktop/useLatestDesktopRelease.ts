"use client";

import { useEffect, useState } from "react";
import type { DesktopRelease } from "@/lib/desktop-latest-release";
import { getDesktopReleasesRepo } from "@/lib/release-repos";

const RELEASES_REPO = getDesktopReleasesRepo();
// Our own server asks GitHub, so the browser never does.
const LATEST_API = "/api/desktop/latest-release";

// Cache the latest release in localStorage, so the buttons show at once.
// v2: the answer from our own route, not GitHub's.
const CACHE_KEY = `desktop-latest-release:v2:${RELEASES_REPO ?? "disabled"}`;
const CACHE_TTL = 60 * 60 * 1000; // 1 hour

function readCache(): DesktopRelease | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; data: DesktopRelease };
    if (Date.now() - parsed.at > CACHE_TTL) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeCache(data: DesktopRelease) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), data }));
  } catch {
    // ignore quota / private-mode errors
  }
}

function detectOS(): "windows" | "macos" | "other" {
  if (typeof navigator === "undefined") return "other";
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? "";
  const ua = navigator.userAgent;
  if (/win/i.test(platform) || /Windows/i.test(ua)) return "windows";
  if (/mac/i.test(platform) || /Mac OS X|Macintosh/i.test(ua)) return "macos";
  return "other";
}

export interface LatestDesktopRelease {
  /** True once the release state is known (cache hit or fetch resolved). */
  loaded: boolean;
  os: "windows" | "macos" | "other";
  version: string | undefined;
  winUrl: string | null;
  macUrl: string | null;
  hasDownloads: boolean;
}

/**
 * Fetches the latest desktop release from our own server (cached in
 * localStorage). Shared by the dashboard download card + settings page.
 */
export function useLatestDesktopRelease(): LatestDesktopRelease {
  const [release, setRelease] = useState<DesktopRelease | null>(null);
  const [loaded, setLoaded] = useState(!RELEASES_REPO);
  const [os, setOs] = useState<"windows" | "macos" | "other">("other");

  useEffect(() => {
    setOs(detectOS());
    if (!RELEASES_REPO) {
      return;
    }
    let active = true;

    const cached = readCache();
    if (cached) {
      setRelease(cached);
      setLoaded(true);
    }

    fetch(LATEST_API)
      .then((r) => (r.ok ? (r.json() as Promise<DesktopRelease>) : null))
      .then((data) => {
        if (!active) return;
        if (data) {
          setRelease(data);
          writeCache(data);
        }
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const winUrl = release?.winUrl ?? null;
  const macUrl = release?.macUrl ?? null;

  return {
    loaded,
    os,
    version: release?.version,
    winUrl,
    macUrl,
    hasDownloads: Boolean(winUrl || macUrl),
  };
}

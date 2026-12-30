import { getDesktopReleasesRepo } from "@/lib/release-repos";

/** Svaret fra /api/desktop/latest-release: kun det, download-knapperne viser. */
export interface DesktopRelease {
  version: string;
  winUrl: string | null;
  macUrl: string | null;
}

const CACHE_MS = 60 * 60 * 1000;
/** Pause efter en fejl. GitHub tillader 60 anonyme kald i timen pr. IP. */
const RETRY_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 5_000;

let cached: { release: DesktopRelease | null; until: number } | null = null;
let pending: Promise<DesktopRelease | null> | null = null;

/** Linket, hvis det er en fil i repoets egne udgivelser på github.com. */
function releaseLink(value: unknown, repo: string): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  // GitHub skelner ikke mellem store og små bogstaver i repo-navne.
  const inRepo = url.pathname
    .toLowerCase()
    .startsWith(`/${repo.toLowerCase()}/releases/`);
  return url.origin === "https://github.com" &&
    !url.username &&
    !url.password &&
    inRepo
    ? url.href
    : null;
}

function parseRelease(data: unknown, repo: string): DesktopRelease | null {
  const { tag_name: tag, assets } = (data ?? {}) as {
    tag_name?: unknown;
    assets?: unknown;
  };
  if (typeof tag !== "string" || !Array.isArray(assets)) return null;
  const link = (suffix: string) => {
    const asset = assets.find(
      (a) => typeof a?.name === "string" && a.name.endsWith(suffix),
    );
    return releaseLink(asset?.browser_download_url, repo);
  };
  return {
    version: tag.replace(/^v/, ""),
    winUrl: link("-setup.exe"),
    macUrl: link(".dmg"),
  };
}

async function fetchRelease(repo: string): Promise<DesktopRelease | null> {
  try {
    // Repoet er offentligt, så kaldet er anonymt: intet token.
    const response = await fetch(
      `https://api.github.com/repos/${repo}/releases/latest`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "TimeTrack-Desktop-Release",
        },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    return response.ok ? parseRelease(await response.json(), repo) : null;
  } catch {
    return null;
  }
}

/**
 * Seneste desktop-udgivelse, hentet af serveren og gemt en time i processen.
 * Svarer GitHub ikke brugbart, gælder den sidst kendte. null uden et repo, og
 * når ingen udgivelse er kendt endnu.
 */
export async function latestDesktopRelease(): Promise<DesktopRelease | null> {
  const repo = getDesktopReleasesRepo();
  if (!repo) return null;
  if (cached && Date.now() < cached.until) return cached.release;
  // Samtidige kald deler ét opslag.
  pending ??= fetchRelease(repo).then((fresh) => {
    const release = fresh ?? cached?.release ?? null;
    cached = {
      release,
      until: Date.now() + (fresh ? CACHE_MS : RETRY_MS),
    };
    pending = null;
    return release;
  });
  return pending;
}

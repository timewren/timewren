// SPDX-FileCopyrightText: 2025-present Mahope
// SPDX-License-Identifier: AGPL-3.0-only
// Rules for the automatic release of merged pull requests (auto.mjs).
// Pure functions only. See docs/oss/versioning.md, "Automatic releases".
import { compareVersions, formatVersion, parseVersion } from "./lib.mjs";

/** Trailer in the release commit that marks a tag as made by this automation. */
export const TRAILER = "Automatic-Release";

/**
 * Paths that reach nobody who installs the web app: they are not in the image
 * and not among the files the installer downloads. The clients have their own
 * version lines. Everything else counts as a change to release.
 */
const NOT_RELEASED = [
  /^(docs|tests|specs|videos|ops|desktop|mobile|browser-extension|\.github)\//,
  /^[^/]+\.md$/,
  /(^|\/)__(tests|snapshots)__\//,
  /\.(test|spec|dbtest)\.tsx?$/,
  /^(\.coderabbit\.yaml|\.gitignore|\.gitleaks\.toml|\.gitleaksignore|\.trivyignore)$/,
];

export const isReleasedPath = (path) =>
  !NOT_RELEASED.some((pattern) => pattern.test(path));

/**
 * Changes an automatic release may contain: the app's own pages and logic, its
 * content and its dependencies, and tools that never reach an installation.
 */
const AUTOMATIC = [
  /^(src|content|public|licenses)\//,
  /^(package|package-lock|components|biome)\.json$/,
  /^LICENSE$/,
  /^scripts\/(release|ci|i18n|brand|seo|marketing|launch|screenshots|perf|e2e|ai-spike)\//,
  /^scripts\/(render|lint|count|check|capture|generate|measure|react-compiler)-[^/]*$/,
  /^(vitest|playwright)[^/]*\.config\.ts$/,
];

/**
 * The files in src/ that the migration, its repair scripts or the server's start
 * use. auto.test.ts follows their imports and fails when one is missing here.
 */
const RUNS_AT_START = [
  /^src\/instrumentation\.ts$/,
  /^src\/lib\/(db|sentry)\//,
  /^src\/lib\/(health\/schema|reports\/(seed|defaults)|brand\/tokens)\.ts$/,
  /^src\/lib\/enterprise\/(check-in-lock|double-check-ins)\.ts$/,
  /^src\/lib\/(brand-id|brands\/registry|demo\/demo-mode|offline\/queue|runtime-env)\.ts$/,
  /^src\/lib\/utils\/(redact-error|sentry-environment|sentry-filter)\.ts$/,
];

/**
 * Whether a change needs a release made by a maintainer, after it has run in
 * production. True for everything that is not known to be safe, so a new
 * migration helper, backup script or setup file stops the automation by itself.
 */
export const needsMaintainer = (path) =>
  isReleasedPath(path) &&
  (!AUTOMATIC.some((pattern) => pattern.test(path)) ||
    RUNS_AT_START.some((pattern) => pattern.test(path)));

const stable = (names) =>
  names
    .map(parseVersion)
    .filter((v) => v && !v.prerelease)
    .sort(compareVersions);

/** The highest stable version among tag names, or null. */
export function highest(names) {
  const versions = stable(names);
  return versions.length ? formatVersion(versions[versions.length - 1]) : null;
}

/** One patch step above everything that is published anywhere. */
export function nextVersion(names) {
  const top = highest(names);
  if (!top) throw new Error("No published version was found.");
  const v = parseVersion(top);
  return formatVersion({ ...v, patch: v.patch + 1 });
}

const isHighest = (version, names) =>
  compareVersions(
    parseVersion(version),
    parseVersion(highest([...names, version])),
  ) === 0;

/** The image tags that move to `version`. They only ever move up. */
export function movingTags(version, names) {
  const v = parseVersion(version);
  if (!v) throw new Error(`"${version}" is not a version.`);
  if (v.prerelease) return [];
  const sameMinor = names.filter((name) => {
    const other = parseVersion(name);
    return other && other.major === v.major && other.minor === v.minor;
  });
  return [
    ...(isHighest(version, sameMinor) ? [`${v.major}.${v.minor}`] : []),
    ...(isHighest(version, names) ? ["latest"] : []),
  ];
}

// --- changelog ----------------------------------------------------------------

/** The file as its preamble and its `## [x]` sections, text unchanged. */
function split(text) {
  const [preamble, ...sections] = text
    .replace(/\r\n/g, "\n")
    .split(/^(?=## \[)/m);
  return {
    preamble,
    sections: sections.map((body) => {
      const title = /^## \[([^\]]+)\]/.exec(body)[1];
      return {
        title,
        version: parseVersion(title),
        unreleased: title.toLowerCase() === "unreleased",
        body,
      };
    }),
  };
}

/** [[group, [entry, ...]], ...] of one section; an entry keeps its extra lines. */
function groupsOf(body) {
  return body
    .split(/^(?=### )/m)
    .slice(1)
    .map((group) => {
      const end = group.indexOf("\n");
      const name = (end < 0 ? group : group.slice(0, end)).slice(4).trim();
      const entries = (end < 0 ? "" : group.slice(end))
        .split(/^(?=[-*] )/m)
        .map((entry) => entry.trim())
        .filter((entry) => /^[-*] \S/.test(entry));
      return [name, entries];
    });
}

/**
 * The [Unreleased] entries that the previous release did not have. Main keeps
 * them under [Unreleased] until the next version from the source repository, so
 * without this every automatic release would repeat them.
 */
export function newEntries(changelog, previousChangelog) {
  const unreleased = split(changelog).sections.find((s) => s.unreleased);
  if (!unreleased) throw new Error("CHANGELOG.md has no [Unreleased] section.");
  const published = new Set(
    split(previousChangelog)
      .sections.filter((s) => !s.unreleased)
      .flatMap((s) => groupsOf(s.body).flatMap(([, entries]) => entries)),
  );
  return groupsOf(unreleased.body)
    .map(([name, entries]) => [name, entries.filter((e) => !published.has(e))])
    .filter(([, entries]) => entries.length > 0);
}

const NOTHING_LISTED =
  "- No entries. The pull requests are listed in the release on GitHub.";

const render = (groups) =>
  groups
    .map(([name, entries]) => `### ${name}\n\n${entries.join("\n")}\n`)
    .join("\n");

/**
 * CHANGELOG.md of the release: the new entries under the new version, and the
 * earlier automatic releases, which main does not have.
 */
export function releaseChangelog(
  changelog,
  previousChangelog,
  { version, date },
) {
  const main = split(changelog);
  const groups = newEntries(changelog, previousChangelog);
  const known = new Set(main.sections.map((s) => s.title));
  const older = [
    ...main.sections.filter((s) => s.version),
    ...split(previousChangelog).sections.filter(
      (s) => s.version && !known.has(s.title),
    ),
  ].sort((a, b) => compareVersions(b.version, a.version));
  const body = groups.length
    ? render(groups)
    : `### Changed\n\n${NOTHING_LISTED}\n`;
  return [
    main.preamble,
    "## [Unreleased]\n\n",
    `## [${version}] - ${date}\n\n${body}\n`,
    ...older.map((s) => `${s.body.trimEnd()}\n\n`),
  ]
    .join("")
    .replace(/\n+$/, "\n");
}

/** Sets "version" in package.json or package-lock.json and nothing else. */
export function setPackageVersion(text, version, count) {
  let left = count;
  const result = text.replace(/^(\s*"version": ")[^"]+(")/gm, (m, a, b) =>
    left-- > 0 ? `${a}${version}${b}` : m,
  );
  if (left > 0) throw new Error(`Expected ${count} "version" fields.`);
  return result;
}

// --- release notes ------------------------------------------------------------

/** No notifications: a name in the notes is text, not a mention. */
const withoutMentions = (text) =>
  text.replace(/(^|[^\w`/.@-])@(?=[A-Za-z0-9])/g, "$1");

/** Pull request titles come from outside: one plain line, no markup. */
const plain = (text) =>
  withoutMentions(String(text).replace(/\s+/g, " ").trim())
    .replace(/[\\`*_[\]<>|~#]/g, "\\$&")
    .slice(0, 200);

/** @param {{ changelog: string, previousChangelog: string, version: string, previous: string, pulls?: { number: number, title: string, author?: string | null }[] }} o */
export function notes({
  changelog,
  previousChangelog,
  version,
  previous,
  pulls = [],
}) {
  const groups = newEntries(changelog, previousChangelog)
    .map(([name, entries]) => [
      name,
      entries
        .filter(
          (entry) =>
            entry !== NOTHING_LISTED && !/^[-*] (Cloud|Website):/.test(entry),
        )
        .map(withoutMentions),
    ])
    .filter(([, entries]) => entries.length > 0);
  const parts = [
    groups.length
      ? render(groups).trim()
      : "No changes you will notice on a self-hosted instance.",
  ];
  if (pulls.length) {
    const lines = pulls.map(
      ({ number, title, author }) =>
        `- ${plain(title)} (#${number})${author ? `, by ${plain(author)}` : ""}`,
    );
    parts.push(`### Pull requests\n\n${lines.join("\n")}`);
  }
  parts.push(
    `Upgrading: take a backup, then follow [Updating](https://github.com/timewren/timewren/blob/v${version}/docs/self-hosting.md#updating). [All changes since ${previous}](https://github.com/timewren/timewren/compare/v${previous}...v${version}).`,
  );
  return `${parts.join("\n\n")}\n`;
}

// --- what to do ---------------------------------------------------------------

/**
 * Decides what one run does. `facts` is everything it depends on:
 *   tag:         { version, automatic, released, containsHead } of the highest stable tag
 *   published:   names of all tags, releases and image tags
 *   pkgVersion:  package.json on the commit
 *   pulls:       merged pull requests the highest tag lacks: { number, paths, checks: {name: conclusion} }
 *   breaking:    whether the new changelog entries have a Breaking group
 *   changed:     paths that differ from the highest tag, from pull requests and syncs alike
 *   main:        conclusion of the newest finished "Source checks" on main
 *
 * none = nothing to release, wait = another release comes first (not an error),
 * stop = a maintainer must act, finish = complete a half-made version,
 * release = make the next version.
 */
export function decide({
  tag,
  published,
  pkgVersion,
  pulls,
  breaking,
  changed,
  main,
}) {
  if (!tag.released) {
    return tag.automatic
      ? {
          action: "finish",
          version: tag.version,
          reason: `v${tag.version} was tagged but not finished.`,
        }
      : {
          action: "wait",
          reason: `v${tag.version} is tagged but has no release yet. This runs again when "Publish image" is done.`,
        };
  }
  if (tag.containsHead)
    return { action: "none", reason: `v${tag.version} has this commit.` };
  const shipped = pulls.filter((p) => p.paths.some(isReleasedPath));
  if (shipped.length === 0) {
    return {
      action: "none",
      reason: pulls.length
        ? "The merged pull requests change nothing that is installed."
        : "No pull request was merged since the last release.",
    };
  }
  if (
    compareVersions(parseVersion(pkgVersion), parseVersion(tag.version)) > 0
  ) {
    return {
      action: "wait",
      reason: `package.json is ${pkgVersion}, which is not published yet. This runs again when it is.`,
    };
  }
  for (const { number, checks } of shipped) {
    for (const name of ["Source checks", "DCO"]) {
      if (checks[name] !== "success") {
        return {
          action: "stop",
          reason: `#${number} was merged without a green "${name}" (${checks[name] ?? "not run"}). Run it again on the pull request, then run this workflow again.`,
        };
      }
    }
  }
  if (main !== "success") {
    return {
      action: "stop",
      reason: `The newest finished "Source checks" on main is not green (${main ?? "none found"}). This runs again when the next one is done.`,
    };
  }
  if (breaking) {
    return {
      action: "stop",
      reason:
        "CHANGELOG.md has new Breaking entries. They need a minor version, made by a maintainer.",
    };
  }
  const risky = changed.filter(needsMaintainer);
  if (risky.length > 0) {
    return {
      action: "stop",
      reason: `Migrations, startup or setup files changed since v${tag.version} and have not run in production: ${risky.slice(0, 5).join(", ")}${risky.length > 5 ? ` and ${risky.length - 5} more` : ""}. A maintainer makes this release.`,
    };
  }
  return {
    action: "release",
    version: nextVersion(published),
    reason: `New since v${tag.version}: ${shipped.map((p) => `#${p.number}`).join(", ")}.`,
  };
}

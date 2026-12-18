/**
 * Checks that a built extension belongs to one brand (src/brand/brands.ts).
 *
 *   npm run build:all && node scripts/verify-brand.mjs timetrack
 *   npm run build:timewren:all && node scripts/verify-brand.mjs timewren
 *
 * Without an argument the brand comes from EXT_BRAND (default TimeTrack).
 * Checks both build folders (Chrome and Firefox): the manifest's name,
 * default language, host permissions, title and gecko id, the icons the
 * manifest needs, and that no file names the other brand's product or
 * domains. Run by .github/workflows/browser-extension-ci.yml for both brands.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { BRANDS, brandFromEnv } from "./brands.mjs";

const brand = brandFromEnv(process.argv[2] ?? process.env.EXT_BRAND);
const others = Object.values(BRANDS).filter((b) => b.id !== brand.id);
const errors = [];
const fail = (message) => errors.push(message);

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/** Width and height from a PNG's IHDR chunk. */
function pngSize(path) {
  const buf = readFileSync(path);
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

const sameList = (a, b) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

for (const [target, dir] of Object.entries(brand.outDir)) {
  if (!existsSync(join(dir, "manifest.json"))) {
    fail(`${dir}: no build. Run the ${brand.id} build first.`);
    continue;
  }
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));

  if (manifest.default_locale !== brand.defaultLocale) {
    fail(
      `${dir}: default_locale is ${manifest.default_locale}, expected ${brand.defaultLocale}`,
    );
  }
  if (!sameList(manifest.host_permissions ?? [], brand.hostPermissions)) {
    fail(
      `${dir}: host_permissions ${JSON.stringify(manifest.host_permissions)}, expected ${JSON.stringify(brand.hostPermissions)}`,
    );
  }
  // TimeTrack's manifest has no short_name; other brands get their name.
  if (brand.id !== "timetrack" && manifest.short_name !== brand.name) {
    fail(
      `${dir}: short_name is "${manifest.short_name}", expected "${brand.name}"`,
    );
  }
  if (manifest.action?.default_title !== brand.name) {
    fail(`${dir}: action.default_title is "${manifest.action?.default_title}"`);
  }
  const geckoId = manifest.browser_specific_settings?.gecko?.id;
  if (target === "firefox" && geckoId !== brand.geckoId) {
    fail(`${dir}: gecko id is ${geckoId}, expected ${brand.geckoId}`);
  }

  const defaultMessages = join(
    dir,
    "_locales",
    brand.defaultLocale,
    "messages.json",
  );
  const extName = existsSync(defaultMessages)
    ? JSON.parse(readFileSync(defaultMessages, "utf8")).extName?.message
    : undefined;
  if (!extName?.startsWith(brand.name)) {
    fail(`${dir}: extName in ${brand.defaultLocale} is "${extName}"`);
  }

  const icons = { ...manifest.icons, ...manifest.action?.default_icon };
  for (const [size, file] of Object.entries(icons)) {
    for (const variant of [file, file.replace("icon-", "icon-running-")]) {
      const path = join(dir, variant);
      if (!existsSync(path)) {
        fail(`${dir}: icon ${variant} is missing`);
        continue;
      }
      const [w, h] = pngSize(path);
      if (w !== Number(size) || h !== Number(size)) {
        fail(`${dir}: ${variant} is ${w}x${h}, expected ${size}x${size}`);
      }
    }
  }

  // Nothing in the build may name another brand: not its product name and
  // no URL or mail address on its domain (an account belongs to one brand).
  // The bare domain may appear: src/brand/index.ts refuses it as a
  // server (OTHER_BRAND_DOMAINS).
  const foreign = others.flatMap((other) => [
    new RegExp(`\\b${other.name}\\b`),
    new RegExp(`(?://|@)(?:[\\w-]+\\.)*${other.domain.replace(/\./g, "\\.")}`),
  ]);
  for (const path of files(dir)) {
    if (path.endsWith(".png")) continue;
    const text = readFileSync(path, "utf8");
    for (const pattern of foreign) {
      const match = text.match(pattern);
      if (match) {
        const at = Math.max(0, match.index - 40);
        fail(
          `${relative(".", path)}: names another brand (${pattern}): …${text.slice(at, match.index + 40)}…`,
        );
      }
    }
  }
}

if (errors.length > 0) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exit(1);
}
console.log(
  `✓ ${brand.name}: ${Object.values(brand.outDir).join(" and ")} belong to ${brand.id}`,
);

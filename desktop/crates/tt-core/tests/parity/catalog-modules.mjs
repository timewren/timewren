// Udvidelsens i18n/catalog-modules.ts bruger Vites import.meta.glob, som Node
// ikke har. Her læses de samme kataloger direkte fra web-klonen (web-hooks.mjs
// peger importen herhen).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(process.env.WEB, "browser-extension/src/i18n/messages");

export const modules = {};
for (const lang of readdirSync(root)) {
  for (const file of readdirSync(path.join(root, lang)).filter((f) => f.endsWith(".json"))) {
    modules[`./messages/${lang}/${file}`] = JSON.parse(readFileSync(path.join(root, lang, file), "utf8"));
  }
}

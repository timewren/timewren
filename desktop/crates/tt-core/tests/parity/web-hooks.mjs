// Node-resolve-hook, så web-repoets TypeScript kan importeres direkte af
// generate.ts uden npm install: "@/x" peger på <WEB>/src/x, og importer uden
// filendelse får ".ts"/".tsx" eller "/index.ts" på. Node 23+ stripper selv
// typerne. Registreres synkront af register.mjs (module.registerHooks).
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const web = process.env.WEB;
if (!web) throw new Error("Sæt WEB=<sti til en klon af mahope/timetrack>");
const webSrc = path.resolve(web, "src");

function withExtension(base) {
  for (const ext of ["", ".ts", ".tsx", "/index.ts"]) {
    const candidate = base + ext;
    if (existsSync(candidate) && (ext !== "" || path.extname(candidate))) {
      return candidate;
    }
  }
  return null;
}

export function resolve(specifier, context, next) {
  if (specifier === "./catalog-modules") {
    return next(new URL("./catalog-modules.mjs", import.meta.url).href, context);
  }
  let base = null;
  if (specifier.startsWith("@/")) {
    base = path.join(webSrc, specifier.slice(2));
  } else if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL?.startsWith("file:") &&
    !context.parentURL.includes("/node_modules/")
  ) {
    base = path.resolve(path.dirname(new URL(context.parentURL).pathname), specifier);
  }
  if (base) {
    const file = withExtension(base);
    if (file) {
      const url = pathToFileURL(file).href;
      // Web importerer sine JSON-kataloger uden importattribut; Node kræver den.
      return file.endsWith(".json")
        ? { url, format: "json", importAttributes: { type: "json" }, shortCircuit: true }
        : next(url, context);
    }
  }
  return next(specifier, context);
}

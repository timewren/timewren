#!/usr/bin/env node
// `npm run lint:mutations`: finds tRPC mutations in client code whose failure
// is never shown to the user.
//
// A mutation counts as handled when one of these is true in the same file:
//   - the useMutation options have onError (or spread another object)
//   - <name>.error / <name>.isError is read, or destructured
//   - a <name>.mutate(...) call has onError in its second argument
//   - every <name>.mutateAsync(...) call is inside a try with a catch, or has
//     .catch(...) in its promise chain, or is inside useAutoSave (which shows
//     its own toast), or is in a named function that is only called that way
//     or handed to a shared component that shows the error (onImport, onPreview)
// Anything the script cannot follow counts as unhandled.
//
// Deliberate background calls, and the findings that existed when the check
// came in, are listed per file and procedure in
// scripts/lint-mutations-baseline.json. The check fails when a file gets an
// unhandled mutation that is not there.
//
//   npm run lint:mutations              check against the baseline
//   npm run lint:mutations -- --update  rewrite the baseline
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "oxc-parser";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const BASELINE = resolve(root, "scripts/lint-mutations-baseline.json");
const ROOTS = ["src/app", "src/components", "src/hooks"];
// Props whose receiver catches and shows the error from the function passed in
const ERROR_SHOWING_PROPS = new Set(["onImport", "onPreview"]);
const SKIP = /(\.test\.|\.dbtest\.|__tests__)/;

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return files(path);
    return /\.tsx?$/.test(e.name) && !SKIP.test(path) ? [path] : [];
  });
}

function walk(node, visit, parents = []) {
  if (!node || typeof node.type !== "string") return;
  visit(node, parents);
  const next = [...parents, node];
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const v of value) walk(v, visit, next);
    else if (value && typeof value === "object") walk(value, visit, next);
  }
}

const propName = (node) =>
  node?.type === "MemberExpression" && !node.computed
    ? node.property.name
    : undefined;

function memberPath(node) {
  const parts = [];
  let cur = node;
  while (cur?.type === "MemberExpression") {
    parts.unshift(propName(cur) ?? "?");
    cur = cur.object;
  }
  if (cur?.type === "Identifier") parts.unshift(cur.name);
  return parts;
}

const hasKey = (obj, key) =>
  obj?.type === "ObjectExpression" &&
  obj.properties.some((p) => p.type === "SpreadElement" || p.key?.name === key);

// True when a promise chain that starts at `node` ends up in .catch(...),
// also after .then(...) or .finally(...).
function chainHasCatch(node, parents) {
  let current = node;
  for (let i = parents.length - 1; i > 0; i -= 2) {
    const member = parents[i];
    const call = parents[i - 1];
    if (member.object !== current || call.callee !== member) return false;
    const method = propName(member);
    if (method === "catch") return true;
    if (method !== "then" && method !== "finally") return false;
    current = call;
  }
  return false;
}

// Name of the closest enclosing function, or null when it is anonymous.
function enclosingFunction(parents) {
  for (let i = parents.length - 1; i >= 0; i--) {
    const { type, id } = parents[i];
    if (type === "FunctionDeclaration") return id?.name ?? null;
    if (type === "ArrowFunctionExpression" || type === "FunctionExpression") {
      const owner = parents[i - 1];
      return owner?.type === "VariableDeclarator" ? owner.id.name : null;
    }
  }
  return null;
}

const ERROR_FIELDS = new Set(["error", "isError", "failureReason", "status"]);

/** Ubehandlede mutationer i én fil: [{ procedure, line }]. */
export function findSilentMutations(file, source) {
  if (!/useMutation\b/.test(source)) return [];
  const { program } = parseSync(file, source);
  const line = (pos) => source.slice(0, pos).split("\n").length;
  const hooks = [];
  const reads = new Map(); // name -> Set(fields)
  const calls = []; // {name, method, handled}
  const shownByReceiver = new Set(); // funktionsnavne
  walk(program, (node, parents) => {
    if (
      node.type === "JSXAttribute" &&
      ERROR_SHOWING_PROPS.has(node.name.name) &&
      node.value?.expression?.type === "Identifier"
    ) {
      shownByReceiver.add(node.value.expression.name);
    }
    if (node.type === "MemberExpression" && node.object.type === "Identifier") {
      const set = reads.get(node.object.name) ?? new Set();
      set.add(propName(node));
      reads.set(node.object.name, set);
    }
    if (node.type !== "CallExpression") return;
    const path = memberPath(node.callee);
    const method = path.at(-1);

    if (path[0] === "trpc" && method === "useMutation") {
      const parent = parents.at(-1);
      const id = parent?.type === "VariableDeclarator" ? parent.id : null;
      hooks.push({
        procedure: path.slice(1, -1).join("."),
        line: line(node.start),
        name: id?.type === "Identifier" ? id.name : null,
        fields:
          id?.type === "ObjectPattern"
            ? id.properties.map((p) => ({
                key: p.key?.name ?? "...",
                local: p.value?.name ?? p.value?.left?.name ?? null,
              }))
            : null,
        options: node.arguments[0],
      });
    }

    const bare = node.callee.type === "Identifier" ? node.callee.name : null;
    if (method === "mutate" || method === "mutateAsync" || bare) {
      const caught =
        chainHasCatch(node, parents) ||
        // useAutoSave shows its own error toast with a retry
        parents.some(
          (p) => p.type === "CallExpression" && p.callee.name === "useAutoSave",
        ) ||
        parents.some(
          (p, i) =>
            p.type === "TryStatement" &&
            p.handler &&
            (parents[i + 1] ?? node) === p.block,
        );
      calls.push({
        name: bare ?? path.slice(0, -1).join("."),
        method: bare ? "bare" : method,
        handled: hasKey(node.arguments[1], "onError") || caught,
        caught,
        within: enclosingFunction(parents),
      });
    }
  });

  // A call in a helper is safe when the helper is called somewhere in the file
  // and every such call is itself caught. One level only.
  const callersCatch = (name) => {
    if (shownByReceiver.has(name)) return true;
    const callers = name ? calls.filter((c) => c.name === name) : [];
    return callers.length > 0 && callers.every((c) => c.caught);
  };

  return hooks
    .filter((hook) => {
      const errorRead = hook.fields
        ? hook.fields.some((f) => ERROR_FIELDS.has(f.key) || f.key === "...")
        : [...(reads.get(hook.name) ?? [])].some((f) => ERROR_FIELDS.has(f));
      if (hasKey(hook.options, "onError") || errorRead) return false;
      // Options som variabel eller funktionskald kan ikke følges
      if (hook.options && hook.options.type !== "ObjectExpression") return true;
      const names = hook.fields
        ? hook.fields.filter((f) => /^mutate/.test(f.key)).map((f) => f.local)
        : [hook.name];
      const own = calls.filter((c) => names.includes(c.name));
      // Ingen kald i filen: givet videre til et barn eller en hook
      if (own.length === 0) return true;
      return !own.every((c) =>
        c.method === "mutate"
          ? c.handled || shownByReceiver.has(c.within)
          : c.caught || c.handled || callersCatch(c.within),
      );
    })
    .map(({ procedure, line }) => ({ procedure, line }));
}

/** Fund ud over baseline: pr. fil og procedure. */
export function compareToBaseline(current, baseline) {
  const regressions = [];
  const improvements = [];
  const keys = new Set([...Object.keys(current), ...Object.keys(baseline)]);
  for (const file of [...keys].sort()) {
    const procedures = new Set([
      ...Object.keys(current[file] ?? {}),
      ...Object.keys(baseline[file] ?? {}),
    ]);
    for (const procedure of [...procedures].sort()) {
      const now = current[file]?.[procedure] ?? 0;
      const allowed = baseline[file]?.[procedure] ?? 0;
      if (now > allowed) regressions.push({ file, procedure });
      else if (now < allowed) improvements.push({ file, procedure });
    }
  }
  return { regressions, improvements };
}

function main() {
  const current = {};
  let total = 0;
  for (const file of ROOTS.flatMap((dir) => files(join(root, dir))).sort()) {
    const rel = file
      .slice(root.length + 1)
      .split("\\")
      .join("/");
    for (const { procedure } of findSilentMutations(
      file,
      readFileSync(file, "utf8"),
    )) {
      current[rel] ??= {};
      current[rel][procedure] = (current[rel][procedure] ?? 0) + 1;
      total++;
    }
  }

  if (process.argv.includes("--update")) {
    writeFileSync(BASELINE, `${JSON.stringify(current, null, 2)}\n`);
    console.log(`lint:mutations: baseline written, ${total} findings`);
    return;
  }

  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  const { regressions, improvements } = compareToBaseline(current, baseline);
  for (const r of improvements) {
    console.log(`lint:mutations: below baseline: ${r.file} ${r.procedure}`);
  }
  if (regressions.length > 0) {
    console.error(
      "lint:mutations: mutations that fail without telling the user:",
    );
    for (const r of regressions) console.error(`  ${r.file} ${r.procedure}`);
    console.error(
      "Add onError (see src/lib/trpc/error-toast.ts), or update the baseline if the call runs in the background on purpose.",
    );
    process.exit(1);
  }
  console.log(`lint:mutations: ok (${total} baselined)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

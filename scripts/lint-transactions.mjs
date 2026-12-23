#!/usr/bin/env node
// `npm run lint:transactions`: inside a database transaction, use only the
// transaction's own handle.
//
// A transaction holds one connection from the pool. Code in its callback that
// also uses the pool (`db`, `ctx.db`) waits for a second connection while it
// holds the first, so enough simultaneous calls can wait for each other. Pass
// `tx` to the lookup, or read before the transaction starts.
//
// Checked: the inline callback of `<handle>.transaction(...)` and of
// `withReservedConnection(...)`. Inside it these are findings: `db`, any
// `<x>.db` (`ctx.db`, `opts.ctx.db`) and the handle `.transaction` was called
// on. A parameter that shadows the name (`db.transaction(async (db) => …)`) is
// the transaction itself and is fine, and so are types (`tx as typeof db`).
//
// Limits: a function called from the callback is not followed, so one that
// imports `db` itself is not seen.
//
// A deliberate use needs a reason, on the line or in the comment right above:
//   // transaction-pool-ok: runs after commit, no connection is held
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "oxc-parser";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOW = /transaction-pool-ok:\s*\S+/;
const TEST_FILE = /\.(test|dbtest|perf)\.tsx?$|\/__(tests|model|mocks)__\//;

const isFunction = (node) =>
  node?.type === "ArrowFunctionExpression" ||
  node?.type === "FunctionExpression" ||
  node?.type === "FunctionDeclaration";

/** `a`, `a.b`, `this.a`: the text of a plain handle, otherwise null. */
function handleText(node) {
  if (!node) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "ThisExpression") return "this";
  if (node.type === "MemberExpression" && !node.computed) {
    const object = handleText(node.object);
    return object && `${object}.${node.property.name}`;
  }
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "ParenthesizedExpression"
  ) {
    return handleText(node.expression);
  }
  return null;
}

/** Names a binding pattern introduces. */
function boundNames(pattern, names = []) {
  if (!pattern) return names;
  switch (pattern.type) {
    case "Identifier":
      names.push(pattern.name);
      break;
    case "ObjectPattern":
      for (const p of pattern.properties)
        boundNames(p.type === "RestElement" ? p.argument : p.value, names);
      break;
    case "ArrayPattern":
      for (const e of pattern.elements) boundNames(e, names);
      break;
    case "AssignmentPattern":
      boundNames(pattern.left, names);
      break;
    case "RestElement":
      boundNames(pattern.argument, names);
      break;
    case "TSParameterProperty":
      boundNames(pattern.parameter, names);
      break;
  }
  return names;
}

/** The callback and the handle of a call that holds a pool connection. */
function connectionHolder(node) {
  if (node.type !== "CallExpression") return null;
  const callback = node.arguments.find(isFunction);
  if (!callback) return null;
  const { callee } = node;
  if (callee.type === "Identifier" && callee.name === "withReservedConnection")
    return { callback, handle: null };
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.name === "transaction"
  )
    return { callback, handle: handleText(callee.object) };
  return null;
}

/** Findings in one file: [{ line, handle }]. */
export function findPoolUse(source, filename = "file.ts") {
  const { program, comments, errors } = parseSync(filename, source);
  if (errors.length > 0)
    throw new Error(`${filename}: ${errors[0].message ?? "parse error"}`);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++)
    if (source[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };

  // Lines a reason covers: its own, and the first line after its comment block.
  const commentLines = new Set();
  const reasonLines = [];
  const allowed = new Set();
  for (const c of comments) {
    const first = lineOf(c.start);
    const last = lineOf(c.end);
    const ownLine = !source.slice(lineStarts[first - 1], c.start).trim();
    if (ownLine) for (let l = first; l <= last; l++) commentLines.add(l);
    if (!ALLOW.test(c.value)) continue;
    if (ownLine) reasonLines.push(last);
    else allowed.add(first);
  }
  for (const line of reasonLines) {
    let next = line + 1;
    while (commentLines.has(next)) next++;
    allowed.add(next);
  }

  const findings = [];
  // `pool`: handle texts that mean the pool here; null outside a callback.
  // `own`: parameters inside the callback, so never the pool.
  function report(node, handle) {
    const line = lineOf(node.start);
    if (!allowed.has(line)) findings.push({ line, handle });
  }
  const isPool = (text, pool, own) =>
    pool !== null &&
    text !== null &&
    !own.has(text.split(".")[0]) &&
    (pool.has(text) || text.endsWith(".db"));

  function visit(node, pool, own) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, pool, own);
      return;
    }
    if (typeof node.type !== "string") return;

    // Types never run. The TS wrappers around a value keep their expression.
    if (node.type.startsWith("TS")) {
      if (node.expression) visit(node.expression, pool, own);
      return;
    }

    const holder = connectionHolder(node);
    if (holder) {
      const { callback, handle } = holder;
      visit(node.callee, pool, own);
      for (const arg of node.arguments)
        if (arg !== callback) visit(arg, pool, own);
      const inner = new Set(pool ?? ["db"]);
      if (handle && !own.has(handle.split(".")[0])) inner.add(handle);
      const names = callback.params.flatMap((p) => boundNames(p));
      visit(callback.params, inner, new Set([...own, ...names]));
      visit(callback.body, inner, new Set([...own, ...names]));
      return;
    }

    if (isFunction(node)) {
      // Outside a transaction a parameter named `db` is still the pool.
      const names = pool ? node.params.flatMap((p) => boundNames(p)) : [];
      const scope = names.length > 0 ? new Set([...own, ...names]) : own;
      visit(node.params, pool, scope);
      visit(node.body, pool, scope);
      return;
    }

    if (node.type === "MemberExpression") {
      const text = handleText(node);
      if (isPool(text, pool, own)) {
        report(node, text);
        return;
      }
      visit(node.object, pool, own);
      if (node.computed) visit(node.property, pool, own);
      return;
    }
    if (node.type === "Property") {
      if (node.computed) visit(node.key, pool, own);
      visit(node.value, pool, own);
      return;
    }
    if (node.type === "Identifier") {
      if (isPool(node.name, pool, own)) report(node, node.name);
      return;
    }
    for (const key of Object.keys(node)) {
      if (key !== "type" && key !== "start" && key !== "end")
        visit(node[key], pool, own);
    }
  }
  visit(program.body, null, new Set());
  return findings;
}

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
      yield full;
  }
}

export function checkTree(base = root) {
  const findings = [];
  let transactions = 0;
  for (const file of sourceFiles(path.join(base, "src"))) {
    const rel = path.relative(base, file).split(path.sep).join("/");
    if (TEST_FILE.test(rel)) continue;
    const source = readFileSync(file, "utf8");
    if (!/\.transaction\(|withReservedConnection\(/.test(source)) continue;
    transactions++;
    for (const f of findPoolUse(source, rel))
      findings.push({ file: rel, ...f });
  }
  return { findings, files: transactions };
}

function main() {
  const { findings, files } = checkTree();
  // An empty scan means the check itself is broken.
  if (files === 0) throw new Error("lint:transactions: found no transactions");
  if (findings.length === 0) {
    console.log(
      `lint:transactions: ${files} files with transactions, none use the pool inside one`,
    );
    return;
  }
  for (const f of findings)
    console.error(
      `${f.file}:${f.line} uses \`${f.handle}\` inside a transaction`,
    );
  console.error(
    `\nlint:transactions: ${findings.length} findings. Use the transaction's own handle, or read before it starts. A deliberate use needs \`// transaction-pool-ok: <reason>\`.`,
  );
  process.exit(1);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main();

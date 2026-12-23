// SPDX-FileCopyrightText: 2025-present Mahope
// SPDX-License-Identifier: AGPL-3.0-only
// Finds SQL that is not expand-only: anything that can break the previous
// release while it still runs on the migrated database. Pure functions, no
// database. Used by scripts/check-migration-safety.mjs; the rules and the
// notes that allow an exception are described in docs/RELEASING.md.
//
// Known limits: a column added with IF NOT EXISTS is taken as new, function
// bodies are not read, and index builds that lock a table are not reported.

const IDENT = new Set(["word", "quoted"]);

/** @param {string} sql */
function tokenize(sql) {
  const tokens = [];
  let line = 1;
  let i = 0;
  const push = (type, end, value) => {
    const text = sql.slice(i, end);
    tokens.push({ type, text, value: value ?? text, line });
    line += text.split("\n").length - 1;
    i = end;
  };
  const match = (regex) => {
    regex.lastIndex = i;
    return regex.exec(sql)?.[0];
  };
  while (i < sql.length) {
    let text = match(/\s+/y);
    if (text) {
      line += text.split("\n").length - 1;
      i += text.length;
      continue;
    }
    text = match(/--[^\n]*/y);
    if (text) {
      push("comment", i + text.length);
      continue;
    }
    if (sql.startsWith("/*", i)) {
      let depth = 0;
      let end = i;
      do {
        if (sql.startsWith("/*", end)) {
          depth++;
          end += 2;
        } else if (sql.startsWith("*/", end)) {
          depth--;
          end += 2;
        } else end++;
      } while (depth > 0 && end < sql.length);
      push("comment", end);
      continue;
    }
    text =
      match(/[eE]'(?:[^'\\]|\\[\s\S]|'')*'?/y) ?? match(/'(?:[^']|'')*'?/y);
    if (text) {
      push("string", i + text.length);
      continue;
    }
    text = match(/"(?:[^"]|"")*"?/y);
    if (text) {
      push("quoted", i + text.length, text.slice(1, -1).replaceAll('""', '"'));
      continue;
    }
    text = match(/\$(?:[A-Za-z_]\w*)?\$/y);
    if (text) {
      const close = sql.indexOf(text, i + text.length);
      const end = close < 0 ? sql.length : close;
      push(
        "body",
        close < 0 ? end : end + text.length,
        sql.slice(i + text.length, end),
      );
      continue;
    }
    text = match(/[\p{L}_][\p{L}\p{N}_$]*/uy);
    if (text) {
      push("word", i + text.length, text.toLowerCase());
      continue;
    }
    text = match(/::|:=|\d+(?:\.\d+)?|[\s\S]/uy);
    push("punct", i + text.length);
  }
  return tokens;
}

/** True when `tokens` has the unquoted words `words` from index `at`. */
const has = (tokens, at, ...words) =>
  words.every(
    (word, n) =>
      tokens[at + n]?.type === "word" &&
      tokens[at + n].value === word.toLowerCase(),
  );

/** Splits on `separator` tokens that are outside parentheses. */
function split(tokens, separator) {
  const parts = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.text === "(") depth++;
    if (token.text === ")") depth--;
    if (depth === 0 && token.text === separator) parts.push([]);
    else parts.at(-1).push(token);
  }
  return parts;
}

/** Only the tokens outside parentheses. */
function outside(tokens) {
  let depth = 0;
  return tokens.filter((token) => {
    if (token.text === "(") return depth++ < 0;
    if (token.text === ")") return --depth < 0;
    return depth === 0;
  });
}

/** Tokens inside the first pair of parentheses from `at`. */
function group(tokens, at = 0) {
  const start = tokens.findIndex((t, i) => i >= at && t.text === "(");
  if (start < 0) return [];
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    if (tokens[i].text === "(") depth++;
    if (tokens[i].text === ")" && --depth === 0)
      return tokens.slice(start + 1, i);
  }
  return tokens.slice(start + 1);
}

/**
 * Statements with the migration-lint notes written above them, inside them or
 * after them on the same line. In a
 * PL/pgSQL body the control structure is split off, so `IF x THEN DROP ...`
 * gives the DROP as its own statement.
 */
function statements(sql, plpgsql) {
  const result = [];
  let current = { tokens: [], notes: [] };
  let depth = 0;
  let cases = 0;
  let declaring = false;
  let endLine = 0;
  const flush = () => {
    if (current.tokens.length > 0) {
      result.push(current);
      current = { tokens: [], notes: [] };
    }
    depth = 0;
    cases = 0;
  };
  for (const token of tokenize(sql)) {
    if (token.type === "comment") {
      const note = /^--\s*migration-lint:(.*)$/.exec(token.text);
      if (note) {
        const trailing = current.tokens.length === 0 && token.line === endLine;
        const target = trailing ? result.at(-1) : current;
        target.notes.push(note[1].trim());
      }
      if (!plpgsql && /^--> statement-breakpoint/.test(token.text)) flush();
      continue;
    }
    if (declaring) {
      declaring = !(token.type === "word" && token.value === "begin");
      continue;
    }
    if (token.text === "(") depth++;
    if (token.text === ")") depth--;
    if (token.text === ";") {
      if (current.tokens.length > 0) endLine = token.line;
      flush();
      continue;
    }
    if (plpgsql && depth === 0 && token.type === "word") {
      if (token.value === "declare") {
        declaring = true;
        continue;
      }
      if (token.value === "case") cases++;
      if (token.value === "end" && cases > 0) cases--;
      else if (
        cases === 0 &&
        ["begin", "then", "else", "loop"].includes(token.value)
      ) {
        flush();
        continue;
      }
    }
    current.tokens.push(token);
  }
  flush();
  return result;
}

/** Reads `[schema.]name` at `at`. `public.` is left out of the name. */
function readName(tokens, at) {
  const parts = [];
  let i = at;
  while (IDENT.has(tokens[i]?.type)) {
    parts.push(tokens[i].value);
    i++;
    if (tokens[i]?.text !== ".") break;
    i++;
  }
  if (parts[0] === "public" && parts.length > 1) parts.shift();
  return { name: parts.join("."), next: i };
}

const skip = (tokens, at, ...words) =>
  has(tokens, at, ...words) ? at + words.length : at;

const breaks = (rule, message) => ({ kind: "breaks", rule, message });
const review = (rule, message) => ({ kind: "review", rule, message });

const DROP = breaks("drop", "drops something the previous release may use");
const RENAME = breaks("rename", "renames something the previous release uses");
const TYPE = breaks("change-type", "changes the type of an existing column");
const NOT_NULL = breaks(
  "set-not-null",
  "sets NOT NULL on an existing column, so writes from the previous release can fail",
);
const DEFAULT = breaks(
  "change-default",
  "changes the default the previous release relies on",
);
// Not a removal, so no released version can have prepared for it: no note.
const REQUIRED = {
  kind: "never",
  rule: "required-column",
  message:
    "adds a NOT NULL column without a default, so inserts from the previous release fail",
};
const CONSTRAINT = breaks(
  "new-constraint",
  "adds a rule to an existing table that writes from the previous release can violate",
);
const REWRITE = review("rewrites-data", "changes existing rows");
const unknown = (what) => review("unknown", `cannot judge: ${what}`);

const EXPRESSION_WORDS = new Set(
  "and or not is null in true false between like ilike similar to any all array distinct from case when then else end interval".split(
    " ",
  ),
);

/** True when a CHECK expression reads nothing but columns added in this file. */
function readsOnly(expression, columns) {
  return expression.every((token, i) => {
    if (!IDENT.has(token.type)) return true;
    if (token.type === "word" && EXPRESSION_WORDS.has(token.value)) return true;
    const next = expression[i + 1]?.text;
    if (next === "(" || next === "." || expression[i - 1]?.text === "::")
      return true;
    return columns.has(token.value);
  });
}

/** Splits on the word `word` outside parentheses. */
function splitWord(tokens, word) {
  const parts = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.text === "(") depth++;
    if (token.text === ")") depth--;
    if (depth === 0 && has([token], 0, word)) parts.push([]);
    else parts.at(-1).push(token);
  }
  return parts;
}

// These can turn NULL into false. Other operators and functions are taken to
// return NULL for NULL, which a CHECK accepts.
const READS_NULL = new Set(
  "is isnull notnull case coalesce num_nulls num_nonnulls concat concat_ws".split(
    " ",
  ),
);

/**
 * True when a CHECK on new columns is not false for an insert that leaves the
 * columns out. Unclear expressions count as false; `a IS NULL OR (...)` is
 * always understood.
 */
function acceptsOldInserts(expression, columns) {
  const inner = group(expression);
  if (expression[0]?.text === "(" && inner.length === expression.length - 2)
    return acceptsOldInserts(inner, columns);

  // The AND and OR inside CASE do not split the whole expression.
  if (!outside(expression).some((token) => has([token], 0, "case"))) {
    const either = splitWord(expression, "or");
    if (either.length > 1)
      return either.some((part) => acceptsOldInserts(part, columns));
    const both = splitWord(expression, "and");
    if (both.length > 1)
      return both.every((part) => acceptsOldInserts(part, columns));
  }

  let end = 0;
  while (expression[end + 1]?.text === ".") end += 2;
  const column = columns.get(expression[end]?.value);
  const test = expression.slice(end + 1);
  if (column && test.length === 2 && has(test, 0, "is", "null"))
    return column.nullWhenOmitted;
  if (column && test.length === 3 && has(test, 0, "is", "not", "null"))
    return !column.nullWhenOmitted;
  return !expression.some(
    (token) => token.type === "word" && READS_NULL.has(token.value),
  );
}

const isSafeCheck = (expression, columns) =>
  readsOnly(expression, columns) && acceptsOldInserts(expression, columns);

/** True when a unique rule has a key that is NULL in every old insert. */
function hasNewNullableKey(tokens, at, columns) {
  if (tokens.some((_, i) => has(tokens, i, "nulls", "not", "distinct")))
    return false;
  return split(group(tokens, at), ",").some(
    (key) =>
      IDENT.has(key[0]?.type) &&
      key[1]?.text !== "(" &&
      columns.get(key[0].value)?.nullWhenOmitted,
  );
}

function lintAddColumn(action, at, columns) {
  const i = skip(action, skip(action, at, "column"), "if", "not", "exists");
  const name = action[i]?.value;
  const clauses = outside(action.slice(i + 1));
  const at0 = (...words) => clauses.some((_, n) => has(clauses, n, ...words));
  const hasDefault =
    at0("generated") ||
    /^(small|big)?serial\d?$/.test(clauses[0]?.value ?? "") ||
    clauses.some(
      (_, n) =>
        has(clauses, n, "default") &&
        !has(clauses, n - 1, "set") &&
        !has(clauses, n + 1, "null"),
    );
  const notNull = at0("not", "null");
  columns.set(name, { nullWhenOmitted: !hasDefault && !notNull });

  if (at0("primary", "key")) return [CONSTRAINT];
  if (notNull && !hasDefault) return [REQUIRED];
  if (at0("unique") && (hasDefault || at0("nulls", "not", "distinct")))
    return [CONSTRAINT];
  const unsafe = action.some(
    (_, n) =>
      n > i &&
      has(action, n, "check") &&
      !isSafeCheck(group(action, n), columns),
  );
  return unsafe ? [CONSTRAINT] : [];
}

function lintAdd(action, columns) {
  const i = has(action, 1, "constraint") ? 3 : 1;
  if (has(action, i, "unique"))
    return hasNewNullableKey(action, i, columns) ? [] : [CONSTRAINT];
  if (has(action, i, "check"))
    return isSafeCheck(group(action, i), columns) ? [] : [CONSTRAINT];
  if (has(action, i, "foreign", "key"))
    return hasNewNullableKey(action, i, columns) ? [] : [CONSTRAINT];
  if (has(action, i, "not", "null")) return [NOT_NULL];
  if (i === 3 || has(action, i, "primary", "key") || has(action, i, "exclude"))
    return [CONSTRAINT];
  return lintAddColumn(action, 1, columns);
}

function lintAlterTable(tokens, context) {
  let i = skip(tokens, 2, "if", "exists");
  i = skip(tokens, i, "only");
  const { name, next } = readName(tokens, i);
  if (context.created.has(name)) return [];
  if (!context.columns.has(name)) context.columns.set(name, new Map());
  const columns = context.columns.get(name);

  return split(tokens.slice(next), ",").flatMap((action) => {
    if (has(action, 0, "add")) return lintAdd(action, columns);
    if (has(action, 0, "drop")) return [DROP];
    if (has(action, 0, "rename") || has(action, 0, "set", "schema"))
      return [RENAME];
    if (has(action, 0, "alter")) {
      // The word COLUMN is optional: ALTER [COLUMN] name ...
      const n = skip(action, 1, "column") + 1;
      const added = columns.get(action[n - 1]?.value);
      // The previous release never writes a column added in this file.
      if (added && has(action, n, "set", "default")) {
        added.nullWhenOmitted = false;
        return [];
      }
      if (has(action, n, "set", "not", "null")) return [NOT_NULL];
      if (has(action, n, "drop", "not", "null")) return [];
      if (has(action, n, "set", "default") || has(action, n, "drop", "default"))
        return [DEFAULT];
      if (has(action, n, "type") || has(action, n, "set", "data", "type"))
        return [TYPE];
    }
    const words = action.slice(0, 4).map((token) => token.text);
    return [unknown(`ALTER TABLE ... ${words.join(" ")}`)];
  });
}

function lintAlter(tokens, context) {
  if (has(tokens, 1, "table")) return lintAlterTable(tokens, context);
  const contains = (...words) =>
    tokens.some((_, i) => has(tokens, i, ...words));
  if (contains("rename") || contains("set", "schema")) return [RENAME];
  if (has(tokens, 1, "type") && contains("add", "value")) return [];
  return [unknown(`ALTER ${tokens[1]?.text ?? ""}`)];
}

const ADDITIVE_OBJECTS = new Set(
  "index type sequence extension schema view materialized function domain".split(
    " ",
  ),
);

function lintCreate(tokens, context) {
  let i = 1;
  while (["temp", "temporary", "unlogged"].includes(tokens[i]?.value)) i++;
  if (has(tokens, i, "table")) {
    const at = skip(tokens, i + 1, "if", "not", "exists");
    const { name } = readName(tokens, at);
    if (!context.existingTables.has(name)) context.created.add(name);
    return [];
  }
  if (has(tokens, 1, "unique", "index")) {
    const on = tokens.findIndex((_, n) => has(tokens, n, "on"));
    const { name, next } = readName(tokens, skip(tokens, on + 1, "only"));
    if (context.created.has(name)) return [];
    const columns = context.columns.get(name) ?? new Map();
    return hasNewNullableKey(tokens, next, columns) ? [] : [CONSTRAINT];
  }
  if (ADDITIVE_OBJECTS.has(tokens[1]?.value)) return [];
  return [unknown(`CREATE ${tokens[1]?.text ?? ""}`)];
}

/** SQL built at run time: only its string literals can be read. */
function lintExecute(tokens) {
  const text = tokens
    .filter((token) => token.type === "string" || token.type === "body")
    .map((token) => token.value)
    .join(" ");
  if (/\bDROP\s+DEFAULT\b|\bSET\s+DEFAULT\b/i.test(text)) return [DEFAULT];
  if (/\bDROP\b(?!\s+NOT\s+NULL)/i.test(text)) return [DROP];
  if (/\bRENAME\b/i.test(text)) return [RENAME];
  if (/\bSET\s+NOT\s+NULL\b/i.test(text)) return [NOT_NULL];
  if (/\bDATA\s+TYPE\b|\bALTER\s+COLUMN\s+\S+\s+TYPE\b/i.test(text))
    return [TYPE];
  return [
    review("dynamic-sql", "builds SQL at run time, which cannot be read"),
  ];
}

const HARMLESS = new Set("select set reset comment analyze".split(" "));
const PLPGSQL = new Set(
  "perform null raise return if elsif elseif end exception when exit continue while for foreach assert get".split(
    " ",
  ),
);

function lintStatement(tokens, context, plpgsql) {
  const first = tokens[0].type === "word" ? tokens[0].value : "";
  // Data changes can hide behind WITH, FOR ... IN and ON CONFLICT.
  const changesRows = tokens.some(
    (_, i) =>
      (has(tokens, i, "update") &&
        !has(tokens, i - 1, "for") &&
        !has(tokens, i - 1, "key") &&
        !has(tokens, i - 1, "on")) ||
      has(tokens, i, "delete", "from"),
  );
  switch (first) {
    case "drop":
      return [DROP];
    case "alter":
      return lintAlter(tokens, context);
    case "create":
      return lintCreate(tokens, context);
    case "update":
    case "delete":
    case "truncate":
    case "merge":
      return [REWRITE];
    case "insert":
    case "with":
      return changesRows ? [REWRITE] : [];
    case "do": {
      const body = tokens.find((token) => token.type === "body");
      if (!body) return [unknown("DO without a $$ body")];
      return lintAll(body.value, context, true, body.line - 1);
    }
  }
  if (HARMLESS.has(first)) return [];
  if (plpgsql) {
    if (first === "execute") return lintExecute(tokens);
    if (PLPGSQL.has(first)) return changesRows ? [REWRITE] : [];
    if (tokens[1]?.text === ":=" || tokens[1]?.text === "=") return [];
  }
  return [unknown(tokens[0].text)];
}

/** What a note allows, or why it is not valid. */
function readNote(note, releasedVersions) {
  const [, kind, version, reason] =
    /^(contract|reviewed)\b(?:\s+v(\d+\.\d+\.\d+)\b)?\s*(.*)$/.exec(note) ?? [];
  if (!kind) return { problem: 'must start with "contract" or "reviewed"' };
  if (reason.length < 10) return { problem: "needs a reason" };
  if (kind === "reviewed") return { allows: ["review"] };
  if (!version)
    return { problem: "needs the release that stopped using it, as vX.Y.Z" };
  if (!releasedVersions.includes(version))
    return { problem: `v${version} is not a released version in CHANGELOG.md` };
  return { allows: ["review", "breaks"] };
}

function lintAll(sql, context, plpgsql = false, lineOffset = 0) {
  return statements(sql, plpgsql).flatMap(({ tokens, notes }) => {
    const line = tokens[0].line + lineOffset;
    const read = notes.map((note) => readNote(note, context.releasedVersions));
    const allowed = new Set(read.flatMap((note) => note.allows ?? []));
    const found = lintStatement(tokens, context, plpgsql)
      .filter((finding) => !allowed.has(finding.kind))
      .map((finding) => ({ line, ...finding }));
    const bad = read
      .filter((note) => note.problem)
      .map((note) => ({
        line,
        kind: "breaks",
        rule: "bad-annotation",
        message: `migration-lint note ${note.problem}`,
      }));
    return [...found, ...bad];
  });
}

/** Names of the tables a migration creates. */
export function createdTables(sql) {
  const context = {
    existingTables: new Set(),
    created: new Set(),
    columns: new Map(),
    releasedVersions: [],
  };
  lintAll(sql, context);
  return [...context.created];
}

/**
 * @param {string} sql
 * @param {{ existingTables?: string[], releasedVersions?: string[] }} [options]
 * @returns {{ line: number, rule: string, kind: string, message: string }[]}
 */
export function lintMigration(
  sql,
  { existingTables = [], releasedVersions = [] } = {},
) {
  return lintAll(sql, {
    existingTables: new Set(existingTables),
    created: new Set(),
    columns: new Map(),
    releasedVersions,
  });
}

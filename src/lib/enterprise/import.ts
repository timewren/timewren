import type { Locale } from "@/i18n/config";
import { currentSyncLocale, syncT } from "@/i18n/sync-text";
import { parseImportDay, parseImportHours } from "@/lib/imports/values";

/**
 * Pure helpers til bulk-import af medarbejdere fra CSV.
 * Parsing og validering er adskilt fra server-mutationen så de kan testes.
 */

export interface EmployeeImportRow {
  name: string;
  email: string;
  department: string | null;
  role: "admin" | "hr" | "manager" | "member";
  weeklyHours: number;
  managerEmail: string | null;
  startDate: string | null; // YYYY-MM-DD
}

export interface ManagerLink {
  email: string;
  profileId: string;
  managerProfileId: string;
}

export interface MissingManager {
  email: string;
  managerEmail: string;
  reason: "not_found" | "self" | "cycle";
}

/**
 * Andet pas i importen (#464): oversæt managerEmail → managerId for hver
 * række, uafhængigt af rækkefølgen i filen. `lookupProfileId` slår en email
 * op blandt både nyoprettede og eksisterende profiler. Selv-reference og
 * cykler inden for filen (A→B→A) springes over og rapporteres.
 */
export function resolveImportManagers(
  rows: Array<Pick<EmployeeImportRow, "email" | "managerEmail">>,
  lookupProfileId: (email: string) => string | null,
): { links: ManagerLink[]; missing: MissingManager[] } {
  const links: ManagerLink[] = [];
  const missing: MissingManager[] = [];
  const accepted = new Map<string, string>(); // email → managerEmail

  for (const r of rows) {
    if (!r.managerEmail) continue;
    const email = r.email.toLowerCase();
    const managerEmail = r.managerEmail.toLowerCase();
    if (managerEmail === email) {
      missing.push({ email, managerEmail, reason: "self" });
      continue;
    }
    const profileId = lookupProfileId(email);
    const managerProfileId = lookupProfileId(managerEmail);
    if (!profileId || !managerProfileId) {
      missing.push({ email, managerEmail, reason: "not_found" });
      continue;
    }
    // Følg kæden af ALLEREDE accepterede links fra lederen; rammer vi os
    // selv, ville dette link lukke en cykel.
    let cursor: string | undefined = managerEmail;
    let cycle = false;
    for (let i = 0; cursor && i < rows.length + 1; i++) {
      if (cursor === email) {
        cycle = true;
        break;
      }
      cursor = accepted.get(cursor);
    }
    if (cycle) {
      missing.push({ email, managerEmail, reason: "cycle" });
      continue;
    }
    accepted.set(email, managerEmail);
    links.push({ email, profileId, managerProfileId });
  }
  return { links, missing };
}

export interface ParsedImport {
  rows: EmployeeImportRow[];
  errors: LineError[];
}

export interface CsvRow {
  /** Linjen i filen, hvor rækken begynder. */
  line: number;
  cells: string[];
}

/** Semikolon, når første linje med tekst har et uden for citater, ellers komma. */
function csvDelimiter(text: string): ";" | "," {
  const header = (/\S.*/.exec(text)?.[0] ?? "").replace(/"[^"]*"/g, "");
  return header.includes(",") && !header.includes(";") ? "," : ";";
}

/** Rækkerne frem til filens slutning eller det første citationstegn uden afslutning. */
function scanCsv(text: string, delimiter: string, firstLine = 1) {
  const rows: CsvRow[] = [];
  let field = "";
  let row: string[] = [];
  let state: "text" | "quoted" | "closed" = "text";
  let line = firstLine;
  let start = firstLine;
  let quote = { line, at: 0 };
  /** Et citationstegn, der er almindelig tekst: 27" skærm */
  let looseQuote = false;

  const done = (open: boolean) => ({
    rows,
    looseQuote,
    openQuote: open ? quote : null,
  });

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const newline = ch === "\n" || ch === "\r";
    const ends = ch === "\n" || (ch === "\r" && text[i + 1] !== "\n");
    if (ends) line++;
    if (state === "quoted") {
      if (ch !== '"') {
        field += ch;
      } else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        state = "closed";
      }
    } else if (ch === '"' && state === "text" && field.trim() === "") {
      // Kun først i feltet: 27" skærm er almindelig tekst
      field = "";
      state = "quoted";
      quote = { line, at: i };
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
      state = "text";
    } else if (newline) {
      if (!ends) continue;
      row.push(field);
      field = "";
      state = "text";
      if (row.some((c) => c.trim() !== ""))
        rows.push({ line: start, cells: row });
      row = [];
      start = line;
    } else {
      if (state === "closed" && ch.trim() !== "") {
        // Tekst efter et citat over flere linjer: tegnet, der lukkede det, hører til
        // en senere række
        if (line > quote.line) return done(true);
        looseQuote = true;
      }
      if (ch === '"') looseQuote = true;
      field += ch;
    }
  }
  if (state === "quoted") return done(true);
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push({ line: start, cells: row });
  return done(false);
}

/**
 * Simpel CSV-parser med auto-detekteret separator (; eller ,) og citater. En tekst i
 * citationstegn kan fylde flere linjer.
 *
 * Mangler et citationstegn sin afslutning, står linjen i `openQuote`, og den er ikke med.
 * Linjerne efter den er kun med (`restRead`), når de læst for sig alle har lige så mange
 * felter som overskriften, og hvert citationstegn i dem åbner eller lukker et felt.
 * Ellers kan de være resten af teksten.
 */
export function readCsv(text: string): {
  rows: CsvRow[];
  openQuote: { line: number; restRead: boolean } | null;
} {
  const delimiter = csvDelimiter(text);
  const { rows, openQuote } = scanCsv(text, delimiter);
  if (!openQuote) return { rows, openQuote: null };

  const { line, at } = openQuote;
  const after = text.slice(at).replace(/^[^\r\n]*(\r\n|\r|\n|$)/, "");
  const rest = scanCsv(after, delimiter, line + 1);
  const width = rows[0]?.cells.length ?? 0;
  const restRead =
    !rest.openQuote &&
    !rest.looseQuote &&
    (width > 1 || rest.rows.length === 0) &&
    rest.rows.every((row) => row.cells.length === width);
  return {
    rows: restRead ? [...rows, ...rest.rows] : rows,
    openQuote: { line, restRead },
  };
}

export interface LineError {
  line: number;
  message: string;
}

const byLine = (a: LineError, b: LineError) => a.line - b.line;

/**
 * Overskriften og de rækker, der passer til den. En linje med for mange eller for få
 * felter er ikke med, for dens værdier kan stå i de forkerte kolonner.
 */
export function readTable(text: string): {
  header: string[];
  rows: CsvRow[];
  errors: LineError[];
} {
  const { rows, openQuote } = readCsv(text);
  const [first, ...lines] = rows;
  const header = first?.cells.map((h) => h.trim()) ?? [];
  const fits = (row: CsvRow) => row.cells.length === header.length;
  const errors = lines
    .filter((row) => !fits(row))
    .map(({ line, cells }) => ({
      line,
      message: syncT("enterprise.import.wrongFieldCount", {
        found: cells.length,
        expected: header.length,
      }),
    }));
  if (openQuote) {
    errors.push({
      line: openQuote.line,
      message: syncT(
        openQuote.restRead
          ? "enterprise.import.openQuote"
          : "enterprise.import.openQuoteRest",
      ),
    });
  }
  return { header, rows: lines.filter(fits), errors: errors.sort(byLine) };
}

const HEADER_ALIASES: Record<string, keyof RawRow> = {
  navn: "name",
  name: "name",
  email: "email",
  mail: "email",
  afdeling: "department",
  department: "department",
  rolle: "role",
  role: "role",
  "timer pr uge": "weeklyHours",
  timer_pr_uge: "weeklyHours",
  "timer/uge": "weeklyHours",
  normtid: "weeklyHours",
  weekly_hours: "weeklyHours",
  leder: "managerEmail",
  leder_email: "managerEmail",
  "leder email": "managerEmail",
  manager: "managerEmail",
  manager_email: "managerEmail",
  startdato: "startDate",
  start_date: "startDate",
  ansat: "startDate",
};

interface RawRow {
  name?: string;
  email?: string;
  department?: string;
  role?: string;
  weeklyHours?: string;
  managerEmail?: string;
  startDate?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeRole(value: string): EmployeeImportRow["role"] | null {
  const v = value.trim().toLowerCase();
  if (v === "" || v === "medarbejder" || v === "member" || v === "ansat") {
    return "member";
  }
  if (v === "leder" || v === "manager" || v === "teamleder") return "manager";
  if (v === "hr" || v === "løn" || v === "lønansvarlig") return "hr";
  if (v === "admin" || v === "administrator") return "admin";
  return null;
}

/** null når feltet er tomt. Sproget afgør, om 05-11-2026 læses med dagen først. */
function normalizeDate(value: string, locale: Locale): string | null {
  if (value.trim() === "") return null;
  return parseImportDay(value, locale) ?? "invalid";
}

/**
 * Parse + validér CSV-tekst til import-rækker. Header-rækken er påkrævet;
 * kolonnenavne matcher danske og engelske aliaser (rækkefølge er ligegyldig).
 */
export function parseEmployeeImport(
  text: string,
  locale: Locale = currentSyncLocale(),
): ParsedImport {
  const table = readTable(text);
  const { errors } = table;
  if (table.header.length === 0) {
    return {
      rows: [],
      errors: errors.length
        ? errors
        : [{ line: 1, message: syncT("enterprise.import.fileEmpty") }],
    };
  }

  const header = table.header.map((h) => h.toLowerCase());
  const columnMap = new Map<number, keyof RawRow>();
  for (let i = 0; i < header.length; i++) {
    const key = HEADER_ALIASES[header[i]];
    if (key) columnMap.set(i, key);
  }
  if (
    !Array.from(columnMap.values()).includes("name") ||
    !Array.from(columnMap.values()).includes("email")
  ) {
    return {
      rows: [],
      errors: [
        {
          line: 1,
          message: syncT("enterprise.import.headerEmployees"),
        },
      ],
    };
  }

  const rows: EmployeeImportRow[] = [];
  const seenEmails = new Set<string>();

  for (const { line, cells } of table.rows) {
    const raw: RawRow = {};
    for (const [idx, key] of columnMap) {
      raw[key] = cells[idx].trim();
    }

    const name = raw.name ?? "";
    const email = (raw.email ?? "").toLowerCase();
    if (!name) {
      errors.push({ line, message: syncT("enterprise.import.nameMissing") });
      continue;
    }
    if (!EMAIL_RE.test(email)) {
      errors.push({
        line,
        message: syncT("enterprise.import.invalidEmail", {
          value: raw.email ?? "",
        }),
      });
      continue;
    }
    if (seenEmails.has(email)) {
      errors.push({
        line,
        message: syncT("enterprise.import.duplicate", { email }),
      });
      continue;
    }
    seenEmails.add(email);

    const role = normalizeRole(raw.role ?? "");
    if (role === null) {
      errors.push({
        line,
        message: syncT("enterprise.import.unknownRole", {
          value: raw.role ?? "",
        }),
      });
      continue;
    }

    let weeklyHours = 37;
    if (raw.weeklyHours) {
      const parsed = parseImportHours(raw.weeklyHours);
      if (parsed === null || parsed < 1 || parsed > 60) {
        errors.push({
          line,
          message: syncT("enterprise.import.invalidWeeklyHours", {
            value: raw.weeklyHours,
          }),
        });
        continue;
      }
      weeklyHours = Math.round(parsed * 10) / 10;
    }

    const startDate = normalizeDate(raw.startDate ?? "", locale);
    if (startDate === "invalid") {
      errors.push({
        line,
        message: syncT("enterprise.import.invalidStartDate", {
          value: raw.startDate ?? "",
        }),
      });
      continue;
    }

    const managerEmail = (raw.managerEmail ?? "").toLowerCase() || null;
    if (managerEmail && !EMAIL_RE.test(managerEmail)) {
      errors.push({
        line,
        message: syncT("enterprise.import.invalidManagerEmail", {
          value: raw.managerEmail ?? "",
        }),
      });
      continue;
    }

    rows.push({
      name,
      email,
      department: raw.department || null,
      role,
      weeklyHours,
      managerEmail,
      startDate,
    });
  }

  return { rows, errors: errors.sort(byLine) };
}

/** Skabelon-CSV til download (dansk Excel-format). */
export const IMPORT_TEMPLATE_CSV = `navn;email;afdeling;rolle;timer_pr_uge;leder_email;startdato
Anne Eksempel;anne@firma.dk;Administration;medarbejder;37;leder@firma.dk;2026-08-01
Lars Leder;leder@firma.dk;Administration;leder;37;;2025-01-15
`;

// ---------------------------------------------------------------------------
// TimeLog-import: historiske tidsregistreringer
// ---------------------------------------------------------------------------

export interface TimeEntryImportRow {
  email: string;
  date: string; // YYYY-MM-DD
  hours: number;
  clientName?: string;
  taskName?: string;
  projectName: string | null;
  /** Aktivitetstype (#459) — valgfri kolonne; oprettes i org'en efter behov */
  activityName: string | null;
  description: string | null;
}

export interface ParsedTimeEntryImport {
  rows: TimeEntryImportRow[];
  errors: LineError[];
}

const ENTRY_HEADER_ALIASES: Record<string, keyof RawEntryRow> = {
  email: "email",
  mail: "email",
  medarbejder: "email",
  medarbejder_email: "email",
  "medarbejder email": "email",
  bruger: "email",
  dato: "date",
  date: "date",
  timer: "hours",
  antal: "hours",
  hours: "hours",
  tid: "hours",
  projekt: "projectName",
  project: "projectName",
  sag: "projectName",
  kunde: "clientName",
  kundenavn: "clientName",
  customer: "clientName",
  client: "clientName",
  "employee email": "email",
  "e-mail": "email",
  employee: "email",
  projektnavn: "projectName",
  "project name": "projectName",
  opgave: "taskName",
  task: "taskName",
  aktivitet: "activityName",
  aktivitetstype: "activityName",
  activity: "activityName",
  beskrivelse: "description",
  kommentar: "description",
  note: "description",
  description: "description",
  comment: "description",
};

interface RawEntryRow {
  email?: string;
  date?: string;
  hours?: string;
  clientName?: string;
  taskName?: string;
  projectName?: string;
  activityName?: string;
  description?: string;
}

/**
 * Parse + validér en TimeLog-eksport (CSV) til tidsregistrerings-rækker.
 * Kræver kolonnerne email, dato og timer; projekt og beskrivelse er valgfri.
 */
export function parseTimeEntryImport(
  text: string,
  locale: Locale = currentSyncLocale(),
): ParsedTimeEntryImport {
  const table = readTable(text);
  const { errors } = table;
  if (table.header.length === 0) {
    return {
      rows: [],
      errors: errors.length
        ? errors
        : [{ line: 1, message: syncT("enterprise.import.fileEmpty") }],
    };
  }

  const header = table.header.map((h) => h.toLowerCase());
  const implicitEmail = new Set(["employee", "medarbejder", "bruger"]);
  const hasEmail = header.some(
    (h) => ENTRY_HEADER_ALIASES[h] === "email" && !implicitEmail.has(h),
  );
  const columnMap = new Map<number, keyof RawEntryRow>();
  for (let i = 0; i < header.length; i++) {
    if (hasEmail && implicitEmail.has(header[i])) continue;
    const key =
      header[i] === "opgave" &&
      !header.some((h) => ENTRY_HEADER_ALIASES[h] === "projectName")
        ? "projectName"
        : ENTRY_HEADER_ALIASES[header[i]];
    if (key && !Array.from(columnMap.values()).includes(key)) {
      columnMap.set(i, key);
    }
  }
  const mapped = Array.from(columnMap.values());
  if (
    !mapped.includes("email") ||
    !mapped.includes("date") ||
    !mapped.includes("hours")
  ) {
    return {
      rows: [],
      errors: [
        {
          line: 1,
          message: syncT("enterprise.import.headerEntries"),
        },
      ],
    };
  }

  const rows: TimeEntryImportRow[] = [];
  for (const { line, cells } of table.rows) {
    const raw: RawEntryRow = {};
    for (const [idx, key] of columnMap) {
      raw[key] = cells[idx].trim();
    }

    const email = (raw.email ?? "").toLowerCase();
    if (!EMAIL_RE.test(email)) {
      errors.push({
        line,
        message: syncT("enterprise.import.invalidEmail", {
          value: raw.email ?? "",
        }),
      });
      continue;
    }

    const date = normalizeDate(raw.date ?? "", locale);
    if (date === null || date === "invalid") {
      errors.push({
        line,
        message: syncT("enterprise.import.invalidDate", {
          value: raw.date ?? "",
        }),
      });
      continue;
    }

    const hours = parseImportHours(raw.hours ?? "");
    if (hours === null || hours > 24) {
      errors.push({
        line,
        message: syncT("enterprise.import.invalidHours", {
          value: raw.hours ?? "",
        }),
      });
      continue;
    }

    rows.push({
      email,
      date,
      hours: Math.round(hours * 100) / 100,
      ...(raw.clientName && { clientName: raw.clientName }),
      ...(raw.taskName && { taskName: raw.taskName }),
      projectName: raw.projectName || null,
      activityName: raw.activityName || null,
      description: raw.description || null,
    });
  }

  return { rows, errors: errors.sort(byLine) };
}

export type TimeLogProjectPath = [client: string | null, project: string];

export function timeLogLabel(parts: (string | null | undefined)[]) {
  return parts
    .filter((part): part is string => !!part)
    .map((part) => (part.includes(" / ") ? JSON.stringify(part) : part))
    .join(" / ");
}

export function uniqueTimeLogProjects(paths: TimeLogProjectPath[]) {
  return Array.from(
    new Map(
      paths.map((path) => [
        JSON.stringify(path.map((name) => name?.trim().toLowerCase())),
        path,
      ]),
    ).values(),
  );
}

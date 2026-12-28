/**
 * CSV Import utilities for time entries
 * Supports Effihub format auto-detection and manual column mapping
 */
import type { Locale } from "@/i18n/config";
import { currentSyncLocale, syncT } from "@/i18n/sync-text";
import { type LineError, readTable } from "@/lib/enterprise/import";
import { matchColumns } from "@/lib/imports/columns";
import { parseImportDay, parseImportHours } from "@/lib/imports/values";
import { restoreFromSpreadsheet } from "@/lib/utils/spreadsheet";

export interface CSVRow {
  [key: string]: string;
}

export interface ParsedTimeEntry {
  date: string;
  hours: number;
  description: string;
  projectName?: string;
  clientName?: string;
  isValid: boolean;
  errors: string[];
}

export interface CSVParseResult {
  headers: string[];
  rows: CSVRow[];
  detectedFormat: "effihub" | "unknown";
  suggestedMapping: ColumnMapping | null;
}

export interface ColumnMapping {
  date: string;
  hours: string;
  description: string;
  projectName?: string;
  clientName?: string;
}

/** Two columns with one name are both kept: the second "Dato" becomes "Dato (2)". */
function uniqueHeaders(names: string[]): string[] {
  const used = new Set(names);
  const seen = new Set<string>();
  return names.map((name) => {
    let header = name;
    if (name && seen.has(name)) {
      for (let n = 2; used.has(header); n++) header = `${name} (${n})`;
      used.add(header);
    }
    seen.add(header);
    return header;
  });
}

/** The error with its line in the file in front. */
export const lineText = ({ line, message }: LineError): string =>
  syncT("enterprise.import.atLine", { line, message });

/**
 * Parse CSV content into rows. `lines` has the line in the file of each row. Lines that
 * cannot be read for sure are left out and reported in `errors`.
 */
export function parseCSV(content: string): {
  headers: string[];
  rows: CSVRow[];
  lines: number[];
  errors: LineError[];
} {
  const { header, rows, errors } = readTable(content);
  const headers = uniqueHeaders(header);
  return {
    headers,
    rows: rows.map(({ cells }) =>
      Object.fromEntries(
        headers.map((name, i) => [
          name,
          restoreFromSpreadsheet(cells[i]).trim(),
        ]),
      ),
    ),
    lines: rows.map(({ line }) => line),
    errors,
  };
}

/**
 * Detect if CSV is Effihub format, or our own export, and suggest column mapping
 */
export function detectFormat(headers: string[]): {
  format: "effihub" | "unknown";
  mapping: ColumnMapping | null;
} {
  const { date, hours, description, projectName, clientName } = matchColumns(
    headers,
    "timeEntries",
  );
  return date && hours && description
    ? {
        format: "effihub",
        mapping: { date, hours, description, projectName, clientName },
      }
    : { format: "unknown", mapping: null };
}

/** What the server takes in one row. */
const MAX_LENGTH = { description: 500, projectName: 255, clientName: 255 };

/**
 * Convert CSV rows to time entry data using column mapping. The language decides
 * whether 05-11-2026 is read with the day first.
 */
export function mapRowsToTimeEntries(
  rows: CSVRow[],
  mapping: ColumnMapping,
  locale: Locale = currentSyncLocale(),
): ParsedTimeEntry[] {
  return rows.map((row) => {
    const errors: string[] = [];

    // Parse date
    const dateStr = row[mapping.date] ?? "";
    const parsedDate = parseImportDay(dateStr, locale);
    if (!parsedDate) {
      errors.push(
        syncT("enterprise.import.invalidDate", { value: dateStr }, locale),
      );
    }

    // Parse hours
    const hoursStr = row[mapping.hours] ?? "";
    const parsedHours = parseImportHours(hoursStr);
    if (parsedHours === null) {
      errors.push(
        syncT("enterprise.import.hoursUnclear", { value: hoursStr }, locale),
      );
    }

    // Get description
    const description = row[mapping.description]?.trim() || "";
    if (!description) {
      errors.push(
        syncT("enterprise.import.descriptionMissing", undefined, locale),
      );
    }

    // Get optional project and client names
    const projectName = mapping.projectName
      ? row[mapping.projectName]?.trim()
      : undefined;
    const clientName = mapping.clientName
      ? row[mapping.clientName]?.trim()
      : undefined;

    const texts = { description, projectName, clientName };
    for (const field of ["description", "projectName", "clientName"] as const) {
      const length = texts[field]?.length ?? 0;
      if (length > MAX_LENGTH[field]) {
        errors.push(
          syncT(
            "enterprise.import.textTooLong",
            { column: mapping[field] ?? "", length, max: MAX_LENGTH[field] },
            locale,
          ),
        );
      }
    }

    return {
      date: parsedDate || "",
      hours: parsedHours || 0,
      description,
      projectName,
      clientName,
      isValid: errors.length === 0,
      errors,
    };
  });
}

/**
 * Full CSV import pipeline
 */
export function processCSVImport(
  content: string,
  customMapping?: ColumnMapping,
): {
  result: CSVParseResult;
  entries: ParsedTimeEntry[];
  validCount: number;
  invalidCount: number;
} {
  const { headers, rows } = parseCSV(content);
  const { format, mapping: autoMapping } = detectFormat(headers);

  const mapping = customMapping || autoMapping;

  const result: CSVParseResult = {
    headers,
    rows,
    detectedFormat: format,
    suggestedMapping: autoMapping,
  };

  if (!mapping) {
    return {
      result,
      entries: [],
      validCount: 0,
      invalidCount: rows.length,
    };
  }

  const entries = mapRowsToTimeEntries(rows, mapping);
  const validCount = entries.filter((e) => e.isValid).length;
  const invalidCount = entries.filter((e) => !e.isValid).length;

  return {
    result,
    entries,
    validCount,
    invalidCount,
  };
}

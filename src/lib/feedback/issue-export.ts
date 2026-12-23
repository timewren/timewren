/**
 * Tekniske felter om en fejlrapport eller idé, til at oprette en opgave ud fra.
 *
 * Svaret bygges felt for felt (tilladelsesliste): besked, navn, mail,
 * organisation, skærmbillede, elementtekster, brødkrummer, konsolbeskeder og
 * query-strenge kommer aldrig med. Alt, klienten selv har sendt, holdes op mod
 * en fast form, før det går videre.
 */

import { resolveBrandByHost } from "@/lib/brands/registry";
import { shortReportId } from "./report-id";

export interface FeedbackExportRow {
  id: string;
  type: string;
  createdAt: Date;
  context: unknown;
}

export interface FeedbackIssue {
  report: string;
  type: "bug" | "feature";
  date: string;
  brand: "timetrack" | "timewren" | null;
  appVersion: string | null;
  page: string | null;
  browser: string;
  errors: { file: string; line: number; col: number }[];
}

const VERSION =
  /^(\d{1,4}(\.\d{1,4}){1,3}(-(beta|rc)\.?\d{0,3})?|[0-9a-f]{7,40})$/;
// Et almindeligt rutenavn; alt andet i en sti (uuid, token, navn) bliver ":id"
const ROUTE_SEGMENT = /^[a-z]{1,30}(-[a-z]{1,30}){0,4}$/;
// Sider, hvor resten af stien er en kundes personlige link
const LINK_PAGES = new Set(["portal", "r"]);
const MAX_ERRORS = 5;

function scrubPath(pathname: string): string {
  const segments = pathname.split("/").filter(Boolean);
  if (LINK_PAGES.has(segments[0])) {
    return segments.length > 1 ? `/${segments[0]}/:link` : `/${segments[0]}`;
  }
  return `/${segments.map((s) => (ROUTE_SEGMENT.test(s) ? s : ":id")).join("/")}`;
}

function parseUrl(value: unknown): URL | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function browserFamily(userAgent: unknown): string {
  const ua = typeof userAgent === "string" ? userAgent : "";
  if (ua.startsWith("TimeTrack-app")) return "app";
  if (/Edg\//.test(ua)) return "Edge";
  if (/Firefox\/|FxiOS\//.test(ua)) return "Firefox";
  if (/OPR\//.test(ua)) return "Opera";
  if (/Chrome\/|CriOS\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "other";
}

/** Kun egne byggede filer beholder stien; alt andet renses som en side-sti. */
function errorFile(file: unknown): string | null {
  if (typeof file !== "string") return null;
  const path = parseUrl(file)?.pathname ?? file.split(/[?#]/)[0];
  if (/^\/_next\/static\/[A-Za-z0-9_\-./[\]~%]+\.js$/.test(path)) return path;
  return path.startsWith("/") ? scrubPath(path) : null;
}

function stackFrames(console: unknown): FeedbackIssue["errors"] {
  if (!Array.isArray(console)) return [];
  const frames: FeedbackIssue["errors"] = [];
  for (const entry of console) {
    const top = (entry as { stack?: unknown } | null)?.stack;
    if (!Array.isArray(top)) continue;
    const frame = top[0] as { file?: unknown; line?: unknown; col?: unknown };
    const file = errorFile(frame?.file);
    if (file && Number.isInteger(frame.line) && Number.isInteger(frame.col)) {
      frames.push({
        file,
        line: frame.line as number,
        col: frame.col as number,
      });
    }
  }
  return frames.slice(-MAX_ERRORS);
}

export function toFeedbackIssue(row: FeedbackExportRow): FeedbackIssue | null {
  if (row.type !== "bug" && row.type !== "feature") return null;
  const context = (row.context ?? {}) as Record<string, unknown>;
  const url = parseUrl(context.url);
  const version = context.appVersion;
  return {
    report: shortReportId(row.id),
    type: row.type,
    date: row.createdAt.toISOString().slice(0, 10),
    brand: url ? resolveBrandByHost(url.host).key : null,
    appVersion:
      typeof version === "string" && VERSION.test(version) ? version : null,
    page: url ? scrubPath(url.pathname) : null,
    browser: browserFamily(context.userAgent),
    errors: stackFrames(context.console),
  };
}

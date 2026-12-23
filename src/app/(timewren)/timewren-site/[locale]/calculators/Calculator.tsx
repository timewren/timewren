"use client";
import { type ReactNode, useEffect, useState } from "react";
import type copy from "@/i18n/timewren-site/calculators/en.json";
import type { Tool } from "@/lib/marketing/calculator-source";
import {
  calculate,
  daily,
  days,
  defaults,
  duration,
  isWeek,
  readValues,
  shareParams,
  type Values,
} from "@/lib/marketing/timewren-tools";
import { timesheet } from "./timesheet";

type UI = typeof copy.ui;
export function Calculator({
  tool,
  locale,
  ui,
  results,
  children,
}: {
  tool: Tool;
  locale: string;
  ui: UI;
  results: string[];
  children: ReactNode;
}) {
  const [values, setValues] = useState<Values>(defaults[tool]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    function restore() {
      const shared = readValues(tool, location.hash.slice(1));
      if (!shared) return;
      setValues(shared);
      setMessage("");
    }
    restore();
    window.addEventListener("hashchange", restore);
    return () => window.removeEventListener("hashchange", restore);
  }, [tool]);
  const result = calculate(tool, values);
  const weekly = isWeek(tool);
  const formatter = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  function change(key: string, s: string) {
    setValues({ ...values, [key]: s });
    setMessage("");
  }
  async function share() {
    const url = new URL(location.pathname, location.origin);
    url.hash = shareParams(tool, values);
    try {
      await navigator.clipboard.writeText(url.href);
      setMessage(ui.copied);
    } catch {
      setMessage(url.href);
    }
  }
  async function download(format: "CSV" | "XLSX") {
    setBusy(true);
    setMessage("");
    try {
      const blob = await timesheet(values, ui, results[0], format, locale);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "timewren." + format.toLowerCase();
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch {
      setMessage(ui.failed);
    } finally {
      setBusy(false);
    }
  }
  const labels = {
    ...ui.labels,
    ...(tool === "billable-hours" ? { rate: ui.billingRate } : {}),
  };
  function field(name: keyof UI["labels"], i?: number) {
    const key = name + (i ?? "");
    const label = labels[name];
    const props = {
      id: "calc-" + key,
      value: values[key] ?? "",
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
        change(key, e.target.value),
    };
    return (
      <label key={key} htmlFor={props.id}>
        <span>{label}</span>
        {name === "period" ? (
          <select {...props}>
            {ui.periods.map((text, index) => (
              <option key={text} value={index}>
                {text}
              </option>
            ))}
          </select>
        ) : name === "start" || name === "end" ? (
          <input type="time" {...props} />
        ) : (
          <input
            type="number"
            inputMode={name === "break" ? "numeric" : "decimal"}
            min={name === "share" ? 1 : 0}
            step={name === "break" ? 1 : "any"}
            placeholder={i === undefined ? undefined : "0"}
            {...props}
          />
        )}
      </label>
    );
  }
  return (
    <div className="calc-grid">
      <div className="calc-inputs">
        {weekly && (
          <>
            <div aria-hidden="true" className="calc-head">
              <span />
              {[labels.start, labels.end, labels.break, labels.net].map((s) => (
                <span key={s}>{s}</span>
              ))}
            </div>
            {days.map((i) => {
              const minutes = daily(values, i);
              return (
                <fieldset key={i} className="calc-day">
                  <legend>{ui.days[i]}</legend>
                  {field("start", i)}
                  {field("end", i)}
                  {field("break", i)}
                  <strong>{minutes === null ? "–" : duration(minutes)}</strong>
                </fieldset>
              );
            })}
          </>
        )}
        {(Object.keys(defaults[tool]) as (keyof UI["labels"])[]).map((name) =>
          field(name),
        )}
      </div>
      <div>
        <div className="calc-output">
          <div aria-live="polite" aria-atomic="true">
            {result ? (
              <dl>
                {result.map((n, i) => (
                  <div key={results[i]}>
                    <dt>{results[i]}</dt>
                    <dd>{typeof n === "number" ? formatter.format(n) : n}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>
                {tool === "work-hours" || tool === "timesheet-template"
                  ? ui.invalid
                  : ui.range[tool]}
              </p>
            )}
          </div>
          <div className="calc-actions">
            {tool === "timesheet-template" &&
              (["CSV", "XLSX"] as const).map((f) => (
                <button
                  type="button"
                  className="btn"
                  key={f}
                  disabled={!result || busy}
                  onClick={() => void download(f)}
                >
                  {f} ↓
                </button>
              ))}
            <button
              type="button"
              className="btn btn-quiet"
              disabled={!result}
              onClick={() => void share()}
            >
              {ui.share}
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                setValues(defaults[tool]);
                setMessage("");
              }}
            >
              {ui.reset}
            </button>
          </div>
          <p role="status">{message}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

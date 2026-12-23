"use client";

import { useTranslations } from "next-intl";

const SWATCHES = [
  ["blue", "#3b82f6"],
  ["green", "#10b981"],
  ["amber", "#f59e0b"],
  ["red", "#ef4444"],
  ["purple", "#8b5cf6"],
  ["pink", "#ec4899"],
  ["cyan", "#06b6d4"],
  ["lime", "#84cc16"],
] as const;

/** Forslag til kundens farve. Farvens navn og valget læses op. */
export function ColorSwatches({
  value,
  onChange,
}: {
  value: string | null | undefined;
  onChange: (color: string) => void;
}) {
  const t = useTranslations("clients.form.swatches");
  return (
    <div className="flex flex-wrap gap-1.5">
      {SWATCHES.map(([name, color]) => (
        <button
          key={color}
          type="button"
          aria-label={t(name)}
          aria-pressed={value === color}
          onClick={() => onChange(color)}
          className={`h-7 w-7 rounded-full border-2 transition-shadow hover:ring-2 hover:ring-gray-300 dark:hover:ring-gray-600 ${value === color ? "border-gray-900 dark:border-white scale-110" : "border-transparent"}`}
          style={{ backgroundColor: color }}
        />
      ))}
    </div>
  );
}

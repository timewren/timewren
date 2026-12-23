"use client";

export interface FilterPill<T extends string> {
  value: T;
  label: string;
  count?: number;
  /** Rødt antal: noget her kræver handling. */
  alert?: boolean;
}

interface FilterPillsProps<T extends string> {
  /** Hvad der filtreres på, til skærmlæsere. */
  label: string;
  options: readonly FilterPill<T>[];
  value: T | null;
  onChange: (value: T) => void;
}

/** Ét valg blandt få filtre. Samme udseende og opførsel på alle lister. */
export function FilterPills<T extends string>({
  label,
  options,
  value,
  onChange,
}: FilterPillsProps<T>) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: fieldset kan ikke være flex-række i alle browsere
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors sm:min-h-8 ${
              active
                ? "bg-gray-900 text-white dark:bg-white dark:text-gray-900"
                : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
            }`}
          >
            {option.label}
            {option.count !== undefined && (
              <span
                className={`text-xs tabular-nums ${
                  active
                    ? "text-gray-300 dark:text-gray-600"
                    : option.alert
                      ? "font-semibold text-red-700 dark:text-red-400"
                      : "text-gray-600 dark:text-gray-400"
                }`}
              >
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

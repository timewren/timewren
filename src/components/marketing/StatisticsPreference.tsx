"use client";

import { useEffect, useState } from "react";
import {
  STATISTICS_UPDATED,
  setStatisticsEnabled,
  statisticsEnabled,
} from "@/lib/statistics-preference";

const labels = {
  da: "Tillad anonym statistik",
  de: "Anonyme Statistik erlauben",
  en: "Allow anonymous statistics",
  es: "Permitir estadísticas anónimas",
};

export function StatisticsPreference() {
  const [checked, setChecked] = useState(false);
  const [label, setLabel] = useState(labels.en);
  useEffect(() => {
    const locale = document.documentElement.lang.split("-")[0];
    setLabel(labels[locale as keyof typeof labels] ?? labels.en);
    const sync = () => setChecked(statisticsEnabled());
    sync();
    window.addEventListener(STATISTICS_UPDATED, sync);
    window.addEventListener("storage", sync);
    window.addEventListener("focus", sync);
    return () => {
      window.removeEventListener(STATISTICS_UPDATED, sync);
      window.removeEventListener("storage", sync);
      window.removeEventListener("focus", sync);
    };
  }, []);
  return (
    <div className="flex justify-center px-4 py-3 text-sm">
      <label className="inline-flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => setStatisticsEnabled(event.target.checked)}
        />
        {label}
      </label>
    </div>
  );
}

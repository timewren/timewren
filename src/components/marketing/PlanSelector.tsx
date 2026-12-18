"use client";
import type { PlanTier } from "@/lib/config";
import { trackVisit } from "@/lib/umami-events";

export function PlanSelector({
  names,
  label,
}: {
  names: Record<PlanTier, string>;
  label: string;
}) {
  return (
    <fieldset className="pricing-selector">
      <legend className="pricing-hidden">{label}</legend>
      {Object.entries(names).map(([tier, name]) => (
        <label key={tier}>
          <input
            type="radio"
            name="comparison"
            value={tier}
            defaultChecked={tier === "solo"}
            onChange={() => trackVisit("pricing_compare_open", { plan: tier })}
          />
          <span>{name}</span>
        </label>
      ))}
    </fieldset>
  );
}

import "./PlanComparison.css";
import type { PlanTier } from "@/lib/config";
import {
  type Feature,
  featureValue,
  groups,
  planTiers,
} from "@/lib/marketing/plan-features";
import { PlanSelector } from "./PlanSelector";

type Labels = Record<
  | Feature
  | keyof typeof groups
  | "title"
  | "intro"
  | "choose"
  | "feature"
  | "yes"
  | "no"
  | "unlimited",
  string
>;

export function PlanComparison({
  labels,
  names,
  limit,
  brand,
}: {
  labels: Labels;
  names: Record<PlanTier, string>;
  limit: (n: number) => string;
  brand: "timetrack" | "timewren";
}) {
  const cell = (tier: PlanTier, key: Feature) => {
    const value = featureValue(tier, key);
    if (value === null) return labels.unlimited;
    if (typeof value === "number") return limit(value);
    return (
      <>
        <span
          aria-hidden="true"
          className={value ? "pricing-check" : undefined}
        >
          {value ? "✓" : "—"}
        </span>
        <span className="pricing-hidden">{value ? labels.yes : labels.no}</span>
      </>
    );
  };
  return (
    <section
      id="compare"
      aria-labelledby="compare-title"
      className="pricing-comparison"
      data-brand={brand}
    >
      <h2 id="compare-title">{labels.title}</h2>
      <p>{labels.intro}</p>
      <PlanSelector names={names} label={labels.choose} />
      <table aria-labelledby="compare-title">
        <thead>
          <tr>
            <th scope="col">{labels.feature}</th>
            {planTiers.map((tier) => (
              <th key={tier} scope="col" data-tier={tier}>
                {names[tier]}
              </th>
            ))}
          </tr>
        </thead>
        {Object.entries(groups).map(([group, features]) => (
          <tbody key={group}>
            <tr>
              <th scope="rowgroup" colSpan={planTiers.length + 1}>
                {labels[group as keyof typeof groups]}
              </th>
            </tr>
            {features.map((key) => (
              <tr key={key}>
                <th scope="row">{labels[key]}</th>
                {planTiers.map((tier) => (
                  <td key={tier} data-tier={tier}>
                    {cell(tier, key)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </section>
  );
}

/**
 * Blød opdateringsbesked til klienterne (docs/sync.md, afsnit
 * "Klientversioner").
 *
 * Minimummet (`MIN_CLIENT_VERSIONS`) afviser skrivninger fra for gamle
 * klienter med CLIENT_TOO_OLD. Det mærker brugeren først, når en start eller
 * et stop fejler. Timerens tilstandssvar fortæller derfor klienten på
 * forhånd, hvor den står, så appen kan vise "Opdatér appen" i ro og mag:
 *
 * - `update_required`: under minimum. Skrivninger afvises (eller ville blive
 *   det, hvis håndhævelsen står på `observe`).
 * - `update_recommended`: under den anbefalede version
 *   (`RECOMMENDED_CLIENT_VERSIONS`, samme format som minimummet). Alt virker,
 *   men en nyere version retter kendte synkfejl.
 * - `ok` / `unknown`: intet at vise. Ukendt = ingen versionsheader.
 *
 * Feltet er nyt og valgfrit; ældre klienter ignorerer det.
 */
import {
  type ClientKind,
  clientTooOldMessage,
  evaluateClientVersion,
  type MinClientVersions,
  minClientVersionsFromEnv,
  parseMinClientVersions,
  resolveRequestClient,
} from "./index";

export const RECOMMENDED_CLIENT_VERSIONS_ENV = "RECOMMENDED_CLIENT_VERSIONS";

export type ClientUpdateStatus =
  | { status: "ok" | "unknown" }
  | {
      status: "update_required";
      kind: ClientKind;
      minimum: string;
      message: string;
    }
  | { status: "update_recommended"; kind: ClientKind; recommended: string };

export function clientUpdateStatus(
  headers: Pick<Headers, "get"> | null | undefined,
  path: string,
  opts: {
    minimums?: MinClientVersions;
    recommended?: MinClientVersions;
  } = {},
): ClientUpdateStatus {
  const client = resolveRequestClient(headers, path);
  const required = evaluateClientVersion(
    client,
    opts.minimums ?? minClientVersionsFromEnv(),
  );
  if (required.status === "too_old") {
    return {
      status: "update_required",
      kind: required.kind,
      minimum: required.minimum,
      message: clientTooOldMessage(required.kind),
    };
  }
  if (required.status === "unknown") return { status: "unknown" };
  const recommended = evaluateClientVersion(
    client,
    opts.recommended ??
      parseMinClientVersions(process.env[RECOMMENDED_CLIENT_VERSIONS_ENV]),
  );
  if (recommended.status === "too_old") {
    return {
      status: "update_recommended",
      kind: recommended.kind,
      recommended: recommended.minimum,
    };
  }
  return { status: "ok" };
}

/**
 * Fælles kald fra shapes-proxyerne til Electric (docs/sync.md, afsnit
 * "Live-strøm og shapes").
 *
 * Et live-shape er et long-poll: Electric holder svaret åbent, til der sker
 * noget (typisk ~20 s). To ting gav "Degraded HTTP Operation" på
 * `GET /api/shapes/ext/timer`:
 *
 * - Når extensionen lukker sit long-poll (MV3-workeren går i dvale, popup'en
 *   lukkes, `stopElectricTimer`), kastede `fetch` en AbortError. Ruten
 *   loggede den som en fejl og svarede 502, selv om ingen ventede på svaret.
 *   Nu er det 499 uden fejllog: klienten gik, det er ikke en fejl.
 * - Uden egen tidsgrænse kunne et hængende Electric holde forbindelsen åben
 *   på ubestemt tid. Nu svarer ruten 504 med `Retry-After` efter 60 s, og
 *   extensionen falder tilbage til sin 30-sekunders polling.
 */

/** Electric holder et live-poll i ~20 s; 60 s er klart over. */
export const UPSTREAM_TIMEOUT_MS = 60_000;

/** Nginx' kode for "klienten lukkede forbindelsen". */
export const CLIENT_CLOSED_STATUS = 499;

/**
 * `upstream` er Electrics svar, som ruten videresender med sine headere.
 * `failed` er proxyens eget svar (499/502/504), som returneres som det er.
 */
export type ShapeUpstreamResult =
  | { upstream: Response; failed?: undefined }
  | { upstream?: undefined; failed: Response };

export async function fetchShapeUpstream(
  url: string,
  clientSignal: AbortSignal,
  label: string,
  timeoutMs: number = UPSTREAM_TIMEOUT_MS,
): Promise<ShapeUpstreamResult> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const upstream = await fetch(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.any([clientSignal, timeout]),
    });
    return { upstream };
  } catch (err) {
    if (clientSignal.aborted) {
      return { failed: new Response(null, { status: CLIENT_CLOSED_STATUS }) };
    }
    if (timeout.aborted) {
      return {
        failed: new Response("electric timeout", {
          status: 504,
          headers: { "retry-after": "5" },
        }),
      };
    }
    console.error(`[${label}] upstream fetch failed:`, err);
    return {
      failed: new Response("electric unreachable", { status: 502 }),
    };
  }
}

/**
 * Tidsgrænser for databasekaldene bag health-endpointsene (#1314). Er poolen
 * udtømt, venter en forespørgsel uden grænse på en ledig forbindelse.
 */

/** Under Docker-healthcheckets 5 s, så 503-svaret når frem med en årsag. */
export const PROBE_TIMEOUT_MS = 3_000;

/** En probe der har hængt så længe, opgives, og der startes en ny. */
const ABANDON_AFTER_MS = 30_000;

/**
 * Pakker et databasekald ind, så svaret har en tidsgrænse, og så samtidige og
 * gentagne kald deler det igangværende: et kald der er opgivet, ligger stadig
 * i poolens kø, og hvert health-kald må ikke lægge et nyt oveni.
 * `cacheMs` genbruger desuden et vellykket svar.
 */
export function createProbe<T>(run: () => Promise<T>, cacheMs = 0) {
  let pending: { promise: Promise<T>; startedAt: number } | null = null;
  let cached: { value: T; at: number } | null = null;

  return async (): Promise<T> => {
    const now = Date.now();
    if (cached && now - cached.at < cacheMs) return cached.value;
    if (!pending || now - pending.startedAt >= ABANDON_AFTER_MS) {
      const probe = { promise: run(), startedAt: now };
      pending = probe;
      const release = () => {
        if (pending === probe) pending = null;
      };
      probe.promise.then((value) => {
        cached = { value, at: Date.now() };
        release();
      }, release);
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending.promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`No answer in ${PROBE_TIMEOUT_MS} ms`)),
            PROBE_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
}

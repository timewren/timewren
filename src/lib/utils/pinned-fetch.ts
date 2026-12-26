/**
 * fetch med SSRF-værn ved selve forbindelsen.
 *
 * `validateUrlForSSRF` slår navnet op, før kaldet sendes, men global fetch
 * laver sit eget opslag bagefter. Et navn, der skifter svar imellem (DNS
 * rebinding), slipper derfor igennem. Her går forbindelsen gennem
 * node:http(s) med en `lookup`, der afviser interne adresser: den adresse, der
 * kontrolleres, er den adresse, der forbindes til. Omdirigeringer følges
 * aldrig: de fejler, eller med `redirect: "manual"` returneres 3xx-svaret.
 */

import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { isIP } from "node:net";
import { pipeline, Readable, Transform } from "node:stream";
import { isBlockedAddress } from "./ssrf-protection";

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

/**
 * dns.lookup, der fejler, hvis navnet resolver til en intern adresse. Bruges
 * også af IMAP-klienten (`label` styrer fejlteksten).
 */
export function createSafeLookup(
  isBlocked: (address: string, family?: number) => boolean = isBlockedAddress,
  baseLookup: typeof dns.lookup = dns.lookup,
  label = "AI endpoint",
): LookupFunction {
  return ((
    hostname: string,
    options: dns.LookupOptions,
    callback: LookupCallback,
  ) => {
    baseLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, []);
      const list = addresses as dns.LookupAddress[];
      const blocked = list.find((a) => isBlocked(a.address, a.family));
      if (blocked || list.length === 0) {
        const error: NodeJS.ErrnoException = new Error(
          `${label} blocked: ${hostname} resolves to an internal address`,
        );
        error.code = "ESSRFBLOCKED";
        return callback(error, []);
      }
      if (options.all) return callback(null, list);
      callback(null, list[0].address, list[0].family);
    });
  }) as LookupFunction;
}

/**
 * Fejlkoder på forbindelsesfejlene. Teksten er til loggen; brugeren får den
 * oversat ud fra koden (endpoint-message.ts).
 */
export type EndpointErrorCode =
  | "ESSRFBLOCKED"
  | "EENDPOINTREDIRECT"
  | "EENDPOINTRESPONSE"
  | "EENDPOINTTOOLARGE";

function coded<E extends Error>(error: E, code: EndpointErrorCode): E {
  return Object.assign(error, { code });
}

function tooLarge(label: string): RangeError {
  return coded(
    new RangeError(`${label}: response too large`),
    "EENDPOINTTOOLARGE",
  );
}

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

/**
 * Loft over svaret fra et brugerdefineret endpoint: et AI-svar er nogle få
 * KB, og en fjendtlig server må ikke kunne fylde serverens hukommelse.
 */
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/**
 * fetch-kompatibel funktion, der kun forbinder til offentlige adresser.
 * `label` styrer fejlteksten: andre end AI bruger den også.
 */
export function createPinnedFetch(
  lookup: LookupFunction = createSafeLookup(),
  maxResponseBytes: number = MAX_RESPONSE_BYTES,
  label = "AI endpoint",
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw coded(new Error(`${label} blocked: invalid URL`), "ESSRFBLOCKED");
    }
    // IP-literaler slås ikke op; tjek dem direkte
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(literal) && isBlockedAddress(literal)) {
      throw coded(
        new Error(`${label} blocked: URL points to an internal address`),
        "ESSRFBLOCKED",
      );
    }

    const body =
      request.body === null
        ? undefined
        : Buffer.from(await request.arrayBuffer());
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    if (body) headers["content-length"] = String(body.length);
    // node:http pakker ikke gzip ud; bed om ukomprimeret svar
    headers["accept-encoding"] = "identity";

    const transport = url.protocol === "https:" ? https : http;

    return new Promise<Response>((resolve, reject) => {
      const req = transport.request(
        url,
        {
          method: request.method,
          headers,
          lookup,
          signal: init?.signal ?? request.signal,
          // Ingen genbrug af forbindelser på tværs af værter/opslag
          agent: false,
        },
        (res) => {
          // Callbacken kører uden for Promise-executoren: en undtagelse her
          // (fx status 600+ eller en ugyldig header, som Response/Headers
          // afviser) ville ellers være ufanget i serverprocessen
          try {
            resolve(toResponse(res, request, maxResponseBytes, label));
          } catch (error) {
            res.destroy();
            reject(
              // Egne fejl (fx for stort svar) beholder deres kode
              error instanceof TypeError || (error as { code?: string }).code
                ? error
                : coded(
                    new TypeError(`${label}: invalid HTTP response`, {
                      cause: error,
                    }),
                    "EENDPOINTRESPONSE",
                  ),
            );
          }
        },
      );
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });
  };
}

function toResponse(
  res: http.IncomingMessage,
  { method, redirect }: Pick<Request, "method" | "redirect">,
  maxBytes: number,
  label: string,
): Response {
  const status = res.statusCode ?? 0;
  if (status >= 300 && status < 400 && redirect !== "manual") {
    res.resume();
    throw coded(
      new TypeError(`${label} blocked: redirect refused`),
      "EENDPOINTREDIRECT",
    );
  }
  if (status < 200 || status > 599) {
    throw coded(
      new RangeError(`${label}: invalid HTTP status ${status}`),
      "EENDPOINTRESPONSE",
    );
  }
  const declared = Number(res.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw tooLarge(label);
  }
  const responseHeaders = new Headers();
  for (const [key, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) responseHeaders.append(key, v);
    } else {
      responseHeaders.set(key, value);
    }
  }
  const hasBody = method !== "HEAD" && !NULL_BODY_STATUS.has(status);
  const response = new Response(
    hasBody
      ? (Readable.toWeb(
          limitBytes(res, maxBytes, label),
        ) as unknown as ReadableStream<Uint8Array>)
      : null,
    {
      status,
      statusText: res.statusMessage,
      headers: responseHeaders,
    },
  );
  if (!hasBody) res.resume();
  return response;
}

/**
 * Svaret, men aldrig mere end `maxBytes` (også uden content-length, fx ved
 * chunked): når loftet nås, fejler læsningen, og forbindelsen lukkes.
 */
function limitBytes(
  res: http.IncomingMessage,
  maxBytes: number,
  label: string,
): Readable {
  let seen = 0;
  const limited = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      seen += chunk.length;
      if (seen > maxBytes) {
        callback(tooLarge(label));
      } else {
        callback(null, chunk);
      }
    },
  });
  // pipeline lukker begge ender ved fejl; fejlen når læseren via `limited`
  pipeline(res, limited, () => {});
  return limited;
}

export const pinnedFetch: typeof fetch = createPinnedFetch();

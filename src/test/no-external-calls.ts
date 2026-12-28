/**
 * Ingen test må kalde ud af maskinen. Mangler en efterligning, ville testen
 * ellers bruge den rigtige tjeneste, og koden sluger ofte fejlen, så ingen ser
 * det. Forbindelsen afvises derfor her, og testen fejler.
 *
 * Spærringen sidder på socketen og `dns.lookup`, så den gælder `fetch`,
 * `node:http`, SMTP og IMAP. Kun navn på værten gemmes, aldrig sti eller
 * indhold.
 */
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

interface Guard {
  blocked: string[];
  allowed: Set<string>;
}
// Modulet kan indlæses flere gange i samme proces, men socketen er fælles.
const store = globalThis as { ttExternalCalls?: Guard };

/** Værten, der forbindes til, eller null for en lokal fil-socket. */
function hostOf(args: unknown[]): string | null {
  // `net.connect` sender de samme argumenter videre som én liste.
  const [first, second] = (Array.isArray(args[0]) ? args[0] : args) as [
    unknown,
    unknown,
  ];
  if (typeof first === "object" && first !== null) {
    const { path, host } = first as { path?: string; host?: string };
    return path && !host ? null : host || "localhost";
  }
  if (typeof first === "string" && Number.isNaN(Number(first))) return null;
  return typeof second === "string" ? second : "localhost";
}

const isLocal = (host: string) =>
  ["localhost", "::1", "[::1]", "0.0.0.0", "::"].includes(host) ||
  (net.isIP(host) > 0 && /^(::ffff:)?127\./.test(host));

type Options = net.TcpSocketConnectOpts;
type Answer = Parameters<net.LookupFunction>[2];

/** Afviser kaldet og husker værten. */
function block(guard: Guard, host: string) {
  guard.blocked.push(host);
  return new Error(`External call to ${host} is blocked in tests`);
}

/**
 * En test må selv pege et navn på en server på maskinen med `lookup`. Så er det
 * adressen, navnet giver, der afgør det.
 */
function guardedLookup(guard: Guard, lookup: net.LookupFunction) {
  const checked: net.LookupFunction = (host, options, done) =>
    lookup(host, options, ((err, address, family) => {
      const all = Array.isArray(address)
        ? address.map((a: dns.LookupAddress) => a.address)
        : [address];
      if (!err && !all.every((a) => isLocal(a) || guard.allowed.has(a))) {
        return done(block(guard, host), "", 0);
      }
      done(err, address, family);
    }) as Answer);
  return checked;
}

/** Navneopslag, som ingen test har efterlignet. */
function guardDns(guard: Guard) {
  const isOwn = (host: string) =>
    !host || net.isIP(host) > 0 || isLocal(host) || guard.allowed.has(host);
  const { lookup } = dns;
  const { lookup: lookupAsync } = dns.promises;
  dns.lookup = ((host: string, ...rest: unknown[]) => {
    if (isOwn(host)) return Reflect.apply(lookup, dns, [host, ...rest]);
    const done = rest[rest.length - 1] as (err: Error) => void;
    const error = block(guard, host);
    process.nextTick(() => done(error));
  }) as typeof dns.lookup;
  dns.promises.lookup = (async (host: string, ...rest: unknown[]) => {
    if (!isOwn(host)) throw block(guard, host);
    return Reflect.apply(lookupAsync, dns.promises, [host, ...rest]);
  }) as typeof dns.promises.lookup;
  // Så gælder det også `import { lookup } from "node:dns"`.
  syncBuiltinESMExports();
}

function install(): Guard {
  const guard: Guard = { blocked: [], allowed: new Set() };
  guardDns(guard);
  const { connect } = net.Socket.prototype;
  net.Socket.prototype.connect = function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    const host = hostOf(args);
    if (host === null || guard.allowed.has(host)) {
      return Reflect.apply(connect, this, args);
    }
    const options = (Array.isArray(args[0]) ? args[0][0] : args[0]) as Options;
    if (typeof options?.lookup === "function" && net.isIP(host) === 0) {
      const lookup = guardedLookup(guard, options.lookup);
      return Reflect.apply(connect, this, [
        { ...options, lookup },
        // Den anden plads er kaldet, når forbindelsen er åben.
        ...(Array.isArray(args[0]) ? args[0].slice(1) : args.slice(1)),
      ]);
    }
    if (isLocal(host)) return Reflect.apply(connect, this, args);
    const error = block(guard, host);
    process.nextTick(() => this.destroy(error));
    return this;
  } as typeof connect;
  return guard;
}

store.ttExternalCalls ??= install();
const guard = store.ttExternalCalls;

/**
 * Testdatabasen kan ligge på en anden maskine. Et navn på maskinen selv må ikke
 * med her, for så kontrolleres den adresse, navnet peger på, ikke længere.
 */
for (const url of [process.env.DATABASE_URL, process.env.TEST_DATABASE_URL]) {
  const host = url && URL.canParse(url) ? new URL(url).hostname : "";
  if (host && !isLocal(host)) guard.allowed.add(host);
}

/** De afviste kald siden sidst. */
export const takeExternalCalls = () => guard.blocked.splice(0);

/** Fejler, hvis noget er kaldt siden sidst. */
export function assertNoExternalCalls() {
  const hosts = [...new Set(takeExternalCalls())];
  if (hosts.length === 0) return;
  throw new Error(
    `The test called ${hosts.join(", ")} for real. Replace the call with a fake one (docs/testing/external-calls.md).`,
  );
}

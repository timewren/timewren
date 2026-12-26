import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { oidcPlugin, oidcSettings } from "../oidc";

/**
 * Hele login-flowet mod en opdigtet udbyder på localhost: rigtige signaturer,
 * rigtig better-auth, ingen database. Dækker det, der skal afvises.
 */

const BASE = "http://localhost:3000";
const CLIENT_ID = "timewren";

type Claims = Record<string, unknown>;
type Keys = Awaited<ReturnType<typeof generateKeyPair>>;

let server: Server;
let issuer: string;
let keys: Keys;
let otherKeys: Keys;
/** "hangs" tager imod forbindelsen og svarer aldrig. */
let discovery: "up" | "down" | "hangs" | "without-keys";
/** Svaret fra token-endpointet; får nonce fra login-kaldet. */
let respond: (nonce: string) => Promise<Claims>;
let userinfo: Claims;
let nonce = "";
let challenge = "";

const sign = (claims: Claims, key: Keys = keys) =>
  new SignJWT({ exp: Math.floor(Date.now() / 1000) + 300, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuedAt()
    .sign(key.privateKey);

const identity = (extra: Claims = {}): Claims => ({
  iss: issuer,
  aud: CLIENT_ID,
  sub: "idp-1",
  email: "person@example.com",
  email_verified: true,
  name: "A Person",
  nonce,
  ...extra,
});

const tokens = async (extra: Claims = {}, key?: Keys): Promise<Claims> => ({
  access_token: "at",
  token_type: "Bearer",
  id_token: await sign(identity(extra), key),
});

beforeAll(async () => {
  keys = await generateKeyPair("RS256", { extractable: true });
  otherKeys = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "k1", alg: "RS256" };
  server = createServer(async (req, res) => {
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/.well-known/openid-configuration") {
      if (discovery === "hangs") return;
      if (discovery === "down") return json({}, 503);
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        ...(discovery === "up" && { jwks_uri: `${issuer}/jwks` }),
        id_token_signing_alg_values_supported: ["RS256"],
      });
    }
    if (req.url === "/jwks") return json({ keys: [jwk] });
    if (req.url === "/userinfo") return json(userinfo);
    if (req.url === "/token") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const verifier = new URLSearchParams(body).get("code_verifier") ?? "";
      const hash = createHash("sha256").update(verifier).digest("base64url");
      if (hash !== challenge) return json({ error: "invalid_grant" }, 400);
      return json(await respond(nonce));
    }
    json({}, 404);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  return new Promise((done) => server.close(done));
});
beforeEach(() => {
  discovery = "up";
  respond = () => tokens();
  userinfo = identity();
});

type Row = Record<string, unknown>;

function instance(users: Row[] = []) {
  const settings = oidcSettings("timetrack", {
    OIDC_DISCOVERY_URL: `${issuer}/.well-known/openid-configuration`,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: "test-only",
  });
  if (!settings) throw new Error("expected settings");
  const db: Record<string, Row[]> = {
    user: users,
    account: [],
    session: [],
    verification: [],
  };
  const auth = betterAuth({
    baseURL: BASE,
    secret: "test-only-secret-that-is-long-enough",
    database: memoryAdapter(db),
    account: { accountLinking: { enabled: true, trustedProviders: [] } },
    plugins: [oidcPlugin(settings)],
    logger: { disabled: true },
  });
  return { auth, db };
}

/** Starter login. Returnerer svaret og de cookies, browseren ville sende. */
async function start(auth: ReturnType<typeof instance>["auth"]) {
  const response = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ provider: "oidc", callbackURL: "/dashboard" }),
    }),
  );
  const cookie = response.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  return { response, cookie };
}

/** Hele turen rundt om udbyderen. Returnerer adressen, brugeren ender på. */
async function signIn(auth: ReturnType<typeof instance>["auth"]) {
  const { response, cookie } = await start(auth);
  const url = new URL((await response.json()).url);
  nonce = url.searchParams.get("nonce") ?? "";
  challenge = url.searchParams.get("code_challenge") ?? "";
  expect(url.origin).toBe(issuer);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(nonce).not.toBe("");
  const callback = new URL(`${BASE}/api/auth/callback/oidc`);
  callback.searchParams.set("code", "c");
  callback.searchParams.set("state", url.searchParams.get("state") ?? "");
  const back = await auth.handler(
    new Request(callback, { headers: { cookie } }),
  );
  return back.headers.get("location") ?? "";
}

const existing = (emailVerified: boolean): Row => ({
  id: "u1",
  email: "person@example.com",
  name: "Already here",
  emailVerified,
  createdAt: new Date(),
  updatedAt: new Date(),
});

describe("OIDC-login", () => {
  it("logger ind med et gyldigt token og nøgler kontoen på udsteder og sub", async () => {
    const { auth, db } = instance();
    expect(await signIn(auth)).toBe("/dashboard");
    expect(db.user).toMatchObject([
      { email: "person@example.com", emailVerified: true },
    ]);
    expect(db.account).toMatchObject([
      { providerId: "oidc", accountId: `${issuer}|idp-1` },
    ]);
    expect(db.session).toHaveLength(1);
    // Samme person igen: ingen ny bruger.
    expect(await signIn(auth)).toBe("/dashboard");
    expect(db.user).toHaveLength(1);
    expect(db.account).toHaveLength(1);
  });

  it("henter e-mailen fra userinfo, når id_tokenet ikke har den", async () => {
    respond = () => tokens({ email: undefined, email_verified: undefined });
    const { auth, db } = instance();
    expect(await signIn(auth)).toBe("/dashboard");
    expect(db.user).toMatchObject([{ email: "person@example.com" }]);
  });

  it.each<[string, () => Promise<Claims>]>([
    ["er signeret med en anden nøgle", () => tokens({}, otherKeys)],
    ["er til en anden klient", () => tokens({ aud: "someone-else" })],
    [
      "er fra en anden udsteder",
      () => tokens({ iss: "https://evil.example.com" }),
    ],
    ["har en forkert nonce", () => tokens({ nonce: "replayed" })],
    ["mangler nonce", () => tokens({ nonce: undefined })],
    ["er udløbet", () => tokens({ exp: 1 })],
    [
      "mangler helt",
      async () => ({ access_token: "at", token_type: "Bearer" }),
    ],
  ])("afviser login, når id_tokenet %s", async (_, answer) => {
    respond = answer;
    const { auth, db } = instance([existing(true)]);
    expect(await signIn(auth)).toContain("error=");
    expect(db.session).toEqual([]);
    expect(db.account).toEqual([]);
    expect(db.user).toHaveLength(1);
  });

  it("afviser, når userinfo er en anden person end id_tokenet", async () => {
    respond = () => tokens({ email: undefined });
    userinfo = identity({ sub: "idp-2" });
    const { auth, db } = instance();
    expect(await signIn(auth)).toContain("error=");
    expect(db.session).toEqual([]);
  });

  it("kobler kun til en eksisterende konto med verificeret e-mail", async () => {
    const verified = instance([existing(true)]);
    expect(await signIn(verified.auth)).toBe("/dashboard");
    expect(verified.db.account).toMatchObject([{ userId: "u1" }]);

    for (const claims of [
      { email_verified: false },
      { email_verified: "false" },
      { email_verified: undefined },
      { email_verified: false, emailVerified: true },
    ]) {
      respond = () => tokens(claims);
      const { auth, db } = instance([existing(true)]);
      expect(await signIn(auth)).toContain("error=account_not_linked");
      expect(db.account).toEqual([]);
      expect(db.session).toEqual([]);
    }
  });

  it("kobler ikke til en konto, der aldrig fik sin egen e-mail bekræftet", async () => {
    const { auth, db } = instance([existing(false)]);
    expect(await signIn(auth)).toContain("error=account_not_linked");
    expect(db.session).toEqual([]);
  });

  it("afviser login, mens udbyderen er nede, og virker igen bagefter", async () => {
    discovery = "down";
    const { auth } = instance();
    const down = await start(auth);
    expect(down.response.status).toBeGreaterThanOrEqual(400);
    discovery = "up";
    expect(await signIn(auth)).toBe("/dashboard");
  });

  it("lader de andre loginmetoder virke, mens udbyderen hænger", async () => {
    discovery = "hangs";
    const { auth } = instance();
    // Uden rettelsen venter kaldet på udbyderen, til testen løber ud.
    await expect(auth.api.getSession({ headers: new Headers() })).resolves.toBe(
      null,
    );
  }, 3000);

  it("afviser en udbyder, der ikke udgiver sine nøgler", async () => {
    discovery = "without-keys";
    const { auth } = instance();
    expect((await start(auth)).response.status).toBeGreaterThanOrEqual(400);
  });

  it("giver ikke en ny udbyders bruger kontoen med samme sub", async () => {
    const { auth, db } = instance([existing(true)]);
    db.account.push({
      id: "a1",
      userId: "u1",
      providerId: "oidc",
      accountId: "https://old.example.com|idp-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    respond = () => tokens({ email: "other@example.com" });
    expect(await signIn(auth)).toBe("/dashboard");
    expect(db.user).toHaveLength(2);
    expect(db.session).toHaveLength(1);
    expect(db.session[0]?.userId).not.toBe("u1");
  });

  it("afviser et id_token, der sendes direkte fra klienten", async () => {
    const { auth, db } = instance();
    await signIn(auth);
    const sessions = db.session.length;
    for (const path of ["sign-in/social", "link-social"]) {
      const response = await auth.handler(
        new Request(`${BASE}/api/auth/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: BASE },
          body: JSON.stringify({
            provider: "oidc",
            idToken: { token: await sign(identity()), nonce },
          }),
        }),
      );
      expect(response.status).toBe(400);
    }
    expect(db.session).toHaveLength(sessions);
  });
});

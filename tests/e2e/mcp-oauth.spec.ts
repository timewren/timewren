import { createHash, randomBytes } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./helpers";

/**
 * En AI-app forbinder sig til MCP-serveren, som Claude og ChatGPT gør (#912):
 * discovery fra 401-svaret, dynamisk registrering, login og samtykke i
 * browseren, PKCE, tid registreret via et værktøj, og afbrydelse i
 * indstillingerne, hvorefter tokenet ikke virker.
 */
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

async function rpc(
  request: APIRequestContext,
  url: string,
  token: string | null,
  method: string,
  params: object = {},
) {
  const res = await request.post(url, {
    headers: {
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    data: { jsonrpc: "2.0", id: 1, method, params },
  });
  const text = await res.text();
  const json = text.startsWith("{")
    ? text
    : text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5);
  return {
    status: res.status(),
    challenge: res.headers()["www-authenticate"] ?? "",
    result: json ? JSON.parse(json).result : null,
  };
}

test("AI-app forbinder med login, registrerer tid og afbrydes igen", async ({
  page,
  baseURL,
  playwright,
}) => {
  // AI-appens egen server: ingen af browserens cookies
  const api = await playwright.request.newContext({
    storageState: { cookies: [], origins: [] },
  });
  const mcpUrl = `${baseURL}/api/v1/mcp`;
  const appName = `Testassistent ${randomBytes(3).toString("hex")}`;

  // Klienten kender kun MCP-adressen og finder resten selv
  const first = await rpc(api, mcpUrl, null, "initialize");
  expect(first.status).toBe(401);
  const metadataUrl = first.challenge.match(/resource_metadata="([^"]+)"/)?.[1];
  const resource = await (await api.get(metadataUrl ?? "")).json();
  expect(resource.resource).toBe(mcpUrl);
  const issuer = new URL(resource.authorization_servers[0]);
  const server = await (
    await api.get(
      `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`,
    )
  ).json();

  const registration = await api.post(server.registration_endpoint, {
    data: {
      client_name: appName,
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
  });
  expect(registration.status()).toBe(201);
  const { client_id } = await registration.json();

  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(server.authorization_endpoint);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT_URI,
    scope: "clients:read time:read time:write offline_access",
    state: "e2e",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: mcpUrl,
  }).toString();
  await page.goto(authorize.toString());

  await expect(
    page.getByRole("heading", { level: 1, name: new RegExp(appName) }),
  ).toBeVisible();
  await expect(page.getByText("Se, oprette og ændre tidsreg")).toBeVisible();
  // Eksterne adresser er blokeret i testen, så koden læses af forespørgslen
  const callback = page.waitForRequest((r) => r.url().startsWith(REDIRECT_URI));
  await page.getByRole("button", { name: "Godkend" }).click();
  const answer = new URL((await callback).url()).searchParams;
  expect(answer.get("state")).toBe("e2e");

  const tokens = await (
    await api.post(server.token_endpoint, {
      form: {
        grant_type: "authorization_code",
        code: answer.get("code") ?? "",
        redirect_uri: REDIRECT_URI,
        client_id,
        code_verifier: verifier,
        resource: mcpUrl,
      },
    })
  ).json();
  const token = tokens.access_token as string;
  expect(token).toMatch(/^tt_at_/);

  const created = await rpc(api, mcpUrl, token, "tools/call", {
    name: "create_time_entry",
    arguments: {
      description: `Via ${appName}`,
      hours: 1.5,
      date: new Date().toISOString().slice(0, 10),
    },
  });
  expect(created.result.isError).toBeFalsy();
  // Kun de rettigheder, der blev godkendt
  const denied = await rpc(api, mcpUrl, token, "tools/call", {
    name: "list_invoices",
    arguments: {},
  });
  expect(denied.result.isError).toBe(true);

  await page.goto("/dashboard/settings/integrations");
  const section = page.locator("#ai-apps");
  await expect(
    section.getByText(`${appName}: 1 tidspost oprettet`),
  ).toBeVisible();
  if (process.env.E2E_SCREENSHOT_DIR) {
    await section.screenshot({
      path: `${process.env.E2E_SCREENSHOT_DIR}/ai-apps.png`,
    });
  }

  await section.getByRole("button", { name: `Afbryd ${appName}` }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Afbryd", exact: true })
    .click();
  await expect(page.getByText("Forbindelsen er afbrudt")).toBeVisible();
  expect((await rpc(api, mcpUrl, token, "tools/list")).status).toBe(401);
  const refresh = await api.post(server.token_endpoint, {
    form: {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id,
      resource: mcpUrl,
    },
  });
  expect(refresh.ok()).toBe(false);
  await api.dispose();
});

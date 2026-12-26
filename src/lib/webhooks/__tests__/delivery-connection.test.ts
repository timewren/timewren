/** Webhooks forbinder kun til den adresse, der er kontrolleret. */
import net, { type AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  query: { outgoingWebhooks: { findFirst: vi.fn() } },
  update: () => ({ set: () => ({ where: async () => undefined }) }),
  insert: () => ({ values: async () => undefined }),
}));
vi.mock("@/lib/db", () => ({ db }));
vi.mock("../signing", () => ({ signWebhookPayload: () => "sha256=test" }));
// Navnet er offentligt ved kontrollen og internt ved forbindelsen.
vi.mock("@/lib/utils/ssrf-protection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/ssrf-protection")>()),
  validateUrlForSSRF: async () => null,
}));

import { testWebhook } from "../delivery";

let connections = 0;
const server = net.createServer((socket) => {
  connections += 1;
  socket.destroy();
});
beforeAll(
  () => new Promise<void>((done) => server.listen(0, "127.0.0.1", done)),
);
afterAll(() => server.close());

it("åbner ingen forbindelse til en intern adresse", async () => {
  const { port } = server.address() as AddressInfo;
  db.query.outgoingWebhooks.findFirst.mockResolvedValue({
    id: "wh-1",
    userId: "user-1",
    organizationId: null,
    name: "Test",
    url: `https://localhost:${port}/in`,
    secret: "enc",
    events: [],
    isActive: true,
    retryCount: 0,
    timeoutMs: 1000,
  });

  const result = await testWebhook("wh-1", "user-1");

  expect(result.success).toBe(false);
  expect(connections).toBe(0);
  // Forbindelsesvagten deles med AI-kaldene, men fejlen er webhookens egen.
  expect(result.error).toMatch(/^Webhook blocked: localhost/);
  expect(result.error).not.toMatch(/\bAI\b/);
});

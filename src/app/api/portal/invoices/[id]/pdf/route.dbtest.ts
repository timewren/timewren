/** Portalens PDF hentes med sessionen i en header, aldrig i adressen. */
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "0".repeat(64);
});

import { seedClient, seedInvoice } from "@/lib/trpc/routers/__tests__/db-seed";
import {
  deviceCaller,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { GET } from "./route";

const enabled = process.env.TT_DB_TESTS === "1";

describe.runIf(enabled)("portal: faktura-PDF", () => {
  it("kræver sessionen i Authorization-headeren", async () => {
    const account = await seedAccount();
    const client = await seedClient(account);
    const invoice = await seedInvoice(account, client.id, { status: "sent" });
    const web = webCaller(account);
    const { access } = await web.clientPortalAccess.createTokenAccess({
      clientId: client.id,
    });
    const url = await web.clientPortalAccess.getPortalUrl({
      accessId: access.id,
    });
    const token = /([\w-]{40,})/.exec(JSON.stringify(url))?.[1] ?? "";
    const { sessionToken } = await deviceCaller(
      "web/1.0.0",
      "203.0.113.77",
    ).publicPortal.validateToken({ token });
    const get = (query: string, headers: Record<string, string> = {}) =>
      GET(
        new NextRequest(
          `http://localhost/api/portal/invoices/${invoice.id}/pdf${query}`,
          { headers },
        ),
        { params: Promise.resolve({ id: invoice.id }) },
      );

    const ok = await get("", { authorization: `Bearer ${sessionToken}` });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/pdf");

    expect((await get(`?session=${sessionToken}`)).status).toBe(401);
    expect((await get("", { authorization: "Bearer forkert" })).status).toBe(
      401,
    );
  });
});

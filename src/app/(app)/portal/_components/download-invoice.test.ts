// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { downloadPortalInvoice } from "./download-invoice";

afterEach(() => vi.unstubAllGlobals());

it("sender sessionen i en header og gemmer under serverens filnavn", async () => {
  const fetchMock = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response("%PDF-", {
        headers: {
          "content-disposition": 'attachment; filename="Faktura_12.pdf"',
        },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = vi.fn(() => "blob:pdf");
  URL.revokeObjectURL = vi.fn();
  const saved: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });

  await downloadPortalInvoice("i1", "hemmelig");

  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/portal/invoices/i1/pdf");
  expect(init.headers).toEqual({ Authorization: "Bearer hemmelig" });
  expect(saved).toEqual(["Faktura_12.pdf"]);
});

it("fejler synligt, når serveren afviser", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("nej", { status: 401 })),
  );
  await expect(downloadPortalInvoice("i1", "x")).rejects.toThrow("401");
});

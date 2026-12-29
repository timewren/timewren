import http from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { InvoicePdfData } from "@/lib/invoice-pdf";

const storage = vi.hoisted(() => ({ get: vi.fn() }));
// Logokoden beholder navneopslaget fra sin import, så det erstattes før den.
const names = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("node:dns", async (original) => {
  const actual = await original<typeof import("node:dns")>();
  const { lookup } = names;
  return { ...actual, lookup, default: { ...actual, lookup } };
});
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/s3", () => ({
  getPublicUrl: (key: string) => `https://lager.eksempel.test/bucket/${key}`,
  prefixKey: (key: string) => `prefix/${key}`,
}));
vi.mock("@/lib/storage/objects", () => ({ getObjectStream: storage.get }));

import { loadPdfLogo, withInlineLogo } from "./logo";

let server: http.Server;
let base: string;
let png: Buffer;
let webp: Buffer;
let connections = 0;

beforeAll(async () => {
  const image = sharp({
    create: { width: 8, height: 8, channels: 3, background: "#0a5" },
  });
  png = await image.clone().png().toBuffer();
  webp = await image.clone().webp().toBuffer();
  server = http.createServer((_req, res) => {
    res.setHeader("content-type", "image/png");
    res.end(png);
  });
  // Connections, not requests: a TLS handshake never becomes a request here.
  server.on("connection", () => {
    connections += 1;
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  connections = 0;
  storage.get.mockReset();
});

const answer = (body: Buffer | string, init?: ResponseInit) =>
  vi.fn(async () => new Response(new Uint8Array(Buffer.from(body)), init));

it("henter aldrig et logo på en intern adresse", async () => {
  expect(await loadPdfLogo(`http://${base}/logo.png`)).toBeNull();
  expect(await loadPdfLogo(`https://${base}/logo.png`)).toBeNull();
  // Et offentligt navn, der peger på en intern adresse.
  names.lookup.mockImplementation(
    (_h: string, _o: unknown, done: (...a: unknown[]) => void) =>
      done(null, [{ address: "127.0.0.1", family: 4 }]),
  );
  const named = `https://logo.eksempel.test:${base.split(":")[1]}/a.png`;
  expect(await loadPdfLogo(named)).toBeNull();
  expect(names.lookup).toHaveBeenCalledOnce();
  expect(connections).toBe(0);
});

it("kræver https, også på en offentlig adresse", async () => {
  const fetchLogo = answer(png);
  expect(await loadPdfLogo("http://eksempel.test/a.png", fetchLogo)).toBeNull();
  expect(fetchLogo).not.toHaveBeenCalled();
});

it("henter et almindeligt https-logo uden at følge omdirigeringer", async () => {
  const fetchLogo = answer(png);
  const logo = await loadPdfLogo("https://eksempel.test/a.png", fetchLogo);
  expect(logo?.data.equals(png)).toBe(true);
  expect(fetchLogo).toHaveBeenCalledOnce();
  expect(
    await loadPdfLogo(
      "https://eksempel.test/a.png",
      answer("", { status: 404 }),
    ),
  ).toBeNull();
});

it("afviser svar, der er for store eller ikke er et billede", async () => {
  const url = "https://eksempel.test/a.png";
  expect(await loadPdfLogo(url, answer("<html></html>"))).toBeNull();
  expect(
    await loadPdfLogo(url, answer('<svg xmlns="http://www.w3.org/2000/svg"/>')),
  ).toBeNull();
  const large = Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]);
  expect(await loadPdfLogo(url, answer(large))).toBeNull();
});

it("læser instansens egne logoer fra lageret som PNG", async () => {
  storage.get.mockResolvedValue({
    stream: new Response(new Uint8Array(webp)).body,
    metadata: {},
  });
  const fetchLogo = answer(png);
  const url = "https://lager.eksempel.test/bucket/logos/u1/1.webp";
  const logo = await loadPdfLogo(url, fetchLogo);
  expect(storage.get).toHaveBeenCalledWith("prefix/logos/u1/1.webp");
  expect(fetchLogo).not.toHaveBeenCalled();
  expect((await sharp(logo?.data).metadata()).format).toBe("png");
});

it("læser kun de offentlige mapper i lageret", async () => {
  const at = (key: string) => `https://lager.eksempel.test/bucket/${key}`;
  for (const key of ["org-files/x.png", "logos/../org-files/x.png"]) {
    await loadPdfLogo(at(key), answer("nej", { status: 403 }));
  }
  expect(storage.get).not.toHaveBeenCalled();
});

it.each(["react-pdf", "takumi"])(
  "laver fakturaen med %s uden at hente et internt logo",
  async (engine) => {
    vi.stubEnv("PDF_ENGINE", engine);
    const { renderInvoicePdfBuffer } = await import("@/lib/invoice-pdf");
    const pdf = await renderInvoicePdfBuffer({
      invoice: {
        invoiceNumber: "1",
        kind: "invoice",
        issueDate: new Date(0),
        dueDate: new Date(0),
        amount: "100.00",
        client: { name: "Kunde" },
        lines: [],
        timeEntries: [],
      },
      user: { name: "Afsender", email: "a@eksempel.test" },
      companyProfile: { name: "Firma", logoUrl: `http://${base}/andet.png` },
      template: { logoUrl: `http://${base}/logo.png` },
    } as unknown as InvoicePdfData["pdfProps"]);
    vi.unstubAllEnvs();
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(connections).toBe(0);
  },
);

it("sætter logoet ind i fakturaen som bytes", async () => {
  storage.get.mockImplementation(async () => ({
    stream: new Response(new Uint8Array(webp)).body,
    metadata: {},
  }));
  const logoUrl = "https://lager.eksempel.test/bucket/logos/u1/1.webp";
  const props = await withInlineLogo({
    template: { logoUrl: "" },
    companyProfile: { logoUrl },
  });
  expect(props.companyProfile?.logoUrl).toMatch(/^data:image\/png;base64,/);
});

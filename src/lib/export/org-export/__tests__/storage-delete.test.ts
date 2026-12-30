import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
} from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/s3", () => ({
  S3_BUCKET: "bucket",
  prefixKey: (k: string) => `timetrack/${k}`,
  s3: { send },
}));

import { deleteOrgExport } from "../storage";

const ID = "11111111-1111-4111-8111-111111111111";
const KEY = `timetrack/data-exports/${ID}.zip`;

beforeEach(() => {
  send.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("deleteOrgExport", () => {
  it("sletter alle versioner og markører af netop den ene fil", async () => {
    send.mockImplementation(async (command: unknown) =>
      command instanceof ListObjectVersionsCommand
        ? {
            Versions: [
              { Key: KEY, VersionId: "v1" },
              { Key: KEY, VersionId: "v2" },
              { Key: `${KEY}.bak`, VersionId: "andet" },
            ],
            DeleteMarkers: [{ Key: KEY, VersionId: "m1" }],
          }
        : {},
    );
    await deleteOrgExport(ID);
    const deleted = send.mock.calls
      .map(([command]) => command)
      .filter((command) => command instanceof DeleteObjectsCommand)
      .flatMap((command) => command.input.Delete?.Objects ?? []);
    expect(deleted).toEqual([
      { Key: KEY, VersionId: "v1" },
      { Key: KEY, VersionId: "v2" },
      { Key: KEY, VersionId: "m1" },
    ]);
  });

  const s3Error = (name: string, httpStatusCode?: number) =>
    Object.assign(new Error(name), { name, $metadata: { httpStatusCode } });
  const commands = () =>
    send.mock.calls.map(([command]) => command.constructor.name);

  it("sletter filen almindeligt, når lageret ikke kender til versioner", async () => {
    send.mockImplementation(async (command: unknown) => {
      if (command instanceof ListObjectVersionsCommand) {
        throw s3Error("NotImplemented", 501);
      }
      return {};
    });
    await expect(deleteOrgExport(ID)).resolves.toBe(0);
    expect(commands()).toEqual([
      "ListObjectVersionsCommand",
      "DeleteObjectCommand",
    ]);
    const last = send.mock.lastCall?.[0] as DeleteObjectCommand;
    expect(last).toBeInstanceOf(DeleteObjectCommand);
    expect(last.input).toEqual({ Bucket: "bucket", Key: KEY });
  });

  it.each([
    ["manglende rettighed", s3Error("AccessDenied", 403)],
    ["lageret er nede", s3Error("ServiceUnavailable", 503)],
    ["en proxys 501 uden lagerets kode", s3Error("UnknownError", 501)],
    ["timeout", s3Error("TimeoutError")],
    [
      "netfejl",
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    ],
  ])("%s giver ingen almindelig sletning", async (_, error) => {
    send.mockRejectedValue(error);
    await expect(deleteOrgExport(ID)).rejects.toBe(error);
    expect(commands()).toEqual(["ListObjectVersionsCommand"]);
  });

  it("fejler sletningen af de fundne versioner, slettes der heller ikke almindeligt", async () => {
    send.mockImplementation(async (command: unknown) => {
      if (command instanceof ListObjectVersionsCommand) {
        return { Versions: [{ Key: KEY, VersionId: "v1" }] };
      }
      throw s3Error("NotImplemented", 501);
    });
    await expect(deleteOrgExport(ID)).rejects.toThrow("NotImplemented");
    expect(commands()).toEqual([
      "ListObjectVersionsCommand",
      "DeleteObjectsCommand",
    ]);
  });

  it.each([
    "",
    " ",
    "..",
    "../profile/user1",
    `${ID}/x`,
    `${ID}\n`,
    ID.slice(1),
    ID.toUpperCase().replace("1", "G"),
  ])("stopper et forkert id før lageret: %j", async (id) => {
    await expect(deleteOrgExport(id)).rejects.toThrow("Ugyldigt eksport-id");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("deleteExportFile", () => {
  it("venter højst 30 sekunder på et lager, der ikke svarer", async () => {
    const { deleteExportFile } = await import("../cleanup");
    vi.useFakeTimers();
    send.mockReturnValue(new Promise(() => {}));
    const result = expect(deleteExportFile(ID)).rejects.toThrow(
      "Lageret svarede ikke i tide",
    );
    await vi.advanceTimersByTimeAsync(30_000);
    await result;
  });
});

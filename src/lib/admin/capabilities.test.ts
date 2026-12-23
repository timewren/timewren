import { afterEach, describe, expect, it, vi } from "vitest";

const latestRelease = vi.fn(async () => "1.2.3");

vi.mock("./instance-operations", async (importActual) => ({
  ...(await importActual<typeof import("./instance-operations")>()),
  latestRelease,
  backupStatus: async () => ({ configured: false, lastBackupAt: null }),
}));

const { adminInstanceInfo, adminInstanceOperations } = await import(
  "./capabilities"
);

afterEach(() => {
  vi.unstubAllEnvs();
  latestRelease.mockClear();
});

describe("adminInstanceOperations update check", () => {
  it("makes no request outside the selfhost build", async () => {
    vi.stubEnv("BUILD_PROFILE", "full");
    vi.stubEnv("UPDATE_CHECK", undefined);
    const { update } = await adminInstanceOperations(null);
    expect(update).toMatchObject({ applies: false, enabled: false });
    expect(update.latest).toBeNull();
    expect(latestRelease).not.toHaveBeenCalled();
  });

  it("compares the selfhost image version with the latest release", async () => {
    vi.stubEnv("BUILD_PROFILE", "selfhost");
    vi.stubEnv("UPDATE_CHECK", undefined);
    vi.stubEnv("APP_VERSION", "1.2.2-a12bc34");
    const { update } = await adminInstanceOperations(null);
    expect(update).toMatchObject({
      applies: true,
      enabled: true,
      latest: "1.2.3",
      status: "available",
    });
  });

  it("makes no request when the selfhost admin turned it off", async () => {
    vi.stubEnv("BUILD_PROFILE", "selfhost");
    vi.stubEnv("UPDATE_CHECK", undefined);
    const { update } = await adminInstanceOperations("off");
    expect(update.enabled).toBe(false);
    expect(latestRelease).not.toHaveBeenCalled();
  });
});

describe("adminInstanceInfo", () => {
  it.each([
    ["ab".repeat(32), true],
    ["AB".repeat(32), true],
    ["short", false],
    ["zz".repeat(32), false],
    [undefined, false],
  ])("tells whether ENCRYPTION_KEY can be used (%s)", (key, valid) => {
    vi.stubEnv("ENCRYPTION_KEY", key);
    const info = adminInstanceInfo();
    expect(info.encryptionKeyValid).toBe(valid);
    if (key) expect(JSON.stringify(info)).not.toContain(key);
  });
});

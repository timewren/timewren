import { beforeEach, describe, expect, it, vi } from "vitest";

const error = vi.hoisted(() => vi.fn());
const signOut = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error } }));
vi.mock("@/lib/auth-client", () => ({ signOut }));

const { copyToClipboard, signOutOrTell } = await import("./user-actions");

beforeEach(() => {
  error.mockClear();
  signOut.mockReset();
});

describe("copyToClipboard", () => {
  it("siger til, når udklipsholderen afviser", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("nej")) },
    });

    expect(await copyToClipboard("x")).toBe(false);
    expect(error).toHaveBeenCalledOnce();
  });

  it("er stille, når det lykkes", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });

    expect(await copyToClipboard("x")).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("signOutOrTell", () => {
  it.each([
    ["kaster", () => signOut.mockRejectedValue(new Error("nede"))],
    ["svarer med fejl", () => signOut.mockResolvedValue({ error: {} })],
  ])("siger til, når signOut %s", async (_name, arrange) => {
    arrange();

    expect(await signOutOrTell()).toBe(false);
    expect(error).toHaveBeenCalledOnce();
  });

  it("er stille, når det lykkes", async () => {
    signOut.mockResolvedValue({ data: {}, error: null });

    expect(await signOutOrTell()).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });
});

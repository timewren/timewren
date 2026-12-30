import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  visibleAvatar: vi.fn(),
  loadAvatar: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/avatar/visible-avatar", () => ({
  visibleAvatar: mocks.visibleAvatar,
}));
vi.mock("@/lib/avatar/load-avatar", () => ({ loadAvatar: mocks.loadAvatar }));

import { GET } from "./route";

const STORED = "https://lh3.googleusercontent.com/a/stored";

const get = (query = "") =>
  GET(new NextRequest(`http://localhost/api/users/target/avatar${query}`), {
    params: Promise.resolve({ id: "target" }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "viewer" } });
  mocks.visibleAvatar.mockResolvedValue(STORED);
  mocks.loadAvatar.mockResolvedValue({
    data: Buffer.from("bytes"),
    mime: "image/webp",
  });
});

it("sends the picture with safe headers", async () => {
  const response = await get();
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("bytes");
  expect(response.headers.get("content-type")).toBe("image/webp");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("content-disposition")).toBe("inline");
  expect(response.headers.get("cache-control")).toBe("private, max-age=3600");
});

it("finds the address from the user id, never from the request", async () => {
  await get("?v=1&url=https://cdn.discordapp.com/other.png");
  expect(mocks.visibleAvatar).toHaveBeenCalledWith({}, "viewer", "target");
  expect(mocks.loadAvatar).toHaveBeenCalledExactlyOnceWith(STORED);
});

it("does not look anything up without a login", async () => {
  mocks.getSession.mockResolvedValue(null);
  expect((await get()).status).toBe(404);
  expect(mocks.visibleAvatar).not.toHaveBeenCalled();
});

it("gives the same answer to every refusal and error", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const cases = [
    () => mocks.getSession.mockResolvedValue(null),
    () => mocks.getSession.mockRejectedValue(new Error("auth")),
    () => mocks.visibleAvatar.mockResolvedValue(null),
    () => mocks.visibleAvatar.mockRejectedValue(new Error("db")),
    () => mocks.loadAvatar.mockResolvedValue(null),
  ];
  for (const arrange of cases) {
    mocks.getSession.mockResolvedValue({ user: { id: "viewer" } });
    mocks.visibleAvatar.mockResolvedValue(STORED);
    arrange();
    const response = await get();
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect([...response.headers]).toEqual([
      ["cache-control", "private, no-store"],
    ]);
  }
  log.mockRestore();
});

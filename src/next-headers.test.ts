// Next's testing helper needs the AsyncLocalStorage global that the server sets up.
import "next/dist/server/node-environment-baseline";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { expect, it } from "vitest";
import nextConfig from "../next.config";

const cacheControl = async (path: string) => {
  const url = `https://timetrack.dk${path}`;
  const response = await unstable_getResponseFromNextConfig({
    url,
    nextConfig,
    headers: { host: "timetrack.dk" },
  });
  return response.headers.get("cache-control");
};

it.each(["/api/users/user_1/avatar", "/api/users/a%2Fb/avatar?v=1x2y"])(
  "leaves the cache rule to the picture route: %s",
  async (path) => {
    expect(await cacheControl(path)).toBeNull();
  },
);

it.each([
  "/api/users/x",
  "/api/users/avatar",
  "/api/users/x/avatars",
  "/api/users/x/avatar/y",
  "/api/users/x/y/avatar",
  "/api/v1/users/x/avatar",
  "/api/v1/me",
  "/api/trpc/user.me?batch=1",
  "/api/desktop/latest-release",
])("does not let a browser keep %s", async (path) => {
  expect(await cacheControl(path)).toBe("no-store, must-revalidate");
});

import { describe, expect, it } from "vitest";
import { DELETE, GET, OPTIONS, PATCH, POST, PUT } from "./route";

describe("unknown /api/v1 paths", () => {
  it.each(Object.entries({ GET, POST, PUT, PATCH, DELETE }))(
    "%s answers 404 in the JSON error envelope",
    async (_method, handler) => {
      const res = handler();
      expect(res.status).toBe(404);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect((await res.json()).error.code).toBe("NOT_FOUND");
    },
  );

  it("answers preflight", () => {
    expect(OPTIONS().status).toBe(204);
  });
});

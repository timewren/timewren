import { parseAndValidateFlightRouterState } from "next/dist/server/app-render/parse-and-validate-flight-router-state";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, middleware } from "@/middleware";
import {
  isMalformedRouterStateHeader,
  unsupportedNextRequest,
} from "./next-request-guard";

// A tree as Next 16's client sends it on a soft navigation.
const VALID_TREE = encodeURIComponent(
  JSON.stringify([
    "",
    {
      children: [
        ["locale", "da", "d", null],
        { children: ["__PAGE__", {}, null, null] },
        null,
        null,
      ],
    },
    null,
    null,
    1,
  ]),
);

function req(
  url: string,
  init: { method?: string; headers?: Record<string, string> } = {},
) {
  return new NextRequest(url, {
    method: init.method ?? "GET",
    headers: { host: new URL(url).host, ...init.headers },
  });
}

describe("isMalformedRouterStateHeader", () => {
  it("accepts a tree Next can parse", () => {
    expect(isMalformedRouterStateHeader(VALID_TREE)).toBe(false);
  });

  it.each([
    ["not JSON", "%7Bnope"],
    ["broken percent-encoding", "%E0%A4%A"],
    ["an empty tree", encodeURIComponent('[""]')],
    ["an object", encodeURIComponent('{"children":[]}')],
    ["a child that is not a tree", encodeURIComponent('["",{"x":"y"}]')],
  ])("rejects %s", (_name, value) => {
    expect(isMalformedRouterStateHeader(value)).toBe(true);
  });

  it("rejects an otherwise valid tree over Next's 40 kB limit", () => {
    const atLimit = treeOfLength(40_000);
    const overLimit = treeOfLength(40_001);
    expect(isMalformedRouterStateHeader(atLimit)).toBe(false);
    expect(isMalformedRouterStateHeader(overLimit)).toBe(true);
    expect(() => parseAndValidateFlightRouterState(atLimit)).not.toThrow();
    expect(() => parseAndValidateFlightRouterState(overLimit)).toThrow(
      "too large",
    );
  });

  // Every case is also run through Next's own parser, so the guard can never
  // let through what Next crashes on (TIMETRACK-1S), nor block what it takes.
  it.each([
    ["the navigation tree", JSON.parse(decodeURIComponent(VALID_TREE))],
    ["a bare root", ["", {}]],
    ["children as an array (superstruct record)", ["", []]],
    ["all six slots", ["", {}, ["/da", "refresh"], "refetch", 3, "x"]],
    ["a seventh slot", ["", {}, null, null, null, "x", 1]],
    ["a number in the url slot", ["", {}, 42]],
    ["a one-string url slot", ["", {}, ["/da"]]],
    ["an unknown refresh marker", ["", {}, null, "wrong"]],
    ["a string in the number slot", ["", {}, null, null, "1"]],
    ["a three-slot dynamic segment", [["locale", "da", "d"], {}]],
    ["a dynamic segment with siblings", [["locale", "da", "d", ["en"]], {}]],
    ["an unknown param type", [["locale", "da", "x", null], {}]],
    ["a five-slot dynamic segment", [["locale", "da", "d", null, 1], {}]],
    ["a bad nested child", ["", { children: ["x", {}, 42] }]],
  ])("agrees with Next on %s", (_name, tree) => {
    const header = encodeURIComponent(JSON.stringify(tree));
    let nextRejects = false;
    try {
      parseAndValidateFlightRouterState(header);
    } catch {
      nextRejects = true;
    }
    expect(isMalformedRouterStateHeader(header)).toBe(nextRejects);
  });
});

/** A valid encoded tree, padded to exactly `length` characters. */
function treeOfLength(length: number): string {
  const empty = encodeURIComponent(JSON.stringify(["", {}]));
  const tree = encodeURIComponent(
    JSON.stringify(["a".repeat(length - empty.length), {}]),
  );
  expect(tree).toHaveLength(length);
  return tree;
}

describe("unsupportedNextRequest", () => {
  it("flags a server-action POST (the app has no server actions)", () => {
    expect(
      unsupportedNextRequest(
        req("https://timewren.com/da", {
          method: "POST",
          headers: { "next-action": "x" },
        }),
      ),
    ).toBe("server-action");
  });

  it("lets a plain page request and an RSC navigation through", () => {
    expect(unsupportedNextRequest(req("https://timetrack.dk/"))).toBeNull();
    expect(
      unsupportedNextRequest(
        req("https://timetrack.dk/dashboard", {
          headers: { rsc: "1", "next-router-state-tree": VALID_TREE },
        }),
      ),
    ).toBeNull();
  });
});

describe("middleware answers Next-crashing requests with 400", () => {
  it("POST /_not-found with Next-Action and a broken tree (TIMETRACK-1S)", async () => {
    const res = middleware(
      req("https://timetrack.dk/_not-found", {
        method: "POST",
        headers: {
          rsc: "1",
          "next-action": "x",
          "next-router-state-tree": encodeURIComponent('[""]'),
        },
      }),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBeNull();
  });

  it("GET with an unparsable router-state header", () => {
    const res = middleware(
      req("https://timetrack.dk/dashboard", {
        headers: { rsc: "1", "next-router-state-tree": "%7Bnope" },
      }),
    );
    expect(res.status).toBe(400);
  });

  it("RSC GET without Next-Action and a tree Next's schema rejects", () => {
    const res = middleware(
      req("https://timetrack.dk/dashboard", {
        headers: {
          rsc: "1",
          "next-router-state-tree": encodeURIComponent(
            JSON.stringify([["locale", "da", "d"], {}]),
          ),
        },
      }),
    );
    expect(res.status).toBe(400);
  });

  // With "RSC: 1" Next throws "Expected RSC response, got text/html" (#1441).
  // Next hides the RSC header from middleware, so the content type decides.
  it.each([
    "application/x-www-form-urlencoded",
    "Application/X-WWW-Form-Urlencoded; charset=UTF-8",
  ])("POST / with a form body (%s)", (contentType) => {
    const res = middleware(
      req("https://timetrack.dk/", {
        method: "POST",
        headers: { rsc: "1", "content-type": contentType },
      }),
    );
    expect(res.status).toBe(400);
  });

  it("lets the PWA share target's multipart POST through", () => {
    const res = middleware(
      req("https://timetrack.dk/dashboard/time/new", {
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=b" },
      }),
    );
    expect(res.status).not.toBe(400);
  });

  it("does not touch a normal page request", () => {
    const res = middleware(req("https://timetrack.dk/priser"));
    expect(res.status).not.toBe(400);
  });
});

describe("middleware matcher on paths it otherwise skips", () => {
  const FORM = "application/x-www-form-urlencoded";
  const matches = (path: string, headers: Record<string, string>) =>
    unstable_doesMiddlewareMatch({
      config,
      url: `https://timetrack.dk${path}`,
      headers,
    });
  const paths = ["/wp-login.php", "/xmlrpc.php", "/.well-known/x", "/api/x"];

  it.each(paths)("runs for the POSTs Next crashes on: %s", (path) => {
    expect(matches(path, { rsc: "1", "content-type": FORM })).toBe(true);
    expect(matches(path, { rsc: "1", "next-action": "x" })).toBe(true);
  });

  it.each(paths)("still skips everything else: %s", (path) => {
    expect(matches(path, {})).toBe(false);
    expect(matches(path, { rsc: "1" })).toBe(false);
    expect(matches(path, { "content-type": FORM })).toBe(false);
  });
});

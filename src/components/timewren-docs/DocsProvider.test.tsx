// @vitest-environment happy-dom
import type { Root as PageTree } from "fumadocs-core/page-tree";
import { TreeContextProvider, useTreePath } from "fumadocs-ui/contexts/tree";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DocsProvider } from "./DocsProvider";

/*
 * Docs pages are prerendered on the internal route, so usePathname() gives
 * /timewren-site/docs/en/… in the HTML and /docs/… in the browser. Fumadocs
 * finds the page in the tree by that path, and its table of contents trigger
 * then showed "On this page" in the HTML and the page title in the browser:
 * React error #418 on every docs page (#1469).
 */

let pathname = "";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useParams: () => ({}),
}));

const tree = (url: string): PageTree => ({
  $id: url,
  name: "Docs",
  children: [{ type: "page", name: "Contributing", url }],
});

/** The same lookup and fallback as Fumadocs' TOC popover trigger. */
function TocTrigger() {
  return <span>{useTreePath().at(-1)?.name ?? "On this page"}</span>;
}

function Page({ url }: { url: string }) {
  return (
    <DocsProvider search={{ enabled: false }} theme={{ enabled: false }}>
      <TreeContextProvider tree={tree(url)}>
        <TocTrigger />
      </TreeContextProvider>
    </DocsProvider>
  );
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["/timewren-site/docs/en/contributing", "/docs/contributing"],
  ["/timewren-site/docs/da/contributing", "/da/docs/contributing"],
  ["/timewren-site/docs/en", "/docs"],
])("hydrates %s at %s without a mismatch", async (internal, url) => {
  pathname = internal;
  const container = document.createElement("div");
  const html = renderToString(<Page url={url} />);
  container.innerHTML = html;

  pathname = url;
  const onRecoverableError = vi.fn();
  const root = await act(async () =>
    hydrateRoot(container, <Page url={url} />, { onRecoverableError }),
  );
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(html).toContain("Contributing");
  await act(async () => root.unmount());
});

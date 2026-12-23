// @vitest-environment happy-dom
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirstLoadHold, useFirstLoadReady } from "./FirstLoadHold";

const QUERIES = ["user.banners", "tasks.stats"];

function Part({
  path,
  answer,
  after,
  input,
  enabled,
}: {
  path: string;
  answer: () => Promise<unknown>;
  after?: React.ReactNode;
  input?: string;
  enabled?: boolean;
}) {
  const { data } = useQuery({
    queryKey: [path.split("."), ...(input ? [{ input }] : [])],
    queryFn: answer,
    retry: 3,
    staleTime: 60_000,
    enabled,
  });
  const ready = useFirstLoadReady();
  return (
    <p data-ready={ready}>
      {path}
      {data ? after : null}
    </p>
  );
}

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;

async function render(children: React.ReactNode) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <FirstLoadHold queries={QUERIES}>{children}</FirstLoadHold>
      </QueryClientProvider>,
    ),
  );
}
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const shown = () => host.querySelector("[aria-busy=false]") !== null;
const respondIn = (ms: number) => () =>
  new Promise((resolve) => setTimeout(() => resolve({ ok: true }), ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  client = new QueryClient();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

describe("FirstLoadHold", () => {
  it("viser indholdet samlet, når de nævnte svar er kommet", async () => {
    await render(
      <>
        <Part path="user.banners" answer={respondIn(100)} />
        <Part path="tasks.stats" answer={respondIn(400)} />
        <Part path="other.slow" answer={respondIn(5000)} />
      </>,
    );
    await wait(200);
    expect(shown()).toBe(false);
    expect(host.querySelector(".invisible p")?.textContent).toBe(
      "user.banners",
    );
    expect(host.querySelector("p")?.dataset.ready).toBe("false");
    await wait(300);
    expect(shown()).toBe(true);
    expect(host.querySelector(".invisible")).toBeNull();
    expect(host.querySelector("p")?.dataset.ready).toBe("true");
  });

  it("venter på et opslag, som det første svar sætter i gang", async () => {
    await render(
      <Part
        path="user.banners"
        answer={respondIn(100)}
        after={<Part path="tasks.stats" answer={respondIn(300)} />}
      />,
    );
    await wait(250);
    expect(shown()).toBe(false);
    await wait(300);
    expect(shown()).toBe(true);
  });

  it("holder ikke siden tilbage, når et opslag fejler eller nettet er væk", async () => {
    await render(
      <Part
        path="user.banners"
        answer={() => Promise.reject(new Error("nede"))}
      />,
    );
    await wait(100);
    expect(shown()).toBe(true);

    act(() => root.unmount());
    root = createRoot(host);
    client = new QueryClient();
    onlineManager.setOnline(false);
    await render(<Part path="user.banners" answer={respondIn(10)} />);
    await wait(100);
    expect(shown()).toBe(true);
  });

  it("viser siden efter 2,5 sekunder uanset hvad", async () => {
    await render(<Part path="user.banners" answer={respondIn(60_000)} />);
    await wait(2400);
    expect(shown()).toBe(false);
    await wait(200);
    expect(shown()).toBe(true);
  });

  it("viser siden med det samme, når alt ligger i cachen", async () => {
    for (const path of QUERIES)
      client.setQueryData([path.split(".")], { ok: true });
    await render(<Part path="user.banners" answer={respondIn(10)} />);
    expect(shown()).toBe(true);
  });

  it("tæller ikke et opslag med, som er slået fra", async () => {
    client.setQueryData([["user", "banners"]], { ok: true });
    await render(
      <>
        <Part path="user.banners" answer={respondIn(10)} />
        <Part path="tasks.stats" answer={respondIn(10)} enabled={false} />
      </>,
    );
    expect(shown()).toBe(true);
  });

  it("venter ikke igen på et opslag, serveren har afvist", async () => {
    await client
      .prefetchQuery({
        queryKey: [["tasks", "stats"]],
        queryFn: () => Promise.reject(new Error("modulet er slået fra")),
      })
      .catch(() => {});
    await render(<Part path="tasks.stats" answer={respondIn(300)} />);
    expect(shown()).toBe(true);
  });

  it("venter, når cachen kun har svar for en anden kunde", async () => {
    for (const path of QUERIES)
      client.setQueryData([path.split("."), { input: "a" }], { ok: true });
    await render(
      <>
        <Part path="user.banners" input="b" answer={respondIn(100)} />
        <Part path="tasks.stats" input="b" answer={respondIn(300)} />
      </>,
    );
    expect(shown()).toBe(false);
    await wait(200);
    expect(shown()).toBe(false);
    await wait(200);
    expect(shown()).toBe(true);
  });

  it("holdes ikke tilbage af opslag, der ikke er nævnt", async () => {
    await render(<Part path="user.banners" answer={respondIn(100)} />);
    await wait(90);
    // Urelaterede cache-hændelser hvert 20. ms, hele tiden.
    const noise = setInterval(
      () => client.setQueryData([["other", "tick"]], Date.now()),
      20,
    );
    await wait(100);
    clearInterval(noise);
    expect(shown()).toBe(true);
  });

  it("maler ikke pladsholderen først, når alt ligger i cachen", () => {
    for (const path of QUERIES)
      client.setQueryData([path.split(".")], { ok: true });
    // flushSync slutter, før browseren maler; act ville også køre det senere.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    flushSync(() =>
      root.render(
        <QueryClientProvider client={client}>
          <FirstLoadHold queries={QUERIES}>
            <Part path="user.banners" answer={respondIn(10)} />
          </FirstLoadHold>
        </QueryClientProvider>,
      ),
    );
    expect(shown()).toBe(true);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });
});

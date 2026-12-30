import type { Page, Request } from "@playwright/test";

// The runner sometimes changes network in the middle of a navigation
// (net::ERR_NETWORK_CHANGED, 19-20 Nov 2026). That is runner noise, not a sync
// failure: only the navigation itself is tried again, once. Every check of the
// timer state runs unchanged and without retry.
const RUNNER_NET_ERRORS =
  /net::ERR_(NETWORK_CHANGED|INTERNET_DISCONNECTED|NETWORK_IO_SUSPENDED)/;

export async function navigate(page: Page, url?: string): Promise<void> {
  const go = () => (url ? page.goto(url) : page.reload());
  // When the document has arrived and the network changes while the page is
  // loading, goto and reload end as a timeout. Only the failed request names
  // the cause (28 Dec 2026).
  let failedRequest: string | undefined;
  const onRequestFailed = (request: Request) => {
    const text = request.failure()?.errorText;
    if (text && RUNNER_NET_ERRORS.test(text)) failedRequest = text;
  };
  page.on("requestfailed", onRequestFailed);
  try {
    await go();
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    const cause = RUNNER_NET_ERRORS.test(String(err))
      ? String(err).split("\n")[0]
      : timedOut && failedRequest;
    if (!cause) throw err;
    console.warn(
      `Netværksskift på runneren under navigation, prøver igen: ${cause}`,
    );
    await page.waitForTimeout(2_000);
    await go();
  } finally {
    page.off("requestfailed", onRequestFailed);
  }
}

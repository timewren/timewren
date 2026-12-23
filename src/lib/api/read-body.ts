/**
 * Body as text, or null once it passes maxBytes. Reads the stream in bytes and
 * cancels it at the limit, so a chunked body without Content-Length is never
 * buffered in full.
 */
export async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Did the client drop the upload (tab closed, navigation)? Node rejects the
 * body stream with "aborted"/ECONNRESET (Sentry TIMETRACK-2A); fetch-style
 * streams use AbortError. Anything else is a real bug and must reach Sentry.
 */
export function isAbortedUpload(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as Error & { code?: unknown }).code;
  return (
    err.message === "aborted" ||
    err.name === "AbortError" ||
    err.name === "ResponseAborted" ||
    code === "ECONNRESET" ||
    code === "ERR_STREAM_PREMATURE_CLOSE"
  );
}

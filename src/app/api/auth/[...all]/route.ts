import { toNextJsHandler } from "better-auth/next-js";
import { isAbortedUpload, readBodyWithLimit } from "@/lib/api/read-body";
import { authForHost } from "@/lib/auth";

/** Sign-in, sign-up and organization settings are a few KB at most. */
const MAX_BODY_BYTES = 64 * 1024;

// Multibrand: TimeWren-hosts får deres egen auth-instans (baseURL, RP ID,
// cookies), når MULTIBRAND_ENABLED=1 og TIMEWREN_APP_ENABLED=1. Ellers er det
// altid standardinstansen, som før.
const handler = toNextJsHandler((req: Request) =>
  authForHost(req.headers.get("host")).handler(req),
);

export const GET = async (req: Request) => {
  try {
    return await handler.GET(req);
  } catch (error) {
    console.error("[Auth GET] Error:", error);
    throw error;
  }
};

export const POST = async (req: Request) => {
  try {
    if (!req.body) return await handler.POST(req);
    const tooLarge = Number(req.headers.get("content-length")) > MAX_BODY_BYTES;
    let body: string | null;
    try {
      body = tooLarge ? null : await readBodyWithLimit(req, MAX_BODY_BYTES);
    } catch (error) {
      // The client dropped the upload: nobody is listening for the answer.
      if (isAbortedUpload(error)) return new Response(null, { status: 400 });
      throw error;
    }
    if (body === null) {
      return Response.json(
        { code: "REQUEST_TOO_LARGE", message: "Request too large" },
        { status: 413 },
      );
    }
    return await handler.POST(
      new Request(req.url, {
        method: req.method,
        headers: req.headers,
        // Bytes, not text: a string would add a Content-Type to an empty POST,
        // which the auth handler then refuses.
        body: Buffer.from(body),
        signal: req.signal,
      }),
    );
  } catch (error) {
    console.error("[Auth POST] Error:", error);
    throw error;
  }
};

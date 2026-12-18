import { isIP } from "node:net";
import type { AuthContext } from "better-auth";
import { captcha } from "better-auth/plugins";
import { Address6 } from "ip-address";
import {
  getClientIp,
  ipRateLimitKey,
  rateLimiter,
} from "@/lib/utils/rate-limiter";
import { turnstileSiteKey } from "./turnstile";

const endpoints = ["/sign-up/email", "/sign-in/magic-link"];

function buckets(address: string) {
  let ip = address;
  if (isIP(ip) === 6) {
    const v6 = new Address6(ip);
    const canonical = v6.canonicalForm();
    if (!canonical.startsWith("0000:0000:0000:0000:0000:ffff:")) {
      return {
        ip: canonical,
        network: canonical.split(":").slice(0, 4).join(":"),
      };
    }
    ip = v6.to4().correctForm();
  }
  if (isIP(ip) !== 4) return { ip: "unknown", network: "unknown" };
  return { ip, network: ip.split(".").slice(0, 3).join(".") };
}

export async function checkSignupLimit(headers: Headers) {
  const { ip, network } = buckets(getClientIp(headers));
  const individual = await rateLimiter.check(
    ipRateLimitKey(ip, "signup"),
    "signup",
  );
  return individual.allowed
    ? await rateLimiter.checkLimit(`signup-network:${network}`, {
        maxRequests: 15,
        windowMs: 3600000,
      })
    : individual;
}

// Run before expo() maps expo-origin to Origin. Browser headers are not
// proof of identity: both signup limits apply even without them.
export const signupGuard = {
  id: "signup-guard",
  async onRequest(request: Request, ctx: AuthContext) {
    const path = new URL(request.url).pathname
      .replace(/\/{2,}/g, "/")
      .replace(/\/$/, "");
    if (
      request.method !== "POST" ||
      !endpoints.some((endpoint) => path === `/api/auth${endpoint}`)
    )
      return;
    const { headers } = request;
    // Charge all magic links in sendMagicLink so existing users can
    // still log in when the shared signup quota is exhausted.
    if (path === "/api/auth/sign-up/email") {
      const limit = await checkSignupLimit(headers);
      if (!limit.allowed)
        return {
          response: Response.json(
            { code: "TOO_MANY_REQUESTS", message: "Too many signup attempts" },
            {
              status: 429,
              headers: {
                "Retry-After": String(Math.ceil(limit.resetIn / 1000)),
              },
            },
          ),
        };
    }
    if (
      !turnstileSiteKey() ||
      !(
        headers.has("origin") ||
        headers.has("sec-fetch-site") ||
        headers.has("x-captcha-response")
      )
    )
      return;
    return captcha({
      provider: "cloudflare-turnstile",
      secretKey: process.env.TURNSTILE_SECRET_KEY?.trim() ?? "",
      endpoints,
    }).onRequest(request, ctx);
  },
};

import { NextResponse } from "next/server";
import { authBrandForHost, isPhoneAuthAvailable } from "@/lib/auth/host-auth";
import { oauthAvailability } from "@/lib/auth/social-providers";
import { isMailAvailable } from "@/lib/email/transport";

export const dynamic = "force-dynamic";

/**
 * Returns which authentication providers are available.
 * This helps the frontend show only the auth methods that are configured.
 *
 * OAuth følger hostens brand (samme valg som /api/auth): TimeWren-hosts viser
 * kun udbydere med en TimeWren-klient (TIMEWREN_GOOGLE_CLIENT_ID osv.).
 */
export async function GET(req: Request) {
  const host = req.headers.get("host");
  const authBrand = authBrandForHost(host);
  const providers = {
    // OAuth providers
    ...oauthAvailability(authBrand),

    // Email/password is always enabled
    email: true,

    // Magic link is always enabled (uses Resend)
    magicLink: isMailAvailable(),

    // Phone/SMS requires MessageBird. Kun standardinstansen har SMS-login
    // (TimeWren-instansen er uden phoneNumber-pluginet).
    phone: isPhoneAuthAvailable(host),

    // Passkey is always available (browser-dependent)
    passkey: true,
  };

  return NextResponse.json(providers);
}

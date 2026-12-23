import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { authForHost } from "@/lib/auth";

// RFC 8414 authorization server metadata (#912). The issuer is
// {app}/api/auth, so clients look it up path-inserted at
// /.well-known/oauth-authorization-server/api/auth; the root URL is served
// too for clients that only try that. better-auth builds the document, from
// the auth instance of the request's host (TimeWren Cloud has its own).
export function GET(request: Request) {
  const auth = authForHost(request.headers.get("host"));
  return oauthProviderAuthServerMetadata(
    auth as unknown as Parameters<typeof oauthProviderAuthServerMetadata>[0],
    { headers: { "Access-Control-Allow-Origin": "*" } },
  )(request);
}

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    },
  });
}

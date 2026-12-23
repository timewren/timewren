import { type ApiSite, apiSiteForHost } from "@/lib/api/api-site";
import { SERVER_VERSION } from "@/lib/version/server-version";

/** Version 1 is the device-login / tRPC / SSE contract. */
export const SERVER_API_VERSION = 1;

export function serverDiscovery(site: ApiSite = apiSiteForHost()) {
  const origin = new URL(site.appUrl).origin;
  return {
    protocol: "timetrack",
    product: site.brand.name,
    serverVersion: SERVER_VERSION,
    apiVersion: { min: SERVER_API_VERSION, max: SERVER_API_VERSION },
    authMethods: ["device-login", "oauth"],
    urls: {
      deviceLogin: `${origin}/auth/device`,
      trpc: `${origin}/api/trpc`,
      stream: `${origin}/api/ext/stream`,
    },
    capabilities: {
      realtime:
        process.env.REALTIME_ENABLED === "true" && !!process.env.VALKEY_URL,
      electric: !!process.env.ELECTRIC_URL && !!process.env.ELECTRIC_SECRET,
      // Native APNs/FCM delivery is not available to self-hosted servers.
      push: false,
    },
  };
}

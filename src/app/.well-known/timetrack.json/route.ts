import { apiSiteForRequest } from "@/lib/api/api-site";
import { serverDiscovery } from "@/lib/server-discovery";

export const dynamic = "force-dynamic";

export function GET(request?: Request) {
  return Response.json(serverDiscovery(apiSiteForRequest(request)), {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });
}

import { NextResponse } from "next/server";
import { apiSiteForRequest } from "@/lib/api/api-site";
import { buildOpenApiSpec } from "@/lib/api/openapi";

export async function GET(request: Request) {
  return NextResponse.json(buildOpenApiSpec(apiSiteForRequest(request)), {
    headers: {
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

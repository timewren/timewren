import { NextResponse } from "next/server";
import { apiSiteForRequest } from "@/lib/api/api-site";

export async function GET(request: Request) {
  const { appUrl } = apiSiteForRequest(request);
  const catalog = {
    linkset: [
      {
        anchor: `${appUrl}/api/v1/`,
        "service-desc": [
          {
            href: `${appUrl}/api/v1/openapi.json`,
            type: "application/json",
          },
        ],
        "service-doc": [
          {
            href: `${appUrl}/api/v1/docs`,
            type: "text/html",
          },
        ],
        status: [
          {
            href: `${appUrl}/api/health`,
            type: "application/json",
          },
        ],
      },
    ],
  };

  return NextResponse.json(catalog, {
    headers: {
      "Content-Type": "application/linkset+json",
      "Cache-Control": "public, max-age=86400",
    },
  });
}

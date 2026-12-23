import { NextResponse } from "next/server";
import { apiSiteForRequest } from "@/lib/api/api-site";
import { reportOnlyCspFromEnv } from "@/lib/csp-report-only";
import {
  REPORT_ONLY_CSP_HEADER,
  SCALAR_API_REFERENCE_INTEGRITY,
  SCALAR_API_REFERENCE_SCRIPT,
} from "@/lib/security-headers";

export async function GET(request?: Request) {
  const { appUrl, brand } = apiSiteForRequest(request);

  const html = `<!DOCTYPE html>
<html>
<head>
  <title>${brand.name} API Docs</title>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body>
  <script
    id="api-reference"
    data-url="${appUrl}/api/v1/openapi.json"
    data-configuration='${JSON.stringify({
      theme: "kepler",
      layout: "modern",
      hideDownloadButton: false,
      metaData: {
        title: `${brand.name} API Docs`,
        description: `Public REST API for ${brand.name}`,
      },
    })}'
  ></script>
  <script
    src="${SCALAR_API_REFERENCE_SCRIPT}"
    integrity="${SCALAR_API_REFERENCE_INTEGRITY}"
    crossorigin="anonymous"
  ></script>
</body>
</html>`;

  return new NextResponse(html, {
    headers: {
      "Content-Type": "text/html",
      "Cache-Control": "public, max-age=3600",
      // Outside the middleware matcher; no nonce needed, the inline script
      // is empty and allowed by hash (#1121).
      [REPORT_ONLY_CSP_HEADER]: reportOnlyCspFromEnv({
        scalarApiReference: true,
      }),
    },
  });
}

import { NextResponse } from "next/server";
import { apiSiteForRequest } from "@/lib/api/api-site";
import {
  UI_EXTENSION_ID,
  UI_SERVER_CAPABILITY,
} from "@/lib/api/mcp-apps/ui-extension";
import { mcpResourceMetadataUrl, oauthIssuer } from "@/lib/auth/mcp-oauth";

export async function GET(request: Request) {
  const { appUrl, brand } = apiSiteForRequest(request);
  const baseUrl = appUrl.replace(/\/+$/, "");
  const apiKeyAuth = {
    type: "bearer",
    description: `A tk_live_ API key from Settings → API in the ${brand.name} dashboard.`,
  };
  const card = {
    serverInfo: {
      name: brand.id,
      title: brand.name,
      version: "1.0.0",
      description: `MCP server for Danish freelance time tracking, clients, prepaid hours (klippekort) and invoicing. Connect with OAuth (sign in to ${brand.name}) or a tk_live_ API key as Bearer token.`,
    },
    capabilities: {
      tools: true,
      // Overblik (timetrack://) og ui://-visninger til MCP Apps (#1357)
      resources: true,
      prompts: true,
      extensions: {
        [UI_EXTENSION_ID]: UI_SERVER_CAPABILITY,
      },
    },
    transport: {
      type: "streamable-http",
      url: `${baseUrl}/api/v1/mcp`,
    },
    authentication: {
      type: "oauth2",
      authorizationServer: oauthIssuer(baseUrl),
      protectedResourceMetadata: mcpResourceMetadataUrl(baseUrl),
      alternatives: [apiKeyAuth],
    },
    documentation: `${appUrl}/api/v1/docs`,
  };

  return NextResponse.json(card, {
    headers: {
      "Cache-Control": "public, max-age=86400",
    },
  });
}

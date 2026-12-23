import {
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
  PRIVAT_MAX_ACTIVE_CLIENTS,
} from "@/lib/billing/plan-gate";
import {
  BUSINESS_INCLUDED_SEATS,
  BUSINESS_SEAT_PRICE_MONTHLY,
  getMarketingUrl,
  PRIVAT_PRICE_MONTHLY,
  SUBSCRIPTION_PRICE_MONTHLY,
  TEAM_INCLUDED_SEATS,
  TEAM_SEAT_PRICE_MONTHLY,
} from "@/lib/config";

export function GET() {
  // Marketing-hosten (timetrack.dk) — IKKE app-hosten. Før host-splittet var
  // NEXT_PUBLIC_APP_URL begge dele; efter splittet pegede den på app.* og
  // gav forkerte URL'er til AI-crawlere.
  const baseUrl = getMarketingUrl();

  const body = `# TimeTrack (timetrack.dk)

TimeTrack is Danish time tracking for everyone: private individuals
(hobbies, studies, side projects, volunteering), freelancers, teams and
agencies, and companies. Freelancers get "klippekort" (prepaid hour packages
with automatic balance tracking) and invoicing via Billy and Dinero, plus
an e-conomic integration. Companies get check-in/out, holiday, absence, flex, overtime,
approvals and SSO (Microsoft Entra). Plans: Gratis (0 DKK, up to ${FREE_MAX_SEATS} users,
${FREE_MAX_ACTIVE_CLIENTS} clients), Privat ${PRIVAT_PRICE_MONTHLY} DKK/month (1 user, up to ${PRIVAT_MAX_ACTIVE_CLIENTS} active clients), Selvstændig ${SUBSCRIPTION_PRICE_MONTHLY} DKK/month (unlimited clients), Team ${TEAM_SEAT_PRICE_MONTHLY} DKK/user/month (minimum ${TEAM_INCLUDED_SEATS} users),
Virksomhed ${BUSINESS_SEAT_PRICE_MONTHLY} DKK/user/month (minimum ${BUSINESS_INCLUDED_SEATS} users), all excl. VAT. No setup fee. Web, browser extension and
desktop are included in every plan. Native apps for iPhone/iPad (App Store) and
Android (Google Play) are included too; see /download.
See ${baseUrl}/pricing for current prices.

## Primary URLs

- ${baseUrl}/
- ${baseUrl}/pricing
- ${baseUrl}/features
- ${baseUrl}/faq
- ${baseUrl}/vaerktoejer
- ${baseUrl}/skabeloner
- ${baseUrl}/contact

## Audience pages (Danish)

- ${baseUrl}/privat
- ${baseUrl}/selvstaendig
- ${baseUrl}/teams-og-bureauer
- ${baseUrl}/virksomheder

## Topic pages (Danish)

- ${baseUrl}/timeregistrering
- ${baseUrl}/tidsregistrering
- ${baseUrl}/tidsregistrering-software
- ${baseUrl}/timeregistrering-til-faktura
- ${baseUrl}/faktura-ud-fra-timer
- ${baseUrl}/klippekort
- ${baseUrl}/timeregistrering-freelancer
- ${baseUrl}/timeregistrering-konsulent

## Industry pages (Danish)

- ${baseUrl}/timeregistrering-fotograf
- ${baseUrl}/timeregistrering-udvikler
- ${baseUrl}/timeregistrering-konsulent
- ${baseUrl}/timeregistrering-designer
- ${baseUrl}/timeregistrering-oversaetter
- ${baseUrl}/timeregistrering-advokat
- ${baseUrl}/timeregistrering-revisor
- ${baseUrl}/timeregistrering-haandvaerker
- ${baseUrl}/tidsregistrering-lovkrav (Danish legal requirement to record employees' working time since 1 July 2024, with sources)

## Free tools

- ${baseUrl}/freelance-health-check (business health quiz, score 0-100)
- ${baseUrl}/timepris-beregner (hourly rate calculator)
- ${baseUrl}/klippekort-prisberegner (prepaid package pricing calculator)
- ${baseUrl}/team-prisberegner (TimeTrack price for a team by number of users)
- ${baseUrl}/ufaktureret-tid-beregner (unbilled time cost calculator)
- ${baseUrl}/moms-beregner (Danish VAT calculator)
- ${baseUrl}/minutter-til-timer (minutes to decimal hours converter with table)
- ${baseUrl}/daekningsgrad-beregner (contribution margin calculator)
- ${baseUrl}/belaegningsgrad-beregner (billable utilization calculator)
- ${baseUrl}/timepris-haandvaerker (tradesperson hourly rate calculator: electrician, carpenter, plumber)
- ${baseUrl}/timeloen-beregner (monthly salary to hourly wage converter)
- ${baseUrl}/skabeloner (downloadable templates: timesheet, invoice, quote)

## Integrations

- ${baseUrl}/billy
- ${baseUrl}/dinero
- ${baseUrl}/e-conomic
- ${baseUrl}/integrations/zapier
- ${baseUrl}/integrations/make
- ${baseUrl}/integrations/n8n
- ${baseUrl}/integrations/ai (AI assistant access via MCP)
- ${baseUrl}/integrations/mcp (step-by-step MCP setup per client, in Danish)

## For AI agents

TimeTrack has first-class agent access:

- MCP endpoint (Model Context Protocol, streamable HTTP):
  https://app.timetrack.dk/api/v1/mcp. Authenticate with OAuth or an API
  key (Bearer token). Tools: whoami, list/create clients, list/create/update
  time entries, unbilled summary, invoices (list, create from time
  entries, send).
- REST API v1 with OpenAPI spec: see ${baseUrl}/developers
- API keys are created by owners/admins under Settings → API, with
  scopes that are enforced per MCP tool (a read-only key cannot write).
- claude.ai and ChatGPT custom connectors sign in with OAuth (PKCE,
  dynamic client registration): add the endpoint URL and log in. OAuth
  connections require a paid plan. Claude Code, Codex, Claude Desktop (via
  mcp-remote) and other clients that send an API key header also work.
- Setup guide: ${baseUrl}/integrations/ai

## Comparisons (Danish)

- ${baseUrl}/kundeskab-alternativ
- ${baseUrl}/effihub-alternativ
- ${baseUrl}/timeops-alternativ
- ${baseUrl}/toggl-alternativ
- ${baseUrl}/clockify-alternativ
- ${baseUrl}/harvest-alternativ
- ${baseUrl}/hourtick-alternativ
- ${baseUrl}/timely-alternativ
- ${baseUrl}/skift-fra-toggl
- ${baseUrl}/skift-fra-timeops

## Legal

- ${baseUrl}/privacy
- ${baseUrl}/terms
- ${baseUrl}/cookies
- ${baseUrl}/gdpr

## Sitemap

- ${baseUrl}/sitemap.xml
`;

  return new Response(body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}

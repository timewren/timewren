# MCP-serveren: distribution og juridisk tekst

Status december 2026 (#912). Serveren, OAuth og guiden (`/integrations/mcp`) er bygget. Det herunder kræver Mads' konti eller godkendelse, og intet af det er sendt ind.

## MCP Registry

Navnet følger domænet og kræver en DNS-post på `timetrack.dk`, som `mcp-publisher login dns` fortæller om. Derefter `mcp-publisher publish` med denne `server.json`:

```json
{
  "$schema": "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  "name": "dk.timetrack/timetrack",
  "title": "TimeTrack",
  "description": "Time tracking, prepaid hours (klippekort) and invoicing for Danish freelancers.",
  "version": "1.0.0",
  "websiteUrl": "https://timetrack.dk/integrations/mcp",
  "remotes": [
    { "type": "streamable-http", "url": "https://app.timetrack.dk/api/v1/mcp" }
  ]
}
```

## Katalogerne hos Anthropic og OpenAI

Begge gennemgår serveren og beder typisk om en testkonto, privatlivspolitik og supportadresse. Før indsendelse: forbind en testkonto fra claude.ai og fra ChatGPT, og prøv et læse- og et skriveværktøj. Flowet er testet automatisk med deres redirect-adresser, men ikke fra deres egne produkter.

## Forslag til privatlivspolitik og databehandleraftale

Afventer Mads' godkendelse og er ikke sat ind på siderne.

> **AI-apps, du selv forbinder.** Du kan forbinde en AI-app, fx Claude eller ChatGPT, til din konto. Appen får kun de rettigheder, du godkender. De oplysninger, den henter, også om dine kunder, sendes til den udbyder, du har valgt, og behandles efter din egen aftale med udbyderen. Udbyderen er ikke underdatabehandler for TimeTrack. Vi gemmer, hvilken app der ændrede noget, hvornår og hvor mange poster, men ikke samtalen. Du kan afbryde forbindelsen når som helst under Indstillinger, Integrationer.

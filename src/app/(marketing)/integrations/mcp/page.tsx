import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { mk } from "@/components/marketing/mk";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";

// Trin for trin pr. program (#912). /integrations/ai fortæller, hvad du kan
// bruge det til; denne side er opsætningen. Trinene følger programmernes egen
// dokumentation, december 2026.
const TITLE = "Forbind TimeTrack til Claude, ChatGPT og andre";
const DESCRIPTION =
  "Trin for trin: forbind TimeTrack til Claude, ChatGPT, Gemini CLI, Cursor, VS Code, Claude Code, OpenAI's API og n8n med login eller API-nøgle.";

export const metadata: Metadata = {
  title: { absolute: `${TITLE} | TimeTrack` },
  description: DESCRIPTION,
  alternates: { canonical: "/integrations/mcp" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/integrations/mcp",
    type: "website",
  },
};

const MCP_URL = "https://app.timetrack.dk/api/v1/mcp";

type Guide = {
  id: string;
  name: string;
  login: "Login" | "API-nøgle";
  steps: ReactNode[];
  code?: string;
  after?: ReactNode;
};

const APPROVE =
  "Log ind i TimeTrack, vælg organisation, se rettighederne igennem, og godkend.";

const GUIDES: Guide[] = [
  {
    id: "claude",
    name: "Claude på nettet, computeren og telefonen",
    login: "Login",
    steps: [
      <>
        Åbn siden <b>Connectors</b> i Claude, og vælg <b>Add</b> og derefter{" "}
        <b>Add custom connector</b>.
      </>,
      <>
        Indsæt adressen ovenfor, og tryk <b>Continue</b>. Behold <b>OAuth</b>{" "}
        som loginmetode, og tryk <b>Add</b>.
      </>,
      <>
        Tryk <b>Connect</b>. {APPROVE}
      </>,
    ],
    after:
      "På Team og Enterprise skal en ejer tilføje forbindelsen under Organization settings først. Derefter logger hver medarbejder ind med sin egen TimeTrack-konto.",
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    login: "Login",
    steps: [
      <>
        Åbn <b>chatgpt.com/plugins</b> i en browser. Tryk på plusset, og vælg{" "}
        <b>Add custom MCP server</b>.
      </>,
      <>
        Skriv &ldquo;TimeTrack&rdquo; som navn, indsæt adressen under{" "}
        <b>Server URL</b>, og vælg <b>OAuth</b>.
      </>,
      <>
        Læs advarslen, og tryk <b>Create as a plugin</b>. {APPROVE}
      </>,
      <>
        Installér den, og skriv <b>@TimeTrack</b> i en samtale for at bruge den.
      </>,
    ],
    after:
      "Bruger du ChatGPT gennem dit arbejde, kan en administrator have slået egne servere fra.",
  },
  {
    id: "claude-code",
    name: "Claude Code",
    login: "Login",
    steps: [
      "Kør kommandoen herunder i din terminal.",
      <>
        Skriv <b>/mcp</b> i Claude Code, vælg timetrack, og log ind i browseren.
      </>,
    ],
    code: `claude mcp add --transport http timetrack ${MCP_URL}`,
  },
  {
    id: "cursor",
    name: "Cursor",
    login: "Login",
    steps: [
      <>
        Læg dette i <b>~/.cursor/mcp.json</b>, eller i <b>.cursor/mcp.json</b> i
        et projekt.
      </>,
      `Åbn MCP-indstillingerne, og log ind på timetrack. ${APPROVE}`,
    ],
    code: `{
  "mcpServers": {
    "timetrack": { "url": "${MCP_URL}" }
  }
}`,
  },
  {
    id: "vscode",
    name: "VS Code med Copilot",
    login: "Login",
    steps: [
      <>
        Åbn kommandopaletten, kør <b>MCP: Add Server</b>, og vælg <b>HTTP</b>.
      </>,
      "Indsæt adressen, og kald serveren timetrack.",
      `Start serveren. ${APPROVE}`,
    ],
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    login: "Login",
    steps: [
      <>
        Læg dette i <b>~/.gemini/settings.json</b>.
      </>,
      <>
        Start Gemini CLI, og skriv <b>/mcp auth timetrack</b>. {APPROVE}
      </>,
    ],
    code: `{
  "mcpServers": {
    "timetrack": { "httpUrl": "${MCP_URL}" }
  }
}`,
  },
  {
    id: "openai-api",
    name: "OpenAI Responses API og Agents SDK",
    login: "API-nøgle",
    steps: [
      "Opret en API-nøgle i TimeTrack med de rettigheder, dit program skal bruge.",
      <>
        Send nøglen i feltet <b>authorization</b> ved hvert kald. OpenAI gemmer
        den ikke. I Agents SDK bruger du de samme felter i <b>HostedMCPTool</b>.
      </>,
    ],
    code: `import os
from openai import OpenAI

response = OpenAI().responses.create(
    model="din-model",
    tools=[{
        "type": "mcp",
        "server_label": "timetrack",
        "server_url": "${MCP_URL}",
        "authorization": os.environ["TIMETRACK_API_KEY"],
        "require_approval": "always",
    }],
    input="Hvor mange timer er der tilbage på Bageriets klippekort?",
)`,
    after:
      "Med require_approval sat til always spørger OpenAI, før et værktøj bliver kaldt. Behold det, når nøglen må oprette eller sende noget.",
  },
  {
    id: "n8n",
    name: "n8n",
    login: "API-nøgle",
    steps: [
      <>
        Sæt noden <b>MCP Client Tool</b> på din AI Agent, og indsæt adressen som
        endpoint.
      </>,
      <>
        Vælg <b>Bearer Auth</b>, og indsæt din API-nøgle fra TimeTrack.
      </>,
      <>
        Vælg under <b>Tools to Include</b> kun de værktøjer, dit flow skal
        bruge.
      </>,
    ],
  },
];

const PROMPTS = [
  "Hvor mange timer er der tilbage på Bageriets klippekort?",
  "Start timeren på hjemmesiden til Novafilm.",
  "Lav min timeseddel for denne uge, og vis mig hullerne.",
  "Hvad mangler jeg at fakturere? Lav en kladde til den største kunde.",
];

const FAQ = [
  {
    question: "Kan assistenten sende en faktura uden at spørge?",
    answer:
      "Værktøjer, der sender, sletter eller markerer som betalt, er mærket, så programmet kan bede om dit ja først. Om det spørger hver gang, bestemmer du i programmets egne indstillinger. Vil du være helt sikker, så giv kun læseadgang til fakturaer.",
  },
  {
    question: "Hvordan afbryder jeg forbindelsen?",
    answer:
      "Gå til Indstillinger → Integrationer → Forbundne AI-apps, og tryk Afbryd. Adgangen stopper med det samme. Samme sted kan du se, hvad dine AI-apps har ændret de seneste 30 dage.",
  },
  {
    question: "Hvor ender mine data?",
    answer:
      "Det, assistenten slår op, bliver sendt til den udbyder, du selv har valgt, fx Anthropic, OpenAI eller Google, og behandles efter din aftale med dem. Det gælder også oplysninger om dine kunder. TimeTrack sender kun det, assistenten beder om, og kun inden for de rettigheder, du har godkendt.",
  },
  {
    question: "Hvilken plan skal jeg have?",
    answer:
      "Forbindelse med login kræver en betalt plan eller en aktiv prøveperiode. Med en API-nøgle kan du forbinde på alle planer.",
  },
];

export default function McpGuidePage() {
  return (
    <SEOPageLayout
      badge="Opsætning"
      title={TITLE}
      subtitle="Når TimeTrack er forbundet, kan du registrere tid, styre timeren og slå klippekort op fra en samtale. De fleste programmer forbinder du ved at logge ind."
      jsonLd={{
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: FAQ.map((f) => ({
          "@type": "Question",
          name: f.question,
          acceptedAnswer: { "@type": "Answer", text: f.answer },
        })),
      }}
      faqItems={FAQ.map((f) => ({
        question: f.question,
        answer: <p>{f.answer}</p>,
      }))}
      relatedLinks={[
        {
          href: "/integrations/ai",
          title: "Det kan du bruge det til",
          description: "Eksempler på, hvad du kan bede din assistent om.",
        },
        {
          href: "/developers",
          title: "API-dokumentation",
          description: "REST API med OpenAPI til dine egne programmer.",
        },
        {
          href: "/tillid",
          title: "Tillid og data",
          description: "Hvor dine data ligger, og hvem der behandler dem.",
        },
      ]}
    >
      <section className={mk.section}>
        <div className={mk.wrap}>
          <h2 className={mk.h2}>Adressen er den samme alle steder</h2>
          <pre className={`${mk.card} mt-6 overflow-x-auto p-5 text-base`}>
            {MCP_URL}
          </pre>
          <p className={`${mk.body} mt-6 max-w-2xl`}>
            Vælg dit program herunder. Knapperne står på engelsk, fordi
            programmerne gør det.
          </p>
          <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
            {GUIDES.map((g) => (
              <li key={g.id}>
                <a className={mk.link} href={`#${g.id}`}>
                  {g.name}
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {GUIDES.map((g) => (
        <section key={g.id} id={g.id} className={mk.section}>
          <div
            className={`${mk.wrap} grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-16`}
          >
            <div>
              <h2 className={mk.h3}>{g.name}</h2>
              <p className={`${mk.fine} mt-1`}>
                {g.login === "Login"
                  ? "Forbindes med login"
                  : "Forbindes med API-nøgle"}
              </p>
            </div>
            <div className="min-w-0">
              <ol className={`${mk.body} list-decimal space-y-3 pl-5`}>
                {g.steps.map((step, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: faste trin i fast rækkefølge
                  <li key={i}>{step}</li>
                ))}
              </ol>
              {g.code && (
                <pre
                  className={`${mk.card} mt-5 overflow-x-auto p-5 text-sm leading-relaxed`}
                >
                  {g.code}
                </pre>
              )}
              {g.after && <p className={`${mk.fine} mt-5`}>{g.after}</p>}
            </div>
          </div>
        </section>
      ))}

      <section className={mk.section}>
        <div className={mk.wrap}>
          <h2 className={mk.h2}>Prøv det</h2>
          <ul className={`${mk.body} mt-6 space-y-3`}>
            {PROMPTS.map((p) => (
              <li key={p}>&ldquo;{p}&rdquo;</li>
            ))}
          </ul>
          <p className={`${mk.body} mt-8 max-w-2xl`}>
            Bruger du et andet program, der kan tilføje en MCP-server, virker
            samme adresse. Kan det ikke logge ind, så opret en API-nøgle under
            Indstillinger, API, og send den som Bearer-token. Se også{" "}
            <Link className={mk.link} href="/developers">
              API-dokumentationen
            </Link>
            .
          </p>
        </div>
      </section>
    </SEOPageLayout>
  );
}

/**
 * Danish titles and descriptions for the MCP tools. Users with Danish as their
 * language see the title in their AI app, and the Danish summary in front of the
 * English description helps the model match Danish requests ("klippekort",
 * "kladde") to the right tool. The English text stays the full reference.
 */
export const DANISH_TOOL_TEXTS: Record<
  string,
  { title: string; description: string }
> = {
  whoami: {
    title: "Hvem er jeg",
    description: "Konto, organisation, valuta, tidszone og dagens dato.",
  },
  list_clients: {
    title: "Vis kunder",
    description: "Kundelisten med timepris.",
  },
  get_client: { title: "Vis kunde", description: "Én kunde." },
  create_client: { title: "Opret kunde", description: "Opret en ny kunde." },
  list_projects: {
    title: "Vis projekter",
    description: "Projekter med kunde og gældende timepris.",
  },
  create_project: {
    title: "Opret projekt",
    description: "Opret et projekt på en kunde.",
  },
  update_project: {
    title: "Ret projekt",
    description:
      "Ret navn, sats, budget, datoer, betalingsfrist, fakturatekst eller status på et projekt.",
  },
  find: {
    title: "Find kunde eller projekt",
    description:
      'Find en kunde eller et projekt ud fra navnet, også når kun en del er nævnt, fx "Bageriet".',
  },
  list_time_entries: {
    title: "Vis tidsposter",
    description: "Registreret tid, nyeste først.",
  },
  create_time_entry: {
    title: "Registrér tid",
    description: "Opret én tidspost på en kunde eller et projekt.",
  },
  create_time_entries: {
    title: "Registrér flere tidsposter",
    description: "Opret op til 50 tidsposter på én gang, fx en hel uge.",
  },
  update_time_entry: {
    title: "Ret tidspost",
    description:
      "Ret timer, dato, tekst, kunde eller klippekort på en tidspost.",
  },
  delete_time_entry: {
    title: "Slet tidspost",
    description: "Slet en tidspost permanent. Spørg brugeren først.",
  },
  list_activity_types: {
    title: "Vis aktivitetstyper",
    description: "Kontoens aktivitetstyper, fx bogføring og møder.",
  },
  week_timesheet: {
    title: "Ugens timeseddel",
    description: "Brugerens egen tid for én uge, dag for dag.",
  },
  timer_status: {
    title: "Timerens status",
    description: "Kører timeren, hvor længe og på hvad?",
  },
  start_timer: {
    title: "Start timer",
    description: "Start timeren på en kunde eller et projekt.",
  },
  stop_timer: {
    title: "Stop timer og gem",
    description: "Stop timeren og gem tiden som en tidspost.",
  },
  pause_timer: {
    title: "Sæt timer på pause",
    description: "Sæt timeren på pause uden at gemme tiden.",
  },
  resume_timer: {
    title: "Genoptag timer",
    description: "Fortsæt en timer, der er på pause.",
  },
  switch_timer: {
    title: "Skift timer",
    description: "Gem den nuværende tid, og start timeren på noget andet.",
  },
  list_prepaid_packages: {
    title: "Vis klippekort",
    description: "Klippekort med købte, brugte og resterende timer.",
  },
  klippekort_status: {
    title: "Klippekortstatus",
    description: "Hvor mange timer er der tilbage på kundernes klippekort?",
  },
  klippekort_usage: {
    title: "Klippekortets forbrug og prognose",
    description:
      "Hvad er et klippekort brugt på, og hvornår forventes det at løbe tør?",
  },
  create_prepaid_package: {
    title: "Opret klippekort",
    description: "Opret et klippekort til en kunde. Der laves ingen faktura.",
  },
  top_up_prepaid_package: {
    title: "Fyld klippekort op",
    description: "Læg flere timer på et klippekort. Der laves ingen faktura.",
  },
  unbilled_summary: {
    title: "Ufaktureret tid",
    description: "Timer og beløb, der mangler at blive faktureret, pr. kunde.",
  },
  period_report: {
    title: "Periodens rapport",
    description: "Timer og omsætning for en periode pr. kunde eller projekt.",
  },
  export_time_report: {
    title: "Eksportér tidsrapport (CSV)",
    description: "Periodens tidsposter som CSV.",
  },
  list_invoices: {
    title: "Vis fakturaer",
    description: "Fakturaer, nyeste først.",
  },
  get_invoice: {
    title: "Vis faktura",
    description: "Én faktura med linjer, status og datoer.",
  },
  preview_invoice: {
    title: "Forhåndsvis faktura",
    description: "Se linjer og beløb, før der oprettes en faktura.",
  },
  invoice_from_time_entries: {
    title: "Fakturér registreret tid",
    description: "Lav en fakturakladde ud fra kundens ufakturerede tid.",
  },
  create_invoice: {
    title: "Opret fakturakladde",
    description:
      "Opret en kladde med egne linjer, fx fast pris eller klippekort.",
  },
  add_invoice_line: {
    title: "Tilføj fakturalinje",
    description:
      "Tilføj en linje til en fakturakladde. Forfaldsdatoen ændres ikke.",
  },
  remove_invoice_line: {
    title: "Fjern fakturalinje",
    description:
      "Fjern en linje fra en fakturakladde. Forfaldsdatoen ændres ikke. Spørg brugeren først.",
  },
  set_missing_prices: {
    title: "Angiv manglende priser",
    description:
      "Angiv prisen på fakturalinjer uden timepris, eller bekræft, at tiden er gratis. Spørg brugeren først.",
  },
  send_invoice: {
    title: "Send faktura",
    description: "Send fakturaen til kunden på mail. Spørg brugeren først.",
  },
  mark_invoice_paid: {
    title: "Markér faktura som betalt",
    description: "Registrér, at en faktura er betalt. Kan ikke fortrydes.",
  },
  list_tasks: { title: "Vis opgaver", description: "Opgaver, nyeste først." },
  create_task: { title: "Opret opgave", description: "Opret en opgave." },
  update_task: {
    title: "Ret opgave",
    description: "Ret status, frist, prioritet eller tekst på en opgave.",
  },
  complete_task: {
    title: "Afslut opgave",
    description: "Markér en opgave som færdig.",
  },
  delete_task: {
    title: "Slet opgave",
    description:
      "Slet en opgave og dens delopgaver permanent. Spørg brugeren først.",
  },
};

/** Danish title and a Danish summary first, when the user's language is Danish */
export function localizeTools(
  server: {
    // biome-ignore lint/suspicious/noExplicitAny: McpServer.registerTool is heavily generic
    registerTool: (...args: any[]) => unknown;
  },
  locale: string | undefined,
): void {
  if (locale !== "da") return;
  const register = server.registerTool.bind(server);
  server.registerTool = (
    name: string,
    config: { title?: string; description?: string },
    cb: unknown,
  ) => {
    const text = DANISH_TOOL_TEXTS[name];
    return register(
      name,
      text
        ? {
            ...config,
            title: text.title,
            description: `${text.description}\n\n${config.description ?? ""}`,
          }
        : config,
      cb,
    );
  };
}

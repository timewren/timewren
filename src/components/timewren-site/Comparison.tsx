import type de from "@/i18n/timewren-site/pages/de.json";
import type en from "@/i18n/timewren-site/pages/en.json";
import ui from "@/i18n/timewren-site/pages/ui.json";
import { LANDING_KEYS, type LandingPage } from "@/lib/brands/timewren-site";

const providers = {
  toggl: {
    name: "Toggl Track",
    selfHostingConfirmed: false,
    openSourceConfirmed: false,
    sources: [
      "https://docs.toggl.com/eu-data-hosting-in-toggl",
      "https://toggl.com/legal/security-policy",
      "https://support.toggl.com/en-us/article/track-end-user-guide-pcn5n4/",
    ],
  },
  clockify: {
    name: "Clockify",
    selfHostingConfirmed: false,
    openSourceConfirmed: false,
    sources: [
      "https://cake.com/terms.html",
      "https://clockify.me/help/getting-started/data-regions",
      "https://clockify.me/",
    ],
  },
  harvest: {
    name: "Harvest",
    selfHostingConfirmed: false,
    openSourceConfirmed: false,
    sources: [
      "https://www.getharvest.com/terms-of-service",
      "https://trust.getharvest.com/controls",
      "https://www.getharvest.com/features/invoicing-and-payments",
    ],
  },
  kimai: {
    name: "Kimai",
    selfHostingConfirmed: true,
    openSourceConfirmed: true,
    sources: [
      "https://www.kimai.org/en/about.html",
      "https://www.kimai.org/en/",
    ],
  },
  solidtime: {
    name: "solidtime",
    selfHostingConfirmed: true,
    openSourceConfirmed: true,
    sources: [
      "https://www.solidtime.io/terms",
      "https://www.solidtime.io/subprocessors",
      "https://www.solidtime.io/",
    ],
  },
};

type Articles = typeof en & typeof de;
type FocusKey = {
  [P in keyof Articles]: Articles[P] extends { focus: string[] }
    ? (typeof LANDING_KEYS)[P]
    : never;
}[keyof Articles];

const productSources = {
  hubstaff: [
    "Hubstaff",
    "https://hubstaff.com/android-time-tracking-app-with-gps",
  ],
  timely: [
    "Timely",
    "https://www.timely.com/help/handbook/classic/memory-101/",
  ],
  freshbooks: ["FreshBooks", "https://www.freshbooks.com/pricing"],
  timecamp: ["TimeCamp", "https://help.timecamp.com/help/keywords"],
  jibble: ["Jibble", "https://www.jibble.io/qr-code-attendance"],
  paymo: ["Paymo", "https://www.paymoapp.com/pricing/"],
  everhour: ["Everhour", "https://www.everhour.com/extensions"],
  tmetric: ["TMetric", "https://tmetric.com/features"],
  rescuetime: [
    "RescueTime",
    "https://quickstart.rescuetime.com/guide-timesheets.html",
  ],
  toggl: ["Toggl Track", "https://toggl.com/features"],
  clockify: ["Clockify", "https://clockify.me/time-clock-app"],
  harvest: [
    "Harvest",
    "https://www.getharvest.com/features/invoicing-and-payments",
  ],
  kimai: ["Kimai", "https://www.kimai.org/en/about.html"],
} as const satisfies Record<FocusKey, readonly [string, string]> &
  Record<string, readonly [string, string]>;
const readingLists = {
  togglVsClockify: ["toggl", "clockify"],
  harvestVsToggl: ["harvest", "toggl"],
  clockifyVsHarvest: ["clockify", "harvest"],
  bestEurope: ["toggl", "clockify", "harvest", "kimai", "timely"],
} as const;

function hasKey<T extends object>(
  map: T,
  key: string,
): key is keyof T & string {
  return Object.hasOwn(map, key);
}

export function Comparison({
  focus,
  locale,
  page,
}: {
  focus?: string[];
  locale: keyof typeof ui;
  page: LandingPage;
}) {
  const key = LANDING_KEYS[page];
  const copy = ui[locale];
  if (hasKey(readingLists, key)) {
    const list = readingLists[key];
    return (
      <div className="provider">
        <p>
          {copy.checked}. {copy.sources}:{" "}
          {list.map((id) => (
            <a key={id} href={productSources[id][1]}>
              {productSources[id][0]}
            </a>
          ))}
        </p>
      </div>
    );
  }
  let rows: string[],
    ours: string[],
    theirs: string[],
    name: string,
    sources: string[];
  let unknown = true;
  if (focus && locale !== "es" && hasKey(productSources, key)) {
    const workflow = ui[locale];
    const [product, url] = productSources[key];
    name = product;
    sources = [url];
    rows = workflow.focusRows;
    ours = workflow.focus;
    theirs = [...focus, "–", "–"];
  } else if (hasKey(providers, key)) {
    const provider = providers[key];
    name = provider.name;
    sources = provider.sources;
    rows = copy.rows;
    ours = [copy.country, copy.data, copy.yes, "AGPL-3.0"];
    theirs = [
      ...copy.regions[key],
      provider.selfHostingConfirmed ? copy.yes : "–",
      provider.openSourceConfirmed ? copy.yes : "–",
    ];
    unknown = !provider.selfHostingConfirmed || !provider.openSourceConfirmed;
  } else return null;
  return (
    <div className="provider">
      <table className="compare">
        <caption>TimeWren / {name}</caption>
        <thead>
          <tr>
            <td />
            <th scope="col">TimeWren</th>
            <th scope="col">{name}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row}>
              <th scope="row">{row}</th>
              <td>{ours[i]}</td>
              <td>{theirs[i]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        {copy.checked}. {unknown && copy.unknown}
      </p>
      <p>
        {copy.sources}:{" "}
        {sources.map((url, i) => (
          <a key={url} href={url}>
            {new URL(url).hostname.replace(/^www\./, "")} [{i + 1}]
          </a>
        ))}
      </p>
    </div>
  );
}

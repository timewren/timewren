// @vitest-environment happy-dom
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opsigelsen spørger om årsag før bekræftelse og viser Gratis og pause som
 * alternativer (#1292).
 */

const mocks = vi.hoisted(() => ({
  pause: vi.fn(),
  preview: {} as Record<string, unknown>,
}));

vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useTranslations: () => (key: string, values?: { date?: string }) =>
    /^(plan|seats|free|unpaid|reactivate)/.test(key)
      ? `${key} ${JSON.stringify(values ?? {})}`
      : key,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    subscription: {
      cancellationPreview: { useQuery: () => mocks.preview },
      requestPause: {
        useMutation: () => ({
          mutate: mocks.pause,
          isPending: false,
          variables: undefined,
        }),
      },
    },
  },
}));

import { CancelSubscriptionModal } from "../CancelSubscriptionModal";
import { ReactivationSeats, reactivationSeatState } from "../ReactivationSeats";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  mocks.pause.mockReset();
  mocks.preview = { data: null, isPending: false, isError: false };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

const button = (text: string) => {
  const b = [...document.querySelectorAll("button")].find(
    (el) => el.textContent?.trim() === text,
  );
  if (!b) throw new Error(`button ${text} not found`);
  return b as HTMLButtonElement;
};

function render(
  pauseAvailable: boolean,
  onConfirm = vi.fn(),
  organizationId = "org-a",
  invoiceUnpaid = false,
) {
  act(() =>
    root.render(
      <CancelSubscriptionModal
        organizationId={organizationId}
        isOpen
        onClose={() => {}}
        pauseAvailable={pauseAvailable}
        invoiceUnpaid={invoiceUnpaid}
        isPending={false}
        formatDate={(date) => date.toISOString().slice(0, 10)}
        onConfirm={onConfirm}
      />,
    ),
  );
  return onConfirm;
}

function typeFeedback(value: string) {
  const area = document.querySelector("textarea") as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  act(() => {
    setter?.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("opsigelse med årsag", () => {
  it("Fortsæt kræver en årsag; årsag og trimmet fritekst sendes ved bekræftelse", () => {
    const onConfirm = render(true);
    expect(button("next").disabled).toBe(true);

    const radio = document.querySelector(
      'input[value="missing_features"]',
    ) as HTMLInputElement;
    act(() => radio.click());
    typeFeedback("  Mangler API  ");
    expect(button("next").disabled).toBe(false);
    act(() => button("next").click());

    // En genindlæsning af abonnementsdata må ikke flytte opsigelsen.
    render(true, onConfirm, "org-b");

    // Tilbudstrinnet: Gratis forklares, og først her kan man bekræfte.
    expect(document.body.textContent).toContain("freeTitle");
    expect(document.body.textContent).toContain("freeBody");
    act(() => button("confirm").click());
    expect(onConfirm).toHaveBeenCalledWith({
      organizationId: "org-a",
      reason: "missing_features",
      feedback: "Mangler API",
    });
  });

  it("uden fritekst sendes organisation og årsag", () => {
    const onConfirm = render(false);
    act(() =>
      (
        document.querySelector('input[value="unused"]') as HTMLInputElement
      ).click(),
    );
    act(() => button("next").click());
    act(() => button("confirm").click());
    expect(onConfirm).toHaveBeenCalledWith({
      organizationId: "org-a",
      reason: "unused",
    });
  });

  it("pause tilbydes kun, når den er mulig, og sender det valgte antal måneder", () => {
    render(false);
    act(() =>
      (
        document.querySelector('input[value="other"]') as HTMLInputElement
      ).click(),
    );
    act(() => button("next").click());
    expect(document.body.textContent).not.toContain("two");

    act(() => root.unmount());
    root = createRoot(container);
    render(true);
    act(() =>
      (
        document.querySelector('input[value="other"]') as HTMLInputElement
      ).click(),
    );
    act(() => button("next").click());
    act(() => button("two").click());
    expect(mocks.pause).toHaveBeenCalledWith({
      organizationId: "org-a",
      months: 2,
    });
  });
});

describe("slutdatoer før bekræftelsen (#1683)", () => {
  const day = (d: string) => new Date(`${d}T22:59:59Z`);
  const open = (preview: Record<string, unknown>, invoiceUnpaid = false) => {
    mocks.preview = {
      data: null,
      isPending: false,
      isError: false,
      ...preview,
    };
    render(false, vi.fn(), "org-a", invoiceUnpaid);
    const radio = document.querySelector(
      'input[value="unused"]',
    ) as HTMLInputElement;
    act(() => radio.click());
    act(() => button("next").click());
    return document.body.textContent ?? "";
  };
  const data = (seats: string, usableAfterPlan = true) => ({
    data: {
      planEndsAt: day("2027-01-20"),
      seats: [{ quantity: 3, endsAt: day(seats), usableAfterPlan }],
    },
  });

  it("samme dato: begge datoer og fortrydelse, intet om forskel", () => {
    const text = open(data("2027-01-20"));
    expect(text).toContain('planLine {"date":"2027-01-20"}');
    expect(text).toContain('seatsPaid {"count":3,"date":"2027-01-20"}');
    expect(text).toContain("undo");
    // Intet må sige, at noget er stoppet, før kunden har bekræftet
    expect(text).toContain("stopsOnConfirm");
    expect(text).not.toContain("seatsLine");
    expect(text).not.toContain("seatsAfterPlan");
    expect(text).not.toContain("membersKept");
  });

  it("pladserne slutter først: medlemmerne beholder adgang", () => {
    const text = open(data("2027-01-05"));
    expect(text).toContain("membersKept");
    expect(text).not.toContain("seatsAfterPlan");
  });

  it("planen slutter først: sidste brugsdag er planens slutdato", () => {
    const text = open(data("2027-03-01"));
    expect(text).toContain('seatsAfterPlan {"date":"2027-03-01","free":3}');
    expect(text).not.toContain("membersKept");
  });

  it("er retten ikke sikker, loves kun brug til planens slutdato", () => {
    const text = open(data("2027-03-01", false));
    expect(text).toContain(
      'seatsUntilPlan {"date":"2027-03-01","lastDay":"2027-01-20"}',
    );
    expect(text).not.toContain("seatsAfterPlan");
  });

  it("overgangen til Gratis følger den dato, opsigelsen giver, aldrig en ældre", () => {
    expect(open(data("2027-01-05"))).toContain(
      'freeBody {"date":"2027-01-20"}',
    );
    act(() => root.unmount());
    root = createRoot(container);
    expect(open({ isError: true })).toContain("freeBodyNoDate {}");
  });

  it("ubetalt faktura: Gratis med det samme og ingen slutdato for planen (#1763)", () => {
    const { data: known } = data("2027-03-01", false);
    const states: [Record<string, unknown>, boolean][] = [
      // Opslaget er nyere end siden, og fejler det, bruges sidens status
      [{ data: { ...known, unpaid: true } }, false],
      [{ data: { ...known, seats: [], unpaid: true } }, false],
      // Betalte pladser følger med på Gratis, også når de slutter før planen
      [{ data: { ...data("2027-03-01").data, unpaid: true } }, false],
      [{ data: { ...data("2027-01-05").data, unpaid: true } }, false],
      [{ isError: true }, true],
    ];
    for (const [preview, invoiceUnpaid] of states) {
      const text = open(preview, invoiceUnpaid);
      for (const said of ["unpaidBody", "unpaidKeep", "unpaidInvoice"])
        expect(text).toContain(said);
      expect(text).toContain("stopsOnConfirm");
      for (const promise of [
        "freeBody",
        "planLine",
        "seatsUntilPlan",
        "seatsAfterPlan",
        "membersKept",
        "loadFailed",
        "undo",
      ])
        expect(text).not.toContain(promise);
      const seats = (preview.data as typeof known | undefined)?.seats[0];
      if (seats?.usableAfterPlan)
        expect(text).toContain(
          `seatsOnFree {"date":"${seats.endsAt.toISOString().slice(0, 10)}"}`,
        );
      else expect(text).not.toContain("seatsOnFree");
      expect(button("confirm").disabled).toBe(false);
      act(() => root.unmount());
      root = createRoot(container);
    }
    // Betalt, siden siden blev hentet
    const paid = open({ data: { ...known, unpaid: false } }, true);
    expect(paid).toContain('freeBody {"date":"2027-01-20"}');
    expect(paid).not.toContain("unpaidBody");
  });

  it("uden ekstra pladser nævnes de ikke", () => {
    const text = open({ data: { planEndsAt: day("2027-01-20"), seats: [] } });
    expect(text).not.toContain("undo");
    expect(text).not.toContain("seatsPaid");
  });

  it("venter på datoerne, men en fejl forhindrer ikke opsigelsen", () => {
    expect(open({ isPending: true })).toContain("loading");
    expect(button("confirm").disabled).toBe(true);
    act(() => root.unmount());
    root = createRoot(container);
    expect(open({ isError: true })).toContain("loadFailed");
    expect(button("confirm").disabled).toBe(false);
  });
});

describe("før planen genaktiveres (#1683)", () => {
  const seat = { quantity: 3, endsAt: new Date("2027-03-01T12:00:00Z") };
  const show = (
    props: Partial<Parameters<typeof ReactivationSeats>[0]>,
  ): string => {
    act(() =>
      root.render(
        <ReactivationSeats
          seats={null}
          isLoading={false}
          isError={false}
          formatDate={(date) => date.toISOString().slice(0, 10)}
          {...props}
        />,
      ),
    );
    return container.textContent ?? "";
  };

  it("viser antal og slutdato for det, der fortsætter, og det, der ikke gør", () => {
    expect(show({ seats: { continuing: seat, leftOut: [] } })).toBe(
      'reactivateContinues {"count":3,"date":"2027-03-01"}',
    );
    expect(show({ seats: { continuing: null, leftOut: [seat] } })).toBe(
      'reactivateLeftOut {"count":3,"date":"2027-03-01"}',
    );
  });

  it("siger det, når status ikke kan læses, også med ældre data", () => {
    expect(
      show({ isError: true, seats: { continuing: seat, leftOut: [] } }),
    ).toBe("reactivateUnknown {}");
    expect(show({ seats: { continuing: null, leftOut: [] } })).toBe("");
  });
});

type Seats = Parameters<typeof reactivationSeatState>[0]["data"];
const lookup = vi.fn<() => Promise<Seats>>();

function Banner() {
  const state = reactivationSeatState(
    useQuery({ queryKey: ["seats"], queryFn: lookup }),
  );
  return (
    <>
      <ReactivationSeats {...state} formatDate={(d) => d.toISOString()} />
      <button type="button" disabled={state.isLoading}>
        {state.includeSeats ? "med pladser" : "kun planen"}
      </button>
    </>
  );
}

describe("genaktivering, mens opslaget af pladser prøves igen (#1683)", () => {
  const seat = { quantity: 3, endsAt: new Date("2027-03-01T12:00:00Z") };
  const beforeCancel: Seats = {
    onReactivate: { continuing: null, leftOut: [] },
  };
  const afterCancel: Seats = {
    onReactivate: { continuing: seat, leftOut: [] },
  };
  let client: QueryClient;

  const text = () => container.querySelector("[role=status]")?.textContent;
  const flush = (ms = 0) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  beforeEach(async () => {
    vi.useFakeTimers();
    lookup.mockReset().mockResolvedValueOnce(beforeCancel);
    client = new QueryClient({
      defaultOptions: { queries: { retry: 1, retryDelay: 1000 } },
    });
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <Banner />
        </QueryClientProvider>,
      ),
    );
    await flush();
    expect(button("kun planen").disabled).toBe(false);
  });
  afterEach(() => {
    onlineManager.setOnline(true);
    client.clear();
    vi.useRealTimers();
  });

  it("er spærret under genforsøget og åbner med svaret", async () => {
    lookup.mockRejectedValueOnce(new Error("Alunta svarer ikke"));
    lookup.mockResolvedValueOnce(afterCancel);
    void client.invalidateQueries();
    await flush(500);
    expect(button("kun planen").disabled).toBe(true);
    expect(text()).toBe("reactivateLoading {}");

    await flush(1000);
    expect(button("med pladser").disabled).toBe(false);
    expect(text()).toContain("reactivateContinues");
  });

  it("åbner igen, når opslaget fejler, og tager kun planen med", async () => {
    lookup.mockResolvedValueOnce(afterCancel);
    void client.invalidateQueries();
    await flush();
    expect(button("med pladser").disabled).toBe(false);

    lookup.mockRejectedValue(new Error("Alunta svarer ikke"));
    void client.invalidateQueries();
    await flush(1500);
    expect(button("kun planen").disabled).toBe(false);
    expect(text()).toBe("reactivateUnknown {}");
  });

  it("låses ikke, når kunden er offline", async () => {
    onlineManager.setOnline(false);
    void client.invalidateQueries();
    await flush();
    expect(button("kun planen").disabled).toBe(false);
    expect(text()).toBe("reactivateUnknown {}");
  });
});

it.each([
  ["da", "Genaktiverer du nu, "],
  ["en", "If you reactivate now, "],
  ["de", "Wenn du jetzt reaktivierst, "],
  ["es", "Si reactivas ahora, "],
])(
  "teksterne ved genaktivering begynder med betingelsen (%s)",
  async (locale, condition) => {
    const { seatAddOns } = (
      await import(`@/i18n/messages/${locale}/settingsSubscription.json`)
    ).default as { seatAddOns: Record<string, string> };
    for (const key of [
      "reactivateContinues",
      "reactivateLeftOut",
      "reactivateLeftOutNoDate",
    ]) {
      expect(seatAddOns[key].startsWith(condition), key).toBe(true);
    }
  },
);

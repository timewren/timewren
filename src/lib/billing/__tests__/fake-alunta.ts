import { AluntaApiError, type AluntaSubscription } from "@/lib/alunta";

export const BASE_PLAN = "plan-team-monthly";
export const SEATS_PLAN = "plan-team-seats";

type Op = "list" | "get" | "cancel" | "resume" | "cancelPreview";

/**
 * Alunta i hukommelsen: abonnementer med betalte perioder, opsigelse uden
 * afkortning, 422 ved gentagelser og optælling af træk. Følger Aluntas
 * OpenAPI-beskrivelse af cancel, cancel-preview og resume.
 */
export class FakeAlunta {
  subs = new Map<string, AluntaSubscription>();
  charges: { uuid: string; at: string }[] = [];
  /** Kald, der ændrer noget, i rækkefølge. */
  writes: string[] = [];
  private failures: { op: Op; uuid?: string; error: Error }[] = [];
  private hooks: { op: Op; uuid: string; run: () => void }[] = [];

  constructor(public now = new Date()) {}

  add(
    uuid: string,
    opts: {
      plan?: string;
      quantity?: number;
      /** Dage til den betalte periode slutter. */
      paidDays?: number;
      months?: number;
      externalId?: string | null;
      customer?: string;
      replaces?: string[] | null;
    } = {},
  ): AluntaSubscription {
    const { replaces = [] } = opts;
    const sub: AluntaSubscription = {
      uuid,
      status: "active",
      end_date: null,
      end_reason: null,
      external_customer_id:
        opts.externalId === undefined ? "org-1" : opts.externalId,
      metadata:
        replaces === null ? null : { replaces_subscription_uuids: replaces },
      interval: opts.months ?? 1,
      quantity: opts.quantity ?? 1,
      trial: null,
      plan: { uuid: opts.plan ?? SEATS_PLAN, name: "Plan" },
      customer: {
        uuid: opts.customer ?? "cust-1",
        external_customer_id: null,
      },
      current_period_end: this.inDays(opts.paidDays ?? 10),
    };
    this.subs.set(uuid, sub);
    return sub;
  }

  inDays(days: number): string {
    return new Date(this.now.getTime() + days * 86_400_000).toISOString();
  }

  sub(uuid: string): AluntaSubscription {
    const sub = this.subs.get(uuid);
    if (!sub) throw new AluntaApiError(404, "Alunta API 404");
    return sub;
  }

  /** Næste kald af `op` fejler, uden at noget ændres. */
  failOnce(op: Op, uuid?: string, status = 500) {
    this.failures.push({
      op,
      uuid,
      error: new AluntaApiError(status, `Alunta API ${status}`),
    });
  }

  /** Kør noget hos Alunta lige før næste kald, fx en fornyelse. */
  before(op: Op, uuid: string, run: () => void) {
    this.hooks.push({ op, uuid, run });
  }

  /** Lad tiden gå: aktive fornyes og trækkes, opsagte slutter. */
  advance(days: number) {
    this.now = new Date(this.now.getTime() + days * 86_400_000);
    for (const sub of this.subs.values()) {
      if (
        sub.status === "under_cancellation" &&
        sub.end_date &&
        new Date(sub.end_date) <= this.now
      ) {
        sub.status = "cancelled";
      }
      while (
        sub.status === "active" &&
        new Date(sub.current_period_end as string) <= this.now
      ) {
        this.renew(sub.uuid);
      }
    }
  }

  renew(uuid: string) {
    const sub = this.sub(uuid);
    const end = new Date(sub.current_period_end as string);
    this.charges.push({ uuid, at: end.toISOString() });
    end.setUTCMonth(end.getUTCMonth() + sub.interval);
    sub.current_period_end = end.toISOString();
  }

  private enter(op: Op, uuid?: string) {
    const hook = this.hooks.findIndex((h) => h.op === op && h.uuid === uuid);
    if (hook >= 0) this.hooks.splice(hook, 1)[0].run();
    const i = this.failures.findIndex(
      (f) => f.op === op && (f.uuid === undefined || f.uuid === uuid),
    );
    if (i >= 0) throw this.failures.splice(i, 1)[0].error;
  }

  api = {
    listAllForCustomer: async (
      externalIds: (string | null | undefined)[],
      customerUuid?: string | null,
    ) => {
      this.enter("list");
      return [...this.subs.values()]
        .filter(
          (s) =>
            (s.external_customer_id &&
              externalIds.includes(s.external_customer_id)) ||
            (customerUuid && s.customer?.uuid === customerUuid),
        )
        .map((s) => structuredClone(s));
    },
    get: async (uuid: string) => {
      this.enter("get", uuid);
      return { data: structuredClone(this.sub(uuid)) };
    },
    cancelPreview: async (uuid: string) => {
      this.enter("cancelPreview", uuid);
      const sub = this.sub(uuid);
      if (sub.status !== "active")
        throw new AluntaApiError(422, "Alunta API 422");
      return { data: { end_date: sub.current_period_end as string } };
    },
    cancel: async (uuid: string, ...rest: unknown[]) => {
      this.enter("cancel", uuid);
      // En dato eller `immediate` kunne afkorte eller forlænge perioden.
      if (rest.length > 0) throw new Error("cancel må ikke have argumenter");
      const sub = this.sub(uuid);
      if (sub.status !== "active")
        throw new AluntaApiError(422, "Alunta API 422");
      sub.status = "under_cancellation";
      sub.end_date = sub.current_period_end as string;
      sub.end_reason = "cancellation";
      this.writes.push(`cancel:${uuid}`);
      return { data: structuredClone(sub) };
    },
    resume: async (uuid: string) => {
      this.enter("resume", uuid);
      const sub = this.sub(uuid);
      if (sub.status !== "under_cancellation") {
        throw new AluntaApiError(422, "Alunta API 422");
      }
      sub.status = "active";
      sub.end_date = null;
      sub.end_reason = null;
      this.writes.push(`resume:${uuid}`);
      return { data: structuredClone(sub) };
    },
  };
}

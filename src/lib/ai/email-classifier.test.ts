import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  id: string;
  isActionable: boolean;
  confidence: string;
  sampleCount: number;
};
const state = vi.hoisted(() => ({ row: undefined as Row | undefined }));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      emailClassificationCache: { findFirst: async () => state.row },
    },
    insert: () => ({
      values: (v: Row) => {
        state.row = { ...v, id: "1", sampleCount: v.sampleCount ?? 1 };
        return Object.assign(Promise.resolve(), {
          onConflictDoNothing: async () => undefined,
          onConflictDoUpdate: async () => undefined,
        });
      },
    }),
    update: () => ({
      set: (v: Partial<Row>) => ({
        where: async () => {
          state.row = { ...(state.row as Row), ...v };
        },
      }),
    }),
  },
}));
vi.mock("./client", () => ({ getAIClient: vi.fn() }));

import { updateClassificationCache } from "./email-classifier";

const learn = (actionable: boolean, times: number) =>
  Array.from({ length: times }).reduce<Promise<void>>(
    (p) =>
      p.then(() => updateClassificationCache("u", "a.test", actionable, 0.9)),
    Promise.resolve(),
  );

describe("updateClassificationCache", () => {
  beforeEach(() => {
    state.row = undefined;
  });

  it("gentaget 'ikke relevant' holder domænet som ikke relevant", async () => {
    await learn(false, 4);
    expect(state.row).toMatchObject({ isActionable: false });
    expect(Number(state.row?.confidence)).toBeCloseTo(0.9);
  });

  it("skifter, når der er flest svar den anden vej", async () => {
    await learn(false, 1);
    await learn(true, 3);
    expect(state.row).toMatchObject({ isActionable: true });
  });
});

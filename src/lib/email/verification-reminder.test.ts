import { expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("./verification", () => ({}));

import { dueReminder } from "./verification-reminder";

it.each([
  [0.99, 0, null],
  [1, 0, 1],
  [1, 1, null],
  [19.99, 0, 1],
  [20, 0, null],
  [23.99, 1, null],
  [24, 1, 2],
  [25, 0, 2],
  [25, 2, null],
  [47.99, 1, 2],
  [48, 1, null],
  [48, 0, null],
  [1, null, null],
  [24, null, null],
] as const)(
  "at %s hours with stage %s returns %s",
  (hours, stage, expected) => {
    expect(dueReminder(hours, stage)).toBe(expected);
  },
);

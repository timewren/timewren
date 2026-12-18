import { expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("./verification", () => ({}));

import { dueReminder } from "./verification-reminder";

it.each([
  [19.99, 0, null],
  [20, 0, 1],
  [20, 1, null],
  [47, 0, 1],
  [48, 0, null],
  [71, 1, null],
  [72, 1, 2],
  [73, 0, 2],
  [73, 2, null],
  [99, 1, 2],
  [100, 1, null],
  [20, null, null],
  [72, null, null],
] as const)(
  "at %s hours with stage %s returns %s",
  (hours, stage, expected) => {
    expect(dueReminder(hours, stage)).toBe(expected);
  },
);

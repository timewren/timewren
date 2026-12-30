import { describe, expect, it, vi } from "vitest";
import { createRowForUser } from "./new-row-organization";

/** Som Drizzle: databasens fejl ligger i `cause`. */
const refused = (code: string) =>
  Object.assign(new Error("Failed query"), { cause: { code } });

const create = (transaction: () => Promise<unknown>) =>
  createRowForUser(
    { transaction } as unknown as Parameters<typeof createRowForUser>[0],
    "bruger",
    async () => null,
  );

describe("ny række, når en anden oprettes samtidig", () => {
  it("prøver igen, til den andens række kan ses", async () => {
    const transaction = vi.fn();
    for (let i = 0; i < 4; i++)
      transaction.mockRejectedValueOnce(refused("40001"));
    transaction.mockResolvedValueOnce({ reason: "taken" });
    await expect(create(transaction)).resolves.toEqual({ reason: "taken" });
  });

  it("giver op efter fem forsøg", async () => {
    const transaction = vi.fn().mockRejectedValue(refused("40001"));
    await expect(create(transaction)).rejects.toThrow("Failed query");
    expect(transaction).toHaveBeenCalledTimes(5);
  });

  it("prøver ikke igen ved andre fejl", async () => {
    const transaction = vi.fn().mockRejectedValue(refused("23505"));
    await expect(create(transaction)).rejects.toThrow("Failed query");
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});

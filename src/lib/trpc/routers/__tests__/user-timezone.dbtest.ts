/** En tidszone, serveren ikke kender, må ikke kunne gemmes på kontoen. */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("user.updateAISettings: tidszone", () => {
  it("gemmer en kendt zone og afviser en ukendt", async () => {
    const account = await seedAccount();
    const { user } = webCaller(account);
    await user.updateAISettings({ timezone: "America/New_York" });
    await expect(
      user.updateAISettings({ timezone: "Mars/Olympus" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const row = await db.query.users.findFirst({
      where: eq(users.id, account.userId),
      columns: { timezone: true },
    });
    expect(row?.timezone).toBe("America/New_York");
  });
});

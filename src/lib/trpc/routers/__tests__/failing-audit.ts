import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

/** Makes every audit insert for one organisation fail, as a broken log would. */
export async function withFailingAudit(
  orgId: string,
  run: () => Promise<unknown>,
) {
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION test_audit_fail() RETURNS trigger AS $$
    BEGIN
      IF NEW.organization_id = TG_ARGV[0] THEN
        RAISE EXCEPTION 'audit unavailable';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await db.execute(
    sql.raw(
      `CREATE TRIGGER test_audit_fail BEFORE INSERT ON org_audit_logs FOR EACH ROW EXECUTE FUNCTION test_audit_fail('${orgId}')`,
    ),
  );
  try {
    await run();
  } finally {
    await db.execute(sql`DROP TRIGGER test_audit_fail ON org_audit_logs`);
    await db.execute(sql`DROP FUNCTION test_audit_fail()`);
  }
}

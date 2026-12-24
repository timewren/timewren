// Counts the invoices exported to Billy, Dinero or e-conomic before a booked
// export was marked as sent (src/lib/invoices/follow-export.ts), per provider
// and TimeTrack status. The drafts among them never change by themselves.
//
// Read only: one SELECT in a read-only transaction. Prints numbers only, never
// names, amounts or ids. It cannot see whether a draft is booked in the
// accounting system; only the provider knows that.
//
//   DATABASE_URL=postgres://… node scripts/count-unfollowed-exports.mjs
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const sql = postgres(url, { max: 1, connect_timeout: 60, onnotice: () => {} });
try {
  const rows = await sql.begin(
    "read only",
    (tx) => tx`
      WITH linked AS (
        SELECT i.id, i.status, l.provider, l.external_id
        FROM invoices i
        CROSS JOIN LATERAL (VALUES
          ('billy', i.billy_invoice_id),
          ('dinero', i.dinero_invoice_guid),
          ('economic', COALESCE(i.economic_draft_invoice_number,
                                i.economic_invoice_number)::text)
        ) AS l(provider, external_id)
        WHERE i.kind = 'invoice' AND l.external_id IS NOT NULL
      )
      SELECT provider, COALESCE(status, 'none') AS status, COUNT(*)::int AS count
      FROM linked
      WHERE NOT EXISTS (
        SELECT 1 FROM integration_sync_logs s
        WHERE s.operation = 'link_invoice_draft'
          AND s.integration_type = linked.provider
          AND s.metadata @> '{"followsStatus":true}'::jsonb
          AND s.metadata->>'invoiceId' = linked.id::text
          AND s.metadata->>'externalId' = linked.external_id
      )
      GROUP BY 1, 2
      ORDER BY 1, 2`,
  );
  console.log(`${"provider".padEnd(10)}${"status".padEnd(10)}count`);
  for (const { provider, status, count } of rows) {
    console.log(`${provider.padEnd(10)}${status.padEnd(10)}${count}`);
  }
} finally {
  await sql.end();
}

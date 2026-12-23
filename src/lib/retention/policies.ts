/**
 * Log tables and how long their rows are kept.
 *
 * `days: null` means the period is not decided: the clean-up counts the rows
 * older than REFERENCE_DAYS and deletes nothing. Setting a number turns the
 * deletion on for that table. Customers can see some of this history, so the
 * number is a product decision, not a technical one.
 *
 * Do not add these; the app reads old rows in them to decide what to do:
 * - integration_sync_logs: which invoice was sent to Billy or Dinero
 * - sent_emails, email_events, email_delivery_logs: mails sent only once, and
 *   addresses that bounce
 * - product_events: events recorded once per user
 * - email_threads: the mail behind a task, with its attachments
 * - desktop_sync_tombstones: must outlive the longest time a client is offline
 * - ai_processing_logs: anonymised after 90 days by src/lib/ai/usage-rollup.ts
 * - org_audit_logs and the ledgers: kept on purpose
 */
export interface RetentionPolicy {
  table: string;
  /** Timestamp column the age is measured on. Constants only: used as SQL. */
  column: string;
  days: number | null;
}

export const REFERENCE_DAYS = 365;

export const RETENTION_POLICIES: RetentionPolicy[] = [
  { table: "email_classification_cache", column: "expires_at", days: null },
  { table: "email_forwarding_logs", column: "received_at", days: null },
  { table: "notification_inbox", column: "created_at", days: null },
  { table: "notification_deliveries", column: "created_at", days: null },
  { table: "activity_logs", column: "created_at", days: null },
  { table: "portal_activity_logs", column: "created_at", days: null },
  { table: "desktop_analytics", column: "created_at", days: null },
  { table: "desktop_sync_log", column: "timestamp", days: null },
  { table: "session", column: "expiresAt", days: null },
];

import { shortReportId } from "./report-id";

/**
 * Markerer en fejlrapport i fejlsporingen med kun rapportnummeret. Teksten
 * står i databasen og findes på admin-siden; SDK'ets feedback går uden om
 * `beforeSend`, så intet, brugeren har skrevet, må sendes den vej.
 */
export async function trackBugReport(reportId: string): Promise<void> {
  try {
    const Sentry = await import("@sentry/nextjs");
    Sentry.captureFeedback({ message: `Feedback ${shortReportId(reportId)}` });
  } catch {
    // Fejlsporing er aldrig en forudsætning for at indsende feedback
  }
}

/**
 * Why a connection test to an accounting system did not pass. An outage is a
 * warning, since the connection is kept; everything else is an error.
 */
export function ConnectionTestNote({
  result,
}: {
  result?: { connected: boolean; unavailable?: boolean; message: string };
}) {
  if (!result || result.connected) return null;
  return (
    <p
      role="status"
      className={`rounded-lg p-3 text-sm ${
        result.unavailable
          ? "bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300"
          : "bg-red-50 text-red-800 dark:bg-red-900/20 dark:text-red-300"
      }`}
    >
      {result.message}
    </p>
  );
}

/**
 * Valgfri vagtfelter på `POST /api/v1/timer` (docs/sync.md). Med dem lander
 * en skrivning kun på den session/version kalderen kender, og en gentaget
 * start med samme `clientOpId` er én start. Uden dem virker kaldet som før.
 * Kun felter der er sat, sendes videre; tRPC-skemaet validerer typerne, så
 * en forkert type giver 400.
 */
export function timerGuardFields(b: Record<string, unknown>) {
  const out: {
    sessionId?: string;
    clientOpId?: string;
    expectedVersion?: number;
    expectedStartTime?: number;
    isFreshStart?: boolean;
  } = {};
  if (b.sessionId !== undefined) out.sessionId = b.sessionId as string;
  if (b.clientOpId !== undefined) out.clientOpId = b.clientOpId as string;
  if (b.expectedVersion !== undefined) {
    out.expectedVersion = b.expectedVersion as number;
  }
  if (b.expectedStartTime !== undefined) {
    out.expectedStartTime = b.expectedStartTime as number;
  }
  if (b.isFreshStart !== undefined) {
    out.isFreshStart = b.isFreshStart as boolean;
  }
  return out;
}

/** Kroppen på `POST /api/v1/timer` som input til `timerSync.sync`. */
export function restTimerSyncInput(b: Record<string, unknown>) {
  return {
    isRunning: (b.isRunning as boolean) ?? true,
    startTime: (b.startTime as number | null) ?? Date.now(),
    sessionStartTime: (b.sessionStartTime as number | null) ?? null,
    elapsedSeconds: (b.elapsedSeconds as number) ?? 0,
    baseSeconds: (b.baseSeconds as number) ?? 0,
    projectId: (b.projectId as string | null) ?? null,
    clientId: (b.clientId as string | null) ?? null,
    taskId: (b.taskId as string | null) ?? null,
    description: (b.description as string) ?? "",
    // tRPC enum only accepts "web" | "extension" — default to "web" for
    // general API callers, allow "extension" when explicitly set.
    source:
      (b.source as string) === "extension"
        ? ("extension" as const)
        : ("web" as const),
    ...timerGuardFields(b),
  };
}

import { sharedT } from "@/i18n/shared-text";
import { toLocalDateStr } from "@/lib/format";
import type { CreateEntryInput } from "./queue";

/** Fanens lokale session som en tidspost, når serveren ikke vil køre den. */
export function localSessionEntry(
  local: {
    projectId: string | null;
    clientId: string | null;
    taskId: string | null;
    description: string;
    elapsedTime: number;
  },
  sessionStart: number,
): CreateEntryInput {
  return {
    projectId: local.projectId || undefined,
    clientId: !local.projectId ? local.clientId || undefined : undefined,
    description:
      local.description ||
      sharedT("sharedLabels", "offlineSync.defaultDescription"),
    hours: Math.max(0.01, local.elapsedTime / 3600),
    date: toLocalDateStr(new Date(sessionStart)),
    startTime: new Date(sessionStart).toISOString(),
    endTime: new Date(Date.now()).toISOString(),
    taskId: local.taskId || undefined,
    fromTimer: true,
  };
}

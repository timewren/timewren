/**
 * Deleting a task from the public API or MCP. A delete is permanent and takes
 * the subtasks along, so the caller has to say so explicitly. The web app calls
 * `tasks.delete` directly and asks the user twice instead.
 */
import { TRPCError } from "@trpc/server";
import type { appRouter } from "@/lib/trpc/routers/index";

type Caller = ReturnType<typeof appRouter.createCaller>;

export async function deleteTaskFromApi(input: {
  caller: Caller;
  id: string;
  confirm: boolean;
}) {
  const { caller, id, confirm } = input;
  if (!confirm) {
    // An unknown task answers 404 here, not a request to confirm
    await caller.tasks.getById({ id });
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "Nothing was deleted. Deleting a task is permanent and also deletes its subtasks, comments and attachments. Pass confirm: true to delete it.",
    });
  }
  return caller.tasks.delete({ id });
}

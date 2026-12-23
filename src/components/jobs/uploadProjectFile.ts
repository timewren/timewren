/**
 * Upload af et billede eller bilag til en sag via /api/upload/project-file
 * (multipart). Bruges af sagens billeder og materialernes kvitteringer.
 */
export async function uploadProjectFile(input: {
  file: File;
  projectId: string;
  kind: "photo" | "receipt";
  tag?: "before" | "after" | null;
  caption?: string | null;
  timeEntryId?: string | null;
  expenseId?: string | null;
}): Promise<{ id: string; url: string }> {
  const form = new FormData();
  form.set("file", input.file);
  form.set("projectId", input.projectId);
  form.set("kind", input.kind);
  if (input.tag) form.set("tag", input.tag);
  if (input.caption) form.set("caption", input.caption);
  if (input.timeEntryId) form.set("timeEntryId", input.timeEntryId);
  if (input.expenseId) form.set("expenseId", input.expenseId);
  const res = await fetch("/api/upload/project-file", {
    method: "POST",
    body: form,
    credentials: "same-origin",
  });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    url?: string;
    error?: string;
  };
  if (!res.ok || !data.id || !data.url) {
    throw new Error(data.error || `Upload failed (${res.status})`);
  }
  return { id: data.id, url: data.url };
}

/** Handlinger i browseren, der kan afvises uden at nogen ellers får det at vide. */
import { toast } from "sonner";
import { syncT } from "@/i18n/sync-text";
import { signOut } from "@/lib/auth-client";

/** Kopiér til udklipsholderen. false = afvist, og brugeren har fået det at vide. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    toast.error(syncT("friendly.copyFailed"));
    return false;
  }
}

/**
 * Log ud. false = brugeren er stadig logget ind og har fået det at vide,
 * så ingen går fra en delt computer i god tro.
 */
export async function signOutOrTell(): Promise<boolean> {
  try {
    const result = await signOut();
    if (!result?.error) return true;
  } catch {
    // meldt nedenfor
  }
  toast.error(syncT("friendly.signOutFailed"));
  return false;
}

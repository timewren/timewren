import { toast } from "sonner";
import { syncT } from "@/i18n/sync-text";
import { errorToastAction } from "./friendly-error";

/**
 * Fejl-toast til tRPC-kald med en handling: "Prøv igen" (når `onRetry` er
 * givet og fejlen er forbigående) eller "Log ind" (udløbet session).
 * Beskeden er allerede på brugerens sprog via friendlyErrorLink; `fallback` bruges kun,
 * hvis fejlen ingen besked har. Med `title` står den øverst (hvad der ikke
 * lykkedes), og fejlens besked nedenunder (hvorfor).
 */
export function toastError(
  error: unknown,
  fallback: string,
  onRetry?: () => void,
  title?: string,
): void {
  const detail =
    error instanceof Error && error.message ? error.message : fallback;
  const message = title ?? detail;
  const description = title && detail !== title ? { description: detail } : {};
  const kind = errorToastAction(error);
  const locale =
    typeof document === "undefined" ? null : document.documentElement.lang;

  if (kind === "login") {
    toast.error(message, {
      ...description,
      action: {
        label: syncT("friendly.login", undefined, locale),
        onClick: () => {
          const here = `${window.location.pathname}${window.location.search}`;
          window.location.assign(`/login?redirect=${encodeURIComponent(here)}`);
        },
      },
    });
    return;
  }
  if (kind === "retry" && onRetry) {
    toast.error(message, {
      ...description,
      action: {
        label: syncT("friendly.retry", undefined, locale),
        onClick: onRetry,
      },
    });
    return;
  }
  if (title) toast.error(message, description);
  else toast.error(message);
}

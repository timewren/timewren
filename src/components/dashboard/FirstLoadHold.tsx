"use client";

import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { mutationPathFromKey } from "@/lib/query-invalidation";

/** Længst mulige ventetid: siden må aldrig blive væk pga. et langsomt opslag. */
const MAX_HOLD_MS = 2500;
/** Et svar kan sætte nye opslag i gang (moduler → advarsler); vent på dem. */
const SETTLE_MS = 40;

const ReadyContext = createContext(true);

/** Er indholdet synligt? `true` uden for <FirstLoadHold>. */
export const useFirstLoadReady = () => useContext(ReadyContext);

function isWaiting(client: QueryClient, paths: readonly string[]): boolean {
  return client
    .getQueryCache()
    .getAll()
    .some(
      ({ state, queryKey }) =>
        state.status === "pending" &&
        // Uden net står opslaget på "paused", og et fejlet prøves igen, også
        // ved næste besøg (fx når serveren afviser et modul, der er slået fra).
        state.fetchStatus === "fetching" &&
        state.fetchFailureCount === 0 &&
        state.errorUpdateCount === 0 &&
        paths.includes(mutationPathFromKey(queryKey) ?? ""),
    );
}

/**
 * Viser en pladsholder, til de første svar på `queries` er kommet, og derefter
 * hele indholdet på én gang. Ellers dukker beskeder og kort op ét ad gangen
 * og skubber til det, brugeren er ved at klikke på. Indholdet er monteret og
 * målt imens (`invisible`), så opslagene er i gang. Bagefter holdes intet
 * tilbage, heller ikke når data hentes igen.
 */
export function FirstLoadHold({
  queries,
  className = "",
  children,
}: {
  /**
   * tRPC-stier, fx "user.getDismissedBanners". Tag også dem med, der afgør om
   * de andre er slået til (moduler, rettigheder).
   */
  queries: readonly string[];
  className?: string;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const [ready, setReady] = useState(false);
  const [mounted, setMounted] = useState(false);

  // Tilbage til siden: vis med det samme, hvis intet skal hentes. Børnenes
  // opslag går først i gang i deres effects. En opdatering herfra får React til
  // at køre dem før næste tegning, så anden gang er svaret kendt, og
  // pladsholderen når aldrig skærmen.
  useLayoutEffect(() => {
    if (!mounted) setMounted(true);
    else if (!isWaiting(client, queries)) setReady(true);
  }, [client, queries, mounted]);

  useEffect(() => {
    if (ready) return;
    const show = () => setReady(true);
    let settle: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      if (isWaiting(client, queries)) {
        clearTimeout(settle);
        settle = undefined;
      } else {
        settle ??= setTimeout(show, SETTLE_MS);
      }
    };
    check();
    const unsubscribe = client.getQueryCache().subscribe(check);
    const cap = setTimeout(show, MAX_HOLD_MS);
    return () => {
      unsubscribe();
      clearTimeout(settle);
      clearTimeout(cap);
    };
  }, [client, queries, ready]);

  return (
    <div className="relative" aria-busy={!ready}>
      {!ready && (
        <div className="absolute inset-x-0 top-0 space-y-4" aria-hidden="true">
          <Skeleton variant="rectangular" height={44} />
          <Skeleton variant="rectangular" height={142} />
          <Skeleton variant="rectangular" height={270} />
        </div>
      )}
      <ReadyContext value={ready}>
        <div className={ready ? className : `invisible ${className}`}>
          {children}
        </div>
      </ReadyContext>
    </div>
  );
}

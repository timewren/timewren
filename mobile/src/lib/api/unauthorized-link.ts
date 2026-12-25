import type { TRPCLink } from '@trpc/client';
import type { AppRouter } from '~/api/app-router';
import { observable } from '@trpc/server/observable';

const listeners = new Set<() => void>();

/** Auth-storen lytter her, så api-laget ikke selv skal importere den. */
export function subscribeToUnauthorized(listener: () => void) {
  listeners.add(listener);
}

/** Serveren svarede 401. Om sessionen virkelig er væk, afgør lytteren. */
export function reportUnauthorized() {
  for (const listener of listeners)
    listener();
}

/**
 * Melder ethvert 401 ét sted, uanset hvilken skærm eller kø der kaldte.
 * Fejlen sendes uændret videre, og før meldingen, så kalderen kan nå at lægge
 * sin tid i køen, før login-skærmen tager over.
 */
export const unauthorizedLink: TRPCLink<AppRouter> = () => ({ next, op }) =>
  observable(observer =>
    next(op).subscribe({
      next: value => observer.next(value),
      error: (error) => {
        observer.error(error);
        if (error.data?.code === 'UNAUTHORIZED')
          reportUnauthorized();
      },
      complete: () => observer.complete(),
    }));

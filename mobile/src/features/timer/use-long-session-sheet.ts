import type { SessionRef } from './long-session';
import type { TimerPersisted } from './timer-logic';
import * as React from 'react';
import { useModal } from '~/components/ui';
import { isSessionRef } from './long-session';

type Session = Pick<TimerPersisted, 'startTime' | 'baseSeconds' | 'sessionId'>;

/** Brugerens svar: hvilken session det gjaldt, og et evt. rettet sluttidspunkt. */
export type LongSessionAnswer = { session: SessionRef; endAt?: Date };

/**
 * Arket ved stop af en lang session. Begge valg ender i det samme `stop` som
 * knappen; kun `endAt` skiller dem, så journal, kø og idempotens er fælles.
 * Deles af kontoens timer og timeren uden konto.
 *
 * Spørgsmålet gælder den session, der kørte ved åbning. Skifter timeren
 * imens (web stopper og starter en ny, og afstemningen henter den), lukkes
 * arket, og stoppet bærer sessionen med, så stop-kæden under sin lås kan
 * afvise et svar, der ikke længere passer.
 */
export function useLongSessionSheet(timer: Session, stop: (answer: LongSessionAnswer) => void) {
  const [asked, setAsked] = React.useState<{ session: Session; openedAt: Date } | null>(null);
  const { ref, dismiss, present } = useModal();
  const open = (session: Session) => {
    setAsked({ session, openedAt: new Date() });
    present();
  };
  // Spørgsmålet gælder kun, så længe det er den samme session, der kører.
  const current = asked && isSessionRef(asked.session, timer) ? asked : null;
  const stale = asked !== null && current === null;
  React.useEffect(() => {
    if (stale)
      dismiss();
  }, [stale, dismiss]);
  const finish = (endAt?: Date) => {
    if (!current)
      return;
    const session: SessionRef = { startTime: current.session.startTime, sessionId: current.session.sessionId };
    dismiss();
    setAsked(null);
    stop(endAt ? { endAt, session } : { session });
  };
  return {
    ref,
    asked: current,
    open,
    keepAll: () => finish(),
    saveEnd: (endAt: Date) => finish(endAt),
    onDismiss: () => setAsked(null),
  };
}

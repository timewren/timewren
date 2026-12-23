/** Thrown when no slot was free within `maxWaitMs`. Nothing has run. */
export class RunSlotTimeoutError extends Error {
  constructor() {
    super("No free slot");
    this.name = "RunSlotTimeoutError";
  }
}

/**
 * Lets at most `max` calls run at a time in this process; the rest wait in
 * line. For work that holds a database connection while another service
 * answers, so a slow service can only tie up its own share of the pool. Take
 * the slot before the connection, never the other way round, and do not nest
 * calls to the same one.
 */
export function createRunSlots(
  max: number,
  { maxWaitMs }: { maxWaitMs?: number } = {},
) {
  let active = 0;
  const waiting: (() => void)[] = [];

  return async function withRunSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (active < max) {
      active++;
    } else {
      // The one that finishes hands its slot over, so `active` stays put.
      await new Promise<void>((resolve, reject) => {
        let timer: NodeJS.Timeout | undefined;
        const take = () => {
          clearTimeout(timer);
          resolve();
        };
        waiting.push(take);
        if (maxWaitMs !== undefined) {
          timer = setTimeout(() => {
            waiting.splice(waiting.indexOf(take), 1);
            reject(new RunSlotTimeoutError());
          }, maxWaitMs);
        }
      });
    }
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

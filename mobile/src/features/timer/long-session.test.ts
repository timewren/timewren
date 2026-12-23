import { canStepEndAt, clampEndAt, clockOccurrence, defaultEndAt, isLongSession, isSessionRef, stepEndAt } from './long-session';
import { buildEntryInput, computeElapsedSeconds, EMPTY_TIMER } from './timer-logic';

// Testene kører i Europe/Copenhagen (scripts/jest-timezone.js): 22:00 lokal = 20:00 UTC i september.
const START = '2026-09-29T20:00:00.000Z';
const session = { startTime: START, baseSeconds: 0 };
const startMs = new Date(START).getTime();
const at = (iso: string) => new Date(iso);

describe('isLongSession', () => {
  // Faste tal, ikke konstanten: en utilsigtet ændring af grænsen skal få testen til at fejle.
  it('spørger ikke under eller præcis på 8 t', () => {
    expect(isLongSession(session, startMs + 2 * 3600_000)).toBe(false);
    expect(isLongSession(session, startMs + 28_800_000)).toBe(false);
  });

  it('spørger ved 8 t og 1 s', () => {
    expect(isLongSession(session, startMs + 28_801_000)).toBe(true);
  });

  it('tæller tidligere sekunder i sessionen med', () => {
    expect(isLongSession({ startTime: START, baseSeconds: 7 * 3600 }, startMs + 2 * 3600_000)).toBe(true);
  });

  it('spørger aldrig om en timer, der ikke kører', () => {
    expect(isLongSession({ startTime: null, baseSeconds: 0 })).toBe(false);
  });
});

describe('defaultEndAt', () => {
  it('er åbningstidspunktet rundet ned til hele minutter', () => {
    expect(new Date(defaultEndAt(session, at('2026-09-30T07:00:42.000Z'))).toISOString()).toBe('2026-09-30T07:00:00.000Z');
  });

  it('bevarer forekomsten af et dobbelt klokkeslæt ved skift til vintertid', () => {
    // Start lørdag 24/10 kl. 17 (sommertid), arket åbnet ved den anden 02:30 søndag.
    const night = { startTime: '2026-10-24T15:00:00.000Z', baseSeconds: 0 };
    const opened = at('2026-10-25T01:30:00.000Z');
    const end = defaultEndAt(night, opened);
    expect(new Date(end).toISOString()).toBe('2026-10-25T01:30:00.000Z');
    expect(computeElapsedSeconds(night, end)).toBe(10.5 * 3600);
    expect(clockOccurrence(end)).toBe('second');
  });
});

describe('stepEndAt', () => {
  const now = at('2026-09-30T07:00:00.000Z'); // 09:00 lokal næste morgen
  const iso = (ms: number) => new Date(ms).toISOString();

  it('flytter en rigtig time og hele 5 minutter', () => {
    const end = new Date('2026-09-30T05:07:00.000Z').getTime(); // 07:07 lokal
    expect(iso(stepEndAt(session, { from: end, step: 'hour', dir: -1 }, now))).toBe('2026-09-30T04:07:00.000Z');
    expect(iso(stepEndAt(session, { from: end, step: 'minute', dir: 1 }, now))).toBe('2026-09-30T05:10:00.000Z');
    expect(iso(stepEndAt(session, { from: end, step: 'minute', dir: -1 }, now))).toBe('2026-09-30T05:05:00.000Z');
    // Står den allerede på et helt 5-minut, går den et helt trin.
    expect(iso(stepEndAt(session, { from: new Date('2026-09-30T05:05:00.000Z').getTime(), step: 'minute', dir: -1 }, now))).toBe('2026-09-30T05:00:00.000Z');
  });

  it('når enhver dag i en session over mange dage', () => {
    // Start 25/9 kl. 20, åbnet 30/9 kl. 09: slut 26/9 kl. 04 (8 t) skal kunne vælges.
    const long = { startTime: '2026-09-25T18:00:00.000Z', baseSeconds: 0 };
    let end = defaultEndAt(long, now);
    for (let i = 0; i < 4; i++)
      end = stepEndAt(long, { from: end, step: 'day', dir: -1 }, now);
    expect(iso(end)).toBe('2026-09-26T07:00:00.000Z'); // 26/9 kl. 09 lokal
    for (let i = 0; i < 5; i++)
      end = stepEndAt(long, { from: end, step: 'hour', dir: -1 }, now);
    expect(iso(end)).toBe('2026-09-26T02:00:00.000Z'); // 26/9 kl. 04 lokal
    expect(computeElapsedSeconds(long, end)).toBe(28_800);
  });

  it('holder sig mellem start og nu', () => {
    const end = defaultEndAt(session, now);
    expect(stepEndAt(session, { from: end, step: 'hour', dir: 1 }, now)).toBe(now.getTime());
    // Tidligst ét minut efter start: serveren afviser slut lig start.
    expect(iso(stepEndAt(session, { from: end, step: 'day', dir: -1 }, now))).toBe('2026-09-29T20:01:00.000Z');
    expect(canStepEndAt(session, { from: now.getTime(), dir: 1 }, now)).toBe(false);
    expect(canStepEndAt(session, { from: now.getTime(), dir: -1 }, now)).toBe(true);
    expect(canStepEndAt(session, { from: startMs + 60_000, dir: -1 }, now)).toBe(false);
    expect(canStepEndAt(session, { from: startMs + 5 * 60_000, dir: -1 }, now)).toBe(true);
  });

  it('når aldrig starttidspunktet, uanset trin', () => {
    // Start med sekunder: tidligste slut er første hele minut derefter.
    const odd = { startTime: '2026-09-29T20:00:37.000Z' };
    let end = defaultEndAt(odd, now);
    for (const step of ['day', 'hour', 'minute'] as const) {
      for (let i = 0; i < 40; i++)
        end = stepEndAt(odd, { from: end, step, dir: -1 }, now);
    }
    expect(iso(end)).toBe('2026-09-29T20:01:00.000Z');
    expect(end).toBeGreaterThan(new Date(odd.startTime).getTime());
    const entry = buildEntryInput({ ...EMPTY_TIMER, startTime: odd.startTime }, new Date(end), 'x');
    expect(new Date(entry.endTime!).getTime()).toBeGreaterThan(new Date(entry.startTime!).getTime());
  });

  it('flytter en kalenderdag, ikke 24 t, over skift til sommertid', () => {
    // Lørdag 28/3 kl. 09 (vintertid) → søndag 29/3 kl. 09 (sommertid) er kun 23 t.
    const night = { startTime: '2026-03-27T20:00:00.000Z' };
    const opened = at('2026-03-29T10:00:00.000Z');
    const end = stepEndAt(night, { from: new Date('2026-03-28T08:00:00.000Z').getTime(), step: 'day', dir: 1 }, opened);
    expect(iso(end)).toBe('2026-03-29T07:00:00.000Z');
    expect(new Date(end).getHours()).toBe(9);
  });

  it('går gennem begge forekomster af 02:30 ved skift til vintertid', () => {
    const night = { startTime: '2026-10-24T15:00:00.000Z' };
    const opened = at('2026-10-25T08:00:00.000Z');
    const second = new Date('2026-10-25T01:30:00.000Z').getTime(); // anden 02:30 (vintertid)
    const first = stepEndAt(night, { from: second, step: 'hour', dir: -1 }, opened);
    expect(iso(first)).toBe('2026-10-25T00:30:00.000Z');
    expect(new Date(first).getHours()).toBe(2);
    expect(clockOccurrence(first)).toBe('first');
    expect(clockOccurrence(second)).toBe('second');
    expect(clockOccurrence(new Date('2026-10-25T02:30:00.000Z').getTime())).toBeNull(); // 03:30 findes kun én gang
  });

  it('giver et gyldigt tidspunkt, når dagskift rammer sommertidshullet', () => {
    // Lørdag 28/3 kl. 02:30 → søndag findes 02:30 ikke; Date giver 03:30 sommertid.
    const night = { startTime: '2026-03-27T20:00:00.000Z' };
    const opened = at('2026-03-29T08:00:00.000Z');
    const end = stepEndAt(night, { from: new Date('2026-03-28T01:30:00.000Z').getTime(), step: 'day', dir: 1 }, opened);
    expect(iso(end)).toBe('2026-03-29T01:30:00.000Z');
    expect(new Date(end).getHours()).toBe(3);
  });

  it('giver en post med den valgte varighed og sluttid', () => {
    const end = stepEndAt(session, { from: defaultEndAt(session, now), step: 'hour', dir: -1 }, now);
    const entry = buildEntryInput({ ...EMPTY_TIMER, startTime: START }, new Date(end), 'x');
    expect(entry.hours).toBe(10);
    expect(entry.endTime).toBe('2026-09-30T06:00:00.000Z');
  });
});

describe('isSessionRef', () => {
  it('genkender samme session, også når id først er kommet til bagefter', () => {
    expect(isSessionRef({ startTime: START, sessionId: null }, { startTime: START, sessionId: 's1' })).toBe(true);
    expect(isSessionRef({ startTime: START, sessionId: 's1' }, { startTime: START, sessionId: 's1' })).toBe(true);
  });

  it('afviser en anden session', () => {
    expect(isSessionRef({ startTime: START, sessionId: 's1' }, { startTime: '2026-09-30T06:00:00.000Z', sessionId: 's2' })).toBe(false);
    expect(isSessionRef({ startTime: START, sessionId: 's1' }, { startTime: START, sessionId: 's2' })).toBe(false);
    expect(isSessionRef({ startTime: START, sessionId: null }, { startTime: null, sessionId: null })).toBe(false);
  });
});

describe('clampEndAt', () => {
  const now = at('2026-09-30T07:00:00.000Z');

  it('holder sluttiden mellem start og nu', () => {
    expect(clampEndAt(session, at('2026-09-29T10:00:00.000Z'), now).toISOString()).toBe('2026-09-29T20:01:00.000Z');
    expect(clampEndAt(session, at(START), now).toISOString()).toBe('2026-09-29T20:01:00.000Z');
    expect(clampEndAt(session, at('2026-10-01T10:00:00.000Z'), now)).toEqual(now);
    expect(clampEndAt(session, at('2026-09-30T01:00:00.000Z'), now).toISOString()).toBe('2026-09-30T01:00:00.000Z');
  });

  it('falder tilbage til nu ved et ugyldigt tidspunkt', () => {
    expect(clampEndAt(session, new Date(Number.NaN), now)).toEqual(now);
  });
});

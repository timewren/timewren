import type { CreateMeta, QueuedMutation, QueueItem } from './queue-logic';
import * as Crypto from 'expo-crypto';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { CLIENT_VERSION } from '~/lib/api/client-version';
import { storage } from '~/lib/storage';
import { createSelectors } from '~/lib/utils';
import { adoptUnstamped, afterFailure, enqueueItem, orgToStamp, resetForRetry, resumeAfterLogin, resumeAfterUpdate } from './queue-logic';

export const OFFLINE_QUEUE_STORAGE_KEY = 'offline-queue';

type QueueState = {
  items: QueueItem[];
  /** Er enheden online ifølge sidste netværks-event (spejl af onlineManager). */
  isOnline: boolean;
  /** Dræning i gang */
  isSyncing: boolean;
  /**
   * Aktiv organisations id, som stemplede nye elementer med. `undefined` betyder
   * "endnu ikke kendt" (capabilities ikke hentet) — da stempleres intet, så
   * elementet stadig kan drænes i stedet for at blive strandet i køen. `null`
   * (solo) stempler også intet, se `orgToStamp`.
   */
  activeOrgId: string | null | undefined;
  /**
   * Bruger-id, køen er skrevet af. Bevares, når sessionen forsvinder under os,
   * så den samme bruger får sine usendte poster tilbage — og kun så en ANDEN
   * konto på enheden ikke arver dem (`adoptOwner` lægger dem til side).
   */
  ownerUserId: string | undefined;
  /**
   * Usendte poster fra andre konti på telefonen, pr. bruger-id. De vises og
   * sendes aldrig, før samme konto logger ind igen.
   */
  parked: Record<string, QueueItem[]>;
};

export type EnqueueOptions = {
  /**
   * Fejlen, serveren netop afviste mutationen med, uden at gemme den (401).
   * Elementet venter så på næste login i stedet for at blive sendt straks.
   */
  rejectedWith?: unknown;
};

type QueueActions = {
  enqueue: (mutation: QueuedMutation, now?: Date, opts?: EnqueueOptions) => QueueItem | null;
  remove: (id: string) => void;
  markFailure: (id: string, error: unknown, now?: number) => void;
  retry: (id: string) => void;
  retryAll: () => void;
  /** Erstat et element i farten (fx markér en create ubekræftet før afsendelse). */
  replace: (item: QueueItem) => void;
  /** Omskriv køen (fx klip poster efter en timerkonflikt, se `drain.ts`). */
  patchItems: (fn: (items: QueueItem[]) => QueueItem[]) => void;
  /** Tøm hele køen (bruges ved logout så en anden bruger ikke arver ventende poster). */
  clearAll: () => void;
  /** Log ind som `userId`: en anden kendt ejers poster lægges til side, ellers overtages køen. */
  adoptOwner: (userId: string) => void;
  setOnline: (online: boolean) => void;
  setSyncing: (syncing: boolean) => void;
  setActiveOrgId: (orgId: string | null | undefined) => void;
};

export type OfflineQueueStore = QueueState & QueueActions;

const mmkvStorage = {
  getItem: (name: string) => storage.getString(name) ?? null,
  setItem: (name: string, value: string) => storage.set(name, value),
  removeItem: (name: string) => storage.remove(name),
};

function newId(): string {
  return Crypto.randomUUID();
}

/**
 * Idempotensnøgle på hver kø-oprettelse — én nøgle pr. element, som følger
 * alle genforsøg. Uden den kan opslaget efter et tabt svar ikke kende vores
 * post fra en ægte, brugeren lavede selv samme dag (se `create-dedup.ts`).
 *
 * Nøglen ligger i `meta`, ikke i payload: `dedupKey` skal fortsat kunne finde
 * to identiske mutationer, så en dobbelttrykket "1 t Support" ikke fylder køen
 * med to nøgler der ikke ligner hinanden.
 */
function withCreateKey(mutation: QueuedMutation): { meta?: CreateMeta } {
  if (mutation.type !== 'time.create')
    return {};
  if (mutation.meta?.clientEntryId)
    return { meta: mutation.meta };
  return { meta: { ...mutation.meta, clientEntryId: newId() } };
}

/**
 * Køet timerstart: nøglen sendes i payload, så serveren kan gemme den på
 * timer-rækken og genkende en afspilning — samme nøgle = én effekt (#703).
 */
function withStartKey(mutation: QueuedMutation): QueuedMutation {
  if (mutation.type !== 'timer.start' || mutation.payload.clientOpId)
    return mutation;
  return { ...mutation, payload: { ...mutation.payload, clientOpId: newId() } };
}

const _useOfflineQueue = create<OfflineQueueStore>()(
  persist(
    (set, get) => ({
      items: [],
      isOnline: true,
      isSyncing: false,
      activeOrgId: undefined,
      ownerUserId: undefined,
      parked: {},
      enqueue: (input, now = new Date(), opts = {}) => {
        const mutation = withStartKey(input);
        const { activeOrgId } = get();
        const orgId = orgToStamp(activeOrgId);
        const fresh: QueueItem = {
          ...mutation,
          id: newId(),
          createdAt: now.toISOString(),
          attempts: 0,
          lastError: null,
          failed: false,
          nextAttemptAt: 0,
          ...withCreateKey(mutation),
          ...(orgId ? { orgId } : {}),
        };
        const item = opts.rejectedWith ? afterFailure(fresh, opts.rejectedWith, now.getTime()) : fresh;
        const result = enqueueItem(get().items, item, { draining: get().isSyncing });
        if (!result.added)
          return null;
        set({ items: result.items });
        return item;
      },
      // Også blandt de parkerede: skiftede ejeren, mens posten var undervejs, må
      // den ikke blive liggende og blive sendt igen.
      remove: id => set(s => ({
        items: s.items.filter(i => i.id !== id),
        parked: Object.fromEntries(Object.entries(s.parked).map(([user, items]) => [user, items.filter(i => i.id !== id)])),
      })),
      clearAll: () => set({ items: [] }),
      // Køen overlever en session, der forsvinder under os (udløbet cookie),
      // så en udløbet session må ikke slette time, brugeren ikke fik sendt.
      // Den må bare heller ikke give den næste konto på enheden videre: en
      // anden KENDT ejers poster parkeres under hans bruger-id og kommer frem
      // igen, når han logger ind. `undefined` (aldrig logget ind siden
      // opdateringen) overtages, så ældre køer ikke taber tid.
      // Samme ejer: alt, der kun ventede på et nyt login — eller på en ny
      // appversion efter CLIENT_TOO_OLD — vækkes. Først HER, efter ejer-tjekket,
      // så en anden kontos session aldrig dræner dem.
      adoptOwner: userId =>
        set((s) => {
          const { [userId]: own = [], ...parked } = s.parked;
          let items = s.items;
          if (s.ownerUserId && s.ownerUserId !== userId) {
            if (s.items.length > 0)
              parked[s.ownerUserId] = s.items;
            items = own;
          }
          else if (own.length > 0) {
            items = [...own, ...s.items];
          }
          return { ownerUserId: userId, parked, items: resumeAfterUpdate(resumeAfterLogin(items), CLIENT_VERSION) };
        }),
      markFailure: (id, error, now = Date.now()) =>
        set(s => ({ items: s.items.map(i => (i.id === id ? afterFailure(i, error, now) : i)) })),
      retry: id => set(s => ({ items: s.items.map(i => (i.id === id ? resetForRetry(i) : i)) })),
      retryAll: () => set(s => ({ items: s.items.map(i => (i.failed ? resetForRetry(i) : i)) })),
      replace: item => set(s => ({ items: s.items.map(i => (i.id === item.id ? item : i)) })),
      patchItems: fn => set(s => ({ items: fn(s.items) })),
      setOnline: isOnline => set({ isOnline }),
      setSyncing: isSyncing => set({ isSyncing }),
      // Når den aktive org bliver kendt, overtager den elementer, der fik
      // `orgId: null` mens capabilities ikke kunne hentes (kolde start
      // uden net). Uden denne stod de i køen for evigt — `inActiveOrg`
      // kan hverken holde eller dræne dem, og tiden blev aldrig gemt.
      setActiveOrgId: activeOrgId =>
        set(s => ({ activeOrgId, items: adoptUnstamped(s.items, activeOrgId) })),
    }),
    {
      name: OFFLINE_QUEUE_STORAGE_KEY,
      storage: createJSONStorage(() => mmkvStorage),
      // Køen og dens ejer persisteres — online/sync/org er runtime-tilstand.
      partialize: state =>
        ({ items: state.items, ownerUserId: state.ownerUserId, parked: state.parked }) as OfflineQueueStore,
    },
  ),
);

export const useOfflineQueue = createSelectors(_useOfflineQueue);

export const offlineQueue = () => _useOfflineQueue.getState();
export const subscribeOfflineQueue = _useOfflineQueue.subscribe;

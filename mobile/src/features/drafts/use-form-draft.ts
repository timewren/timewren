import type { Draft, DraftOwner } from './draft-store';
import { useNavigation } from 'expo-router';
import * as React from 'react';
import superjson from 'superjson';
import { useAuthStore } from '~/features/auth/use-auth-store';
import { useOfflineQueue } from '~/features/offline/queue-store';
import { getApiUrl } from '~/features/server/server-config';
import { translate } from '~/lib/i18n';
import { showMessage } from '~/lib/notify';
import { readDraft, removeDraft, removeDraftInAnyOrg, saveDraft } from './draft-store';

type Options = {
  /**
   * Formularen retter noget, der findes på serveren. Så lægges kun de felter,
   * brugeren ændrede, oven på serverens nuværende værdier; ellers ville en
   * gammel kladde rulle andres rettelser tilbage.
   */
  edit?: boolean;
  /** Forvalget fra ruten, fx kundens id. En kladde fra en anden kunde hentes ikke frem her. */
  context?: string;
};

type AuthSnapshot = ReturnType<typeof useAuthStore.getState>;

function signedInUser(state: AuthSnapshot): string | null {
  if (state.status !== 'signIn')
    return null;
  return (state.session as { user?: { id?: string } } | null)?.user?.id ?? state.offlineUserId ?? null;
}

/** `org` er `undefined`, til organisationen er kendt. Indtil da har kladden ingen ejer. */
function ownerOf(user: string | null, org: string | null | undefined): DraftOwner | null {
  return user && org !== undefined ? { user, org, server: getApiUrl() } : null;
}

const isStillSignedIn = (owner: DraftOwner) => signedInUser(useAuthStore.getState()) === owner.user;

function changedFields<T extends object>(base: T, values: T): (keyof T)[] {
  return (Object.keys(values) as (keyof T)[]).filter(key => superjson.stringify(base[key]) !== superjson.stringify(values[key]));
}

function restore<T extends object>(draft: Draft<T> | null, base: T, { edit, context }: Options): T | null {
  if (!draft || (context && context !== draft.context))
    return null;
  const values = edit
    ? { ...base, ...Object.fromEntries(draft.changed.map(key => [key, draft.values[key]])) }
    : { ...base, ...draft.values };
  return changedFields(base, values).length > 0 ? values : null;
}

function only<T extends object>(source: Partial<T>, keys: (keyof T)[]): Partial<T> {
  return Object.fromEntries(keys.filter(key => key in source).map(key => [key, source[key]])) as Partial<T>;
}

/** Felter i en gendannet redigeringskladde, som serveren har ændret, siden de blev rettet. */
function staleFields<T extends object>(draft: Draft<T>, base: T, values: T): (keyof T)[] {
  return draft.base ? conflictingFields({ ...base, ...only(draft.base, draft.changed) }, values, base) : [];
}

/** Slet kladden, når en redigering annulleres, uden at skærmen forlades. */
export function discardDraft(form: string) {
  const user = signedInUser(useAuthStore.getState());
  if (user)
    removeDraftInAnyOrg(user, form);
}

/** Felter, brugeren har rettet, og som serveren imens har ændret til noget andet. */
export function conflictingFields<T extends object>(base: T, values: T, next: T): (keyof T)[] {
  const changedOnServer = new Set(changedFields(base, next));
  const differs = new Set(changedFields(next, values));
  return changedFields(base, values).filter(key => changedOnServer.has(key) && differs.has(key));
}

/** Serverens nye værdier med brugerens rettelser ovenpå. */
export function mergeChanges<T extends object>(base: T, values: T, next: T): T {
  return { ...next, ...Object.fromEntries(changedFields(base, values).map(key => [key, values[key]])) };
}

/**
 * Som `useState` til en formulars felter, men med en kladde, der overlever, at
 * login-skærmen tager over. Kladden tilhører brugeren og organisationen, og den
 * slettes, når formularen gemmes (`clear`) eller forlades.
 *
 * `restored` skifter, når kladden er hentet frem. Brug den i `key` på felter,
 * der selv husker deres tekst.
 */
export function useFormDraft<T extends object>(form: string, initial: () => T, options: Options = {}) {
  const user = useAuthStore(signedInUser);
  const org = useOfflineQueue.use.activeOrgId();
  const [base, setBase] = React.useState(initial);
  const [values, setValues] = React.useState(base);
  // Ejeren låses, så teksten aldrig skifter konto eller organisation undervejs.
  const [owner, setOwner] = React.useState<DraftOwner | null>(null);
  const [restored, setRestored] = React.useState(false);
  const [draftContext, setDraftContext] = React.useState('');
  const writtenRef = React.useRef(false);
  const [stale, setStale] = React.useState<(keyof T)[]>([]);
  // Udgangspunktet, de forældede felter blev rettet ud fra. Det bliver i kladden,
  // til der er gemt, så næste gendannelse også opdager ændringen.
  const staleBaseRef = React.useRef<Partial<T>>({});
  const valuesRef = React.useRef(values);

  // Organisationen kan blive kendt, efter formularen er åbnet. Det, brugeren
  // allerede har skrevet, vinder over kladden.
  const found = owner ? null : ownerOf(user, org);
  if (found) {
    setOwner(found);
    const draft = changedFields(base, values).length === 0 ? readDraft<T>(found, form) : null;
    const merged = restore(draft, base, options);
    if (draft && merged) {
      const changedElsewhere = options.edit ? staleFields(draft, base, merged) : [];
      if (changedElsewhere.length > 0) {
        setStale(changedElsewhere);
        staleBaseRef.current = only(draft.base ?? {}, changedElsewhere);
      }
      setValues(merged);
      setRestored(true);
      setDraftContext(draft.context);
    }
  }

  React.useEffect(() => {
    if (restored)
      showMessage({ message: translate(stale.length > 0 ? 'common.draft_restored_changed' : 'common.draft_restored'), type: stale.length > 0 ? 'warning' : 'info' });
  }, [restored, stale]);

  // En kladde, der er hentet frem uden forvalg, hører stadig til der, hvor den blev skrevet.
  const context = options.context ?? draftContext;
  React.useEffect(() => {
    valuesRef.current = values;
    if (!owner || !isStillSignedIn(owner))
      return;
    const changed = changedFields(base, values);
    if (changed.length > 0) {
      writtenRef.current = true;
      const before = options.edit ? { ...only(base, changed), ...only(staleBaseRef.current, changed) } : undefined;
      saveDraft(owner, form, { values, changed, context, base: before });
    }
    else if (writtenRef.current) {
      removeDraft(owner, form);
    }
  }, [base, context, form, options.edit, owner, values]);

  const navigation = useNavigation();
  React.useEffect(() => navigation.addListener('beforeRemove', () => {
    // Er sessionen væk, er det login-skærmen, der lukker formularen, ikke brugeren.
    if (owner && writtenRef.current && isStillSignedIn(owner))
      removeDraft(owner, form);
  }), [form, navigation, owner]);

  /** Formularen er gemt. Det gemte er herefter udgangspunktet for nye ændringer. */
  const clear = React.useCallback(() => {
    staleBaseRef.current = {};
    if (owner)
      removeDraft(owner, form);
    setBase(valuesRef.current);
  }, [form, owner]);

  /** Serveren har nye værdier: uændrede felter følger dem, rettede bliver stående. */
  const rebase = React.useCallback((next: T) => {
    if (changedFields(base, next).length === 0)
      return;
    setValues(prev => mergeChanges(base, prev, next));
    setBase(next);
  }, [base]);

  return { values, setValues, clear, restored, stale, base, rebase };
}

import type { TimeEntry } from './use-entries';
import * as React from 'react';
import { billedStateOf, canMoveToProject, marksBilled, selectedHours, toggleSelection } from './bulk-select';
import { selectedEntries, useBulkActions } from './use-bulk-actions';

/**
 * Udvalgstilstanden på Tid-skærmen: marker flere poster og behandl dem i ét
 * kald, så «marker seks som fakturerede» ikke er seks handlingsark.
 *
 * Tilstanden bor her og ikke i skærmen, fordi den er en regel med to
 * bivirkninger — den skal forsvinde ved periodskift, og den må kun ramme de
 * poster der faktisk står på skærmen.
 */
export function useEntrySelection(visible: TimeEntry[]) {
  const [active, setActive] = React.useState(false);
  const [ids, setIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const bulk = useBulkActions();
  // Tæller op, hver gang brugeren afslutter eller begynder et udvalg. Et
  // massekald husker tallet fra sit eget udvalg, så et sent svar ikke lukker
  // et nyt udvalg, brugeren har lavet imens (Annullér, Vælg, marker andre).
  const generationRef = React.useRef(0);

  const clear = React.useCallback(() => {
    setActive(false);
    setIds(new Set());
  }, []);
  const leave = React.useCallback(() => {
    generationRef.current += 1;
    clear();
  }, [clear]);
  const start = React.useCallback(() => {
    generationRef.current += 1;
    setActive(true);
  }, []);

  /**
   * Efter en vellykket handling er der intet mere at behandle, så skærmen går
   * tilbage til den normale liste — men kun hvis det stadig er det udvalg,
   * kaldet blev sendt for.
   */
  const doneFor = React.useCallback(() => {
    const own = generationRef.current;
    return () => {
      if (generationRef.current === own)
        clear();
    };
  }, [clear]);

  const chosen = React.useMemo(() => selectedEntries(visible, ids), [ids, visible]);
  const billedState = React.useMemo(() => billedStateOf(chosen), [chosen]);
  // Kaldene får de id'er, der står på skærmen. Et filter kan skjule en markeret
  // post, og da må handlingen ikke ramme den skjulte post: tallet på knappen og
  // den mængde der ændres skal være den samme.
  const chosenIds = React.useMemo(() => chosen.map(entry => entry.id), [chosen]);

  /**
   * Tryk på en post: marker den i udvalgstilstand, ellers åbn den. Mens et
   * massekald kører, står udvalget stille: kvitteringen skal passe til de
   * poster, der blev sendt, og knapperne er alligevel låst.
   */
  const press = React.useCallback((entry: TimeEntry, open: () => void) => {
    if (!active) {
      open();
      return;
    }
    if (bulk.busy)
      return;
    setIds(current => toggleSelection(current, entry.id));
  }, [active, bulk.busy]);

  return {
    active,
    leave,
    start,
    ids,
    press,
    chosenIds,
    chosen,
    billedState,
    canMove: canMoveToProject(chosen),
    chosenHours: selectedHours(chosen),
    busy: bulk.busy,
    markBilled: () => void bulk.markBilled(chosenIds, marksBilled(billedState), doneFor()),
    deleteChosen: () => bulk.remove(chosenIds, doneFor()),
    moveChosen: (projectId: string) => void bulk.moveToProject(chosenIds, projectId, doneFor()),
    assignChosen: (packageId: string) => void bulk.assignPrepaid(chosenIds, packageId, doneFor()),
  };
}

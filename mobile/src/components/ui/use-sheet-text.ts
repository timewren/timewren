import * as React from 'react';

type SheetText = {
  /** Det feltet viser. */
  text: string | undefined;
  /** Seneste `value` fra skærmen. */
  value: string | undefined;
  /** Indtastninger, som skærmen endnu ikke har sendt tilbage som `value`. */
  pending: string[];
};

export function typeText(state: SheetText, text: string): SheetText {
  return { ...state, text, pending: [...state.pending, text] };
}

/** En forsinket gentagelse af brugerens egen indtastning ignoreres; alt andet er skærmens valg og vises. */
export function receiveValue(state: SheetText, value: string | undefined): SheetText {
  const echo = value === undefined ? -1 : state.pending.indexOf(value);
  if (value === state.text || echo === -1)
    return { text: value, value, pending: [] };
  return { ...state, value, pending: state.pending.slice(echo + 1) };
}

/**
 * Holder teksten lokalt i et felt i et bundark. Arkets portal sender `value` videre
 * et render for sent, og så skriver React Native den gamle tekst tilbage i feltet,
 * så markøren flytter sig efter hvert tegn.
 *
 * Skærmen skal gemme det, der tastes: afviser den en indtastning ved at beholde sin
 * gamle `value`, viser feltet stadig det tastede.
 */
export function useSheetText(value: string | undefined, onChangeText?: (text: string) => void) {
  const [state, setState] = React.useState<SheetText>({ text: value, value, pending: [] });
  const current = state.value === value ? state : receiveValue(state, value);
  if (current !== state)
    setState(current);

  const handleChangeText = (text: string) => {
    if (value !== undefined)
      setState(previous => typeText(previous, text));
    onChangeText?.(text);
  };

  return { text: current.text, handleChangeText };
}

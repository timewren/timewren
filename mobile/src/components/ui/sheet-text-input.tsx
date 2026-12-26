import type { ComponentProps } from 'react';
import { BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { useSheetText } from './use-sheet-text';

export function SheetTextInput({ value, onChangeText, ...props }: ComponentProps<typeof BottomSheetTextInput>) {
  const { text, handleChangeText } = useSheetText(value, onChangeText);
  return <BottomSheetTextInput {...props} value={text} onChangeText={handleChangeText} />;
}

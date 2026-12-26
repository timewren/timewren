import {
  BottomSheetScrollView as GBottomSheetScrollView,
  BottomSheetView as GBottomSheetView,
} from '@gorhom/bottom-sheet';
import { withUniwind } from 'uniwind';
import { SheetTextInput } from './sheet-text-input';

/** @gorhom/bottom-sheet-komponenter med className-understøttelse. */
export const BottomSheetView = withUniwind(GBottomSheetView);
export const BottomSheetTextInput = withUniwind(SheetTextInput);
export const BottomSheetScrollView = withUniwind(GBottomSheetScrollView);

import type { DraftLine } from './invoice-lines-logic';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react-native';
import * as React from 'react';
import { View } from 'react-native';
import { Card, IconButton, Input, Text } from '~/components/ui';
import { isUnreadableNumber } from '~/lib/format';
import { translate } from '~/lib/i18n';
import { amountText, isMissingNumber } from './invoice-lines-logic';

export type DraftLineRowProps = {
  line: DraftLine;
  /** Beskrivelsen mangler, men linjen har indhold — serveren ville afvise den. */
  problem: boolean;
  first: boolean;
  last: boolean;
  onChange: (patch: Partial<DraftLine>) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
};

function numberError(value: string): string | undefined {
  return isMissingNumber(value) || isUnreadableNumber(value) ? translate('projects.error_number') : undefined;
}

/**
 * Én fakturalinje med beskrivelse, antal, pris og beløb. Delt mellem
 * redigeringen af en eksisterende kladde (`InvoiceLinesEditor`) og oprettelse
 * af en ny med egne linjer, så de to steder ikke kan komme til at se
 * forskellige ud.
 */
export function DraftLineRow({ line, problem, first, last, onChange, onRemove, onMove }: DraftLineRowProps) {
  return (
    <Card className="mb-2">
      <View className="mb-2 flex-row items-center gap-1">
        <View className="flex-1">
          <Input
            label={translate('invoices.line_description')}
            value={line.description}
            onChangeText={v => onChange({ description: v })}
            placeholder={translate('invoices.line_description')}
            error={problem ? translate('invoices.line_description_required') : undefined}
            testID={`line-desc-${line.id}`}
          />
        </View>
        <View className="flex-row">
          <IconButton icon={ArrowUp} label={translate('invoices.lines_move_up')} size={18} disabled={first} onPress={() => onMove(-1)} />
          <IconButton icon={ArrowDown} label={translate('invoices.lines_move_down')} size={18} disabled={last} onPress={() => onMove(1)} />
          <IconButton icon={Trash2} label={translate('invoices.lines_remove')} onPress={onRemove} testID={`line-remove-${line.id}`} />
        </View>
      </View>
      {/* Flugter fra toppen, så en fejltekst kun fylder nedad. Det kræver, at ingen label ombrydes. */}
      <View className="flex-row items-start gap-2">
        <View className="flex-1">
          <Input
            label={translate('invoices.line_quantity')}
            labelNumberOfLines={1}
            value={line.quantity}
            onChangeText={v => onChange({ quantity: v })}
            keyboardType="decimal-pad"
            error={numberError(line.quantity)}
            testID={`line-qty-${line.id}`}
          />
        </View>
        <View className="flex-1">
          <Input
            label={translate('invoices.line_unit_price')}
            labelNumberOfLines={1}
            value={line.unitPrice}
            onChangeText={v => onChange({ unitPrice: v })}
            keyboardType="decimal-pad"
            error={numberError(line.unitPrice)}
            testID={`line-price-${line.id}`}
          />
        </View>
        <View className="items-end">
          <Text className="mb-1 text-sm font-medium text-muted-foreground" tx="invoices.line_amount" />
          {/* Samme kant, luft og linjehøjde som `Input`, så beløbet står ud for tallene. */}
          <Text className="border border-transparent py-3 text-base/5 font-semibold text-foreground">{amountText([line])}</Text>
        </View>
      </View>
      {line.timeEntryId
        ? <Text className="text-xs text-muted-foreground" tx="invoices.line_from_entry" />
        : null}
    </Card>
  );
}

/* eslint-disable better-tailwindcss/no-unknown-classes */
import type { TextInputProps } from 'react-native';
import * as React from 'react';
import { I18nManager, TextInput as NTextInput, StyleSheet, View } from 'react-native';
import { tv } from 'tailwind-variants';

import { BottomSheetTextInput } from './bottom-sheet';
import colors from './colors';
import { InsideSheetContext } from './sheet-context';
import { Text } from './text';

const inputTv = tv({
  slots: {
    container: 'mb-2',
    label: 'mb-1 text-sm font-medium text-muted-foreground',
    input:
      'font-inter mt-0 rounded-xl border border-border bg-card px-4 py-3 text-base/5 font-medium text-foreground',
  },

  variants: {
    focused: {
      true: {
        input: 'border-ring',
      },
    },
    error: {
      true: {
        input: 'border-danger-600',
        label: 'text-danger-600 dark:text-danger-400',
      },
    },
    disabled: {
      true: {
        input: 'bg-neutral-200 text-muted-foreground dark:bg-neutral-700',
      },
    },
  },
  defaultVariants: {
    focused: false,
    error: false,
    disabled: false,
  },
});

export type NInputProps = {
  label?: string;
  /** Sæt den til 1, når felter står side om side og skal flugte. */
  labelNumberOfLines?: number;
  disabled?: boolean;
  error?: string;
} & TextInputProps;

export function Input({ ref, ...props }: NInputProps & { ref?: React.Ref<NTextInput | null> }) {
  const { label, labelNumberOfLines, error, testID, onBlur: onBlurProp, onFocus: onFocusProp, accessibilityLabel, accessibilityHint, ...inputProps } = props;
  const [isFocussed, setIsFocussed] = React.useState(false);
  // Et bundark flytter sig kun op over tastaturet, når feltet melder sit fokus til arket.
  const insideSheet = React.use(InsideSheetContext);
  const Field = (insideSheet ? BottomSheetTextInput : NTextInput) as typeof NTextInput;

  const onBlur = React.useCallback(
    (e: any) => {
      setIsFocussed(false);
      onBlurProp?.(e);
    },
    [onBlurProp],
  );

  const onFocus = React.useCallback(
    (e: any) => {
      setIsFocussed(true);
      onFocusProp?.(e);
    },
    [onFocusProp],
  );

  const styles = inputTv({
    error: Boolean(error),
    focused: isFocussed,
    disabled: Boolean(props.disabled),
  });

  return (
    <View className={styles.container()}>
      {label && (
        <Text
          testID={testID ? `${testID}-label` : undefined}
          className={styles.label()}
          numberOfLines={labelNumberOfLines}
          accessible={false}
        >
          {label}
        </Text>
      )}
      <Field
        testID={testID}
        ref={ref}
        placeholderTextColor={colors.neutral[400]}
        className={styles.input()}
        onBlur={onBlur}
        onFocus={onFocus}
        // Uden dette læser VoiceOver feltet som "tekstfelt" uden navn — 0 af 82
        // call sites satte selv en accessibilityLabel, så hele appens formularer var navnløse.
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint ?? error}
        {...inputProps}
        style={StyleSheet.flatten([
          { writingDirection: I18nManager.isRTL ? 'rtl' : 'ltr' },
          { textAlign: I18nManager.isRTL ? 'right' : 'left' },
          inputProps.style,
        ])}
      />
      {error && (
        <Text
          testID={testID ? `${testID}-error` : undefined}
          className="text-sm text-danger-600 dark:text-danger-400"
          accessible={false}
        >
          {error}
        </Text>
      )}
    </View>
  );
}

import * as React from 'react';
import { Platform } from 'react-native';
import { cleanup, render, screen } from '~/lib/test-utils';
import { Input } from './input';
import { InsideSheetContext } from './sheet-context';

jest.mock('@gorhom/bottom-sheet', () => {
  const React = require('react');
  const { TextInput } = require('react-native');
  return {
    ...jest.requireActual('@gorhom/bottom-sheet/mock'),
    BottomSheetTextInput: (props: object) => React.createElement(TextInput, { ...props, accessibilityHint: 'melder fokus til arket' }),
  };
});

const hint = () => screen.getByTestId('felt').props.accessibilityHint;

describe('tekstfelt i et bundark', () => {
  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
  });

  it.each(['ios', 'android'] as const)('melder sit fokus til arket på %s, så tastaturet ikke dækker det', (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    render(<InsideSheetContext value><Input testID="felt" /></InsideSheetContext>);
    expect(hint()).toBe('melder fokus til arket');
  });

  it('er et almindeligt felt uden for ark', () => {
    render(<Input testID="felt" />);
    expect(hint()).toBeUndefined();
  });
});

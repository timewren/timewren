import { receiveValue, typeText } from './use-sheet-text';

const start = { text: '', value: '', pending: [] };
const typed = (...texts: string[]) => texts.reduce(typeText, start);

describe('tekst i et felt i et bundark', () => {
  it('beholder det nyeste, når skærmens svar på tidligere tegn kommer for sent', () => {
    let state = receiveValue(typed('a', 'ab', 'abc'), 'a');
    expect(state).toEqual({ text: 'abc', value: 'a', pending: ['ab', 'abc'] });
    state = receiveValue(state, 'ab');
    expect(state.text).toBe('abc');
    expect(receiveValue(state, 'abc')).toEqual({ text: 'abc', value: 'abc', pending: [] });
  });

  it('viser skærmens egen værdi, også mens et svar mangler', () => {
    expect(receiveValue(typed('7', '7,'), '7,5')).toEqual({ text: '7,5', value: '7,5', pending: [] });
  });

  it('kan nulstilles til en tekst, der tidligere er tastet', () => {
    const settled = receiveValue(typed('a', '', 'a'), 'a');
    expect(receiveValue(settled, '').text).toBe('');
  });
});

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyRecurring, validateRecurring } from '~/features/recurring/recurring-form-logic';
import i18n from '~/lib/i18n';
import { resources } from '~/lib/i18n/resources';

let mockIsTimeWren = false;
jest.mock('~/features/server/server-config', () => Object.defineProperty(
  { ...jest.requireActual('~/features/server/server-config') },
  'isTimeWren',
  { get: () => mockIsTimeWren },
));

afterAll(() => i18n.changeLanguage('en'));

function texts(node: unknown, path = ''): [string, string][] {
  return typeof node === 'string'
    ? [[path, node]]
    : Object.entries(node as object).flatMap(([key, value]) => texts(value, `${path}.${key}`));
}

/** Decimaltegnet følger brand og sprog, så en tekst må ikke selv skrive "1,5" eller "1.5". */
it.each(Object.entries(resources))('ingen tekst på %s har et fast decimaltal', (_language, { translation }) => {
  expect(texts(translation).filter(([, text]) => /\d[.,]\d/.test(text))).toEqual([]);
});

/**
 * En pladsholder med ord skal oversættes, og et decimaltal skal følge talformatet, også når det står
 * som tekst i et udtryk. Rene formater som "08:00" må stå i koden.
 */
const HARDCODED_PLACEHOLDER = /placeholder=(?:"[^"]*(?:\p{L}|\d[.,]\d)|\{[^}]*['"`][^'"`(){}]*\d[.,]\d)/u;

it.each([
  ['placeholder="fx 5"', true],
  ['placeholder="1,5"', true],
  ['placeholder={isMinus ? \'−1.5\' : \'2.5\'}', true],
  ['placeholder="08:00"', false],
  ['placeholder={formatDecimalInput(1.5)}', false],
  ['placeholder={translate(\'hint\', { example: formatDecimalInput(1.5) })}', false],
])('kender en fast pladsholder: %s', (code, expected) => {
  expect(HARDCODED_PLACEHOLDER.test(code)).toBe(expected);
});

it('ingen pladsholder i koden har fast tekst eller fast decimaltal', () => {
  const src = join(__dirname, '..');
  const hardcoded = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
    .filter(file => HARDCODED_PLACEHOLDER.test(readFileSync(join(src, file), 'utf8')));
  expect(hardcoded).toEqual([]);
});

it.each([
  ['TimeTrack', 'da', '1,5'],
  ['TimeTrack', 'en', '1,5'],
  ['TimeWren', 'en', '1.5'],
])('eksemplet i fejlteksten følger talformatet i %s på %s', async (brand, language, example) => {
  mockIsTimeWren = brand === 'TimeWren';
  await i18n.changeLanguage(language);
  expect(validateRecurring({ ...emptyRecurring(), hours: '' }).hours).toContain(example);
});

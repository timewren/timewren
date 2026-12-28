import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ID = '01234567-89ab-cdef-0123-456789abcdef';
const OTHER = '11111111-89ab-cdef-0123-456789abcdef';
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kildekort-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true });
});

function save(map: object, bundle: string) {
  const [mapPath, bundlePath, outPath] = ['a.map', 'bundle', 'ud.map'].map(name => join(dir, name)) as [string, string, string];
  writeFileSync(mapPath, JSON.stringify(map));
  writeFileSync(bundlePath, bundle, 'latin1');
  execFileSync('node', [join(__dirname, 'save-source-map.mjs'), mapPath, bundlePath, outPath], { stdio: 'pipe' });
  return JSON.parse(readFileSync(outPath, 'utf8'));
}

const map = { version: 3, sources: ['a.ts'], mappings: 'AAAA' };

it('skriver appens debug-id i kildekortet', () => {
  expect(save(map, `\xC6\x1Ftekstsentry-dbid-${ID}mere`)).toEqual({ ...map, debugId: ID, debug_id: ID });
});

it.each([
  { name: 'et kort fra et andet build', input: { ...map, debugId: OTHER }, bundle: `sentry-dbid-${ID}`, message: 'andet byg' },
  { name: 'en app uden debug-id', input: map, bundle: 'tom', message: 'fandt 0' },
  { name: 'flere debug-id', input: map, bundle: `sentry-dbid-${ID} sentry-dbid-${OTHER}`, message: 'fandt 2' },
  { name: 'en fil, der ikke er et kildekort', input: {}, bundle: `sentry-dbid-${ID}`, message: 'ikke et kildekort' },
])('afviser $name', ({ input, bundle, message }) => {
  expect(() => save(input, bundle)).toThrow(message);
});

import { Buffer } from 'node:buffer';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

// App Store Connects egne koder: dansk hedder `da`, ikke `da-DK` (som er Google Plays).
const LOCALES = ['da', 'de-DE', 'en-US', 'es-ES'];
const LIMITS = { 'Name': 30, 'Subtitle': 30, 'Promotional text': 170, 'Keywords': 100, 'Description': 4000 };
type Field = keyof typeof LIMITS;
type Listing = Record<Field, string>;
const FIELDS = Object.keys(LIMITS) as Field[];
const EULA = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';

function parse(path: string): Record<string, Listing> {
  const sections = read(path).split(/^## /m).filter(s => s.startsWith('App Store: '));
  return Object.fromEntries(sections.map((section) => {
    const locale = /\(`([^`]+)`\)/.exec(section)![1];
    const fields = [...section.matchAll(/^\*\*(.+)\*\*\n\n```text\n([\s\S]*?)\n```/gm)].map(m => [m[1], m[2]]);
    return [locale, Object.fromEntries(fields)];
  }));
}

const timetrack = parse('docs/STORE-LISTING.md');
const timewren = parse('docs/STORE-LISTING-TIMEWREN.md');
const all = Object.entries({ timetrack, timewren })
  .flatMap(([app, listings]) => Object.entries(listings).map(([locale, listing]) => ({ app, locale, listing })));

it('covers every language of the app for both brands', () => {
  expect(Object.keys(timetrack).sort()).toEqual(LOCALES);
  expect(Object.keys(timewren).sort()).toEqual(LOCALES);
});

describe.each(all)('$app $locale', ({ listing }) => {
  it.each(FIELDS)('%s is filled in and within Apple\'s limit', (field) => {
    expect(listing[field].length).toBeGreaterThan(0);
    // Nøgleord måles i bytes for at være på den sikre side: æ, ü og ó fylder to.
    const size = field === 'Keywords' ? Buffer.byteLength(listing[field]) : listing[field].length;
    expect(size).toBeLessThanOrEqual(LIMITS[field]);
  });

  it('states no price, trial or free offer (3.1.1)', () => {
    const text = FIELDS.map(f => listing[f]).join('\n');
    // \p{L} i stedet for \b, som ikke regner æ, ø og å for bogstaver ("kr" i "kræver").
    expect(text).not.toMatch(/[€$£]|(?<!\p{L})(?:DKK|EUR|USD|kr|free|trial|gratis|kostenlos\p{L}*|prøve\p{L}*|Testphase|Probe\p{L}*|prueba)(?!\p{L})/iu);
  });

  it('uses no dash as punctuation outside the app name', () => {
    expect(FIELDS.filter(f => f !== 'Name').map(f => listing[f]).join('\n')).not.toMatch(/—| – /);
  });

  it('links to the same Terms of Use as the app', () => {
    expect(listing.Description).toContain(`(EULA): ${EULA}\n`);
    expect(read('src/features/more/links.ts')).toContain(`'${EULA}'`);
  });

  it('does not waste keywords on words from the name and subtitle', () => {
    const used = `${listing.Name} ${listing.Subtitle}`.toLowerCase().split(/\P{L}+/u);
    const keywords = listing.Keywords.split(',');
    expect(keywords.filter(k => k.split(' ').some(word => used.includes(word)))).toEqual([]);
    expect(new Set(keywords).size).toBe(keywords.length);
    expect(listing.Keywords).not.toMatch(/, | ,/);
  });
});

describe('timeWren on Google Play', () => {
  const play = read('docs/STORE-LISTING-TIMEWREN.md').split(/^## Google Play$/m)[1];
  const replacements = [...play.matchAll(/^### .+ \(`([^`]+)`\)\n\n```text\n(.+)\n(.+)\n```$/gm)].map(m => m.slice(1));

  it('has replacement lines for every language', () => {
    expect(replacements.map(([locale]) => locale).sort()).toEqual(['da-DK', 'de-DE', 'en-US', 'es-ES']);
  });

  it.each(replacements)('%s mentions nothing from Apple once the two lines are replaced', (locale, payment, terms) => {
    const lines = timewren[locale === 'da-DK' ? 'da' : locale].Description.split('\n');
    const text = lines.map((line) => {
      if (line.startsWith('• ') && line.includes('Apple'))
        return payment;
      return line.includes('(EULA)') ? terms : line;
    }).join('\n');
    expect(text).toContain(payment);
    expect(terms).toMatch(/: https:\/\/timewren\.com\/terms$/);
    expect(text).toContain(terms);
    expect(text).not.toMatch(/apple|app store|EULA|—| – /i);
    expect(text.length).toBeLessThanOrEqual(4000);
  });
});

describe('timeTrack upload files match docs/STORE-LISTING.md', () => {
  const info = JSON.parse(read('store.config.json')).apple.info;

  it('has the same locales', () => {
    const dirs = readdirSync(join(root, 'fastlane/metadata'), { withFileTypes: true });
    expect(dirs.filter(d => d.isDirectory() && d.name !== 'android').map(d => d.name).sort()).toEqual(LOCALES);
    expect(Object.keys(info).sort()).toEqual(LOCALES);
  });

  it.each(LOCALES)('%s', (locale) => {
    const files = { 'Name': 'name', 'Subtitle': 'subtitle', 'Promotional text': 'promotional_text', 'Keywords': 'keywords', 'Description': 'description' };
    const fastlane = Object.fromEntries(FIELDS.map(f => [f, read(`fastlane/metadata/${locale}/${files[f]}.txt`).trimEnd()]));
    expect(fastlane).toEqual(timetrack[locale]);
    const eas = info[locale];
    expect({ 'Name': eas.title, 'Subtitle': eas.subtitle, 'Promotional text': eas.promoText, 'Keywords': eas.keywords.join(','), 'Description': eas.description })
      .toEqual(timetrack[locale]);
  });
});

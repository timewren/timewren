import type { Language } from './resources';
import type * as I18n from '~/lib/i18n';
import type * as Storage from '~/lib/storage';
import { getLocales } from 'expo-localization';
import { timewren } from '../../../config/brands';
import { detectLanguage } from './detect-language';

const mockConstants: { expoConfig: { extra: Record<string, unknown> } } = { expoConfig: { extra: {} } };
jest.mock('expo-constants', () => ({ __esModule: true, default: mockConstants }));
jest.mock('expo-secure-store', () => ({ getItem: () => null }));

const supported: Language[] = ['da', 'en', 'de', 'es'];
const locales = (...codes: string[]) => codes.map(languageCode => ({ languageCode }));

describe('detectLanguage', () => {
  it('[fr, en] giver engelsk i begge brands, ikke dansk', () => {
    expect(detectLanguage(locales('fr', 'en'), supported, false)).toBe('en');
    expect(detectLanguage(locales('fr', 'en'), supported, true)).toBe('en');
  });

  it('[fr] falder tilbage til dansk i TimeTrack og engelsk i TimeWren', () => {
    expect(detectLanguage(locales('fr'), supported, false)).toBe('da');
    expect(detectLanguage(locales('fr'), supported, true)).toBe('en');
  });

  it('[de] giver tysk i begge brands', () => {
    expect(detectLanguage(locales('de'), supported, false)).toBe('de');
    expect(detectLanguage(locales('de'), supported, true)).toBe('de');
  });

  it('tager det første understøttede sprog i listens rækkefølge', () => {
    expect(detectLanguage(locales('sv', 'es', 'da'), supported, true)).toBe('es');
    expect(detectLanguage(locales('nl', 'da', 'en'), supported, true)).toBe('da');
  });

  it('tom liste og manglende sprogkode giver brandets standard', () => {
    expect(detectLanguage([], supported, false)).toBe('da');
    expect(detectLanguage([{ languageCode: null }, {}], supported, true)).toBe('en');
  });
});

describe('i18n ved opstart', () => {
  afterEach(() => {
    mockConstants.expoConfig.extra = {};
    jest.mocked(getLocales).mockReset();
  });

  /** i18n som appen starter den: brand, enhedens sprog og gemt valg læses én gang ved init. */
  function startLanguage(extra: Record<string, unknown>, codes: string[], saved?: string) {
    mockConstants.expoConfig.extra = extra;
    jest.mocked(getLocales).mockReturnValue(locales(...codes) as ReturnType<typeof getLocales>);
    let language = '';
    jest.isolateModules(() => {
      const { storage } = require('~/lib/storage') as typeof Storage;
      jest.mocked(storage.getString).mockImplementation(key => (key === 'local' ? saved : undefined));
      language = (require('~/lib/i18n') as typeof I18n).default.language;
    });
    return language;
  }

  it('en fransk enhed starter TimeWren på engelsk', () => {
    expect(startLanguage({ timewren }, ['fr'])).toBe('en');
  });

  it('en fransk enhed starter TimeTrack på dansk', () => {
    expect(startLanguage({}, ['fr'])).toBe('da');
  });

  it('[fr, de] starter på tysk', () => {
    expect(startLanguage({ timewren }, ['fr', 'de'])).toBe('de');
  });

  it('et gemt sprogvalg i appen vinder over enhedens sprog', () => {
    expect(startLanguage({ timewren }, ['fr', 'en'], 'da')).toBe('da');
    expect(startLanguage({}, ['de'], 'es')).toBe('es');
  });
});

import type { ActivityPicker } from './activity-logic';
import { activityAfterProjectChange, allowedActivityTypes, isActivityAllowed, NO_PROJECT_KEY, rememberActivity, withActivity } from './activity-logic';

const picker: ActivityPicker = {
  types: [
    { id: 'meet', name: 'Møder', color: '#f59e0b' },
    { id: 'adv', name: 'Rådgivning', color: '#3b82f6' },
    { id: 'adm', name: 'Administration', color: null },
  ],
  allowedByProject: { p1: ['adv'], p2: [] },
};

describe('allowedActivityTypes', () => {
  it('returns all types without a project or without a list', () => {
    expect(allowedActivityTypes(picker, null).map(t => t.id)).toEqual(['meet', 'adv', 'adm']);
    expect(allowedActivityTypes(picker, 'p9').map(t => t.id)).toEqual(['meet', 'adv', 'adm']);
    expect(allowedActivityTypes(picker, 'p2').map(t => t.id)).toEqual(['meet', 'adv', 'adm']);
  });

  it('limits to the project allow-list', () => {
    expect(allowedActivityTypes(picker, 'p1').map(t => t.id)).toEqual(['adv']);
    expect(isActivityAllowed(picker, 'p1', 'meet')).toBe(false);
    expect(isActivityAllowed(picker, 'p1', 'adv')).toBe(true);
  });

  it('returns nothing before the picker has loaded', () => {
    expect(allowedActivityTypes(undefined, 'p1')).toEqual([]);
  });
});

describe('activityAfterProjectChange', () => {
  it('keeps an allowed choice', () => {
    expect(activityAfterProjectChange({ picker, projectId: 'p1', current: 'adv', lastUsed: null })).toBe('adv');
  });

  it('drops a choice the new project does not allow and falls back to last used', () => {
    expect(activityAfterProjectChange({ picker, projectId: 'p1', current: 'meet', lastUsed: 'adv' })).toBe('adv');
    expect(activityAfterProjectChange({ picker, projectId: 'p1', current: 'meet', lastUsed: 'adm' })).toBeNull();
  });

  it('prefills the last used type when nothing is chosen', () => {
    expect(activityAfterProjectChange({ picker, projectId: null, current: null, lastUsed: 'adm' })).toBe('adm');
  });

  it('leaves the choice alone when the types are unknown (offline or old server)', () => {
    expect(activityAfterProjectChange({ picker: undefined, projectId: 'p1', current: 'meet', lastUsed: 'adv' })).toBe('meet');
  });
});

describe('organisationens standardtype', () => {
  const withDefault: ActivityPicker = { ...picker, types: picker.types.map(t => ({ ...t, isDefault: t.id === 'adm' })) };

  it('forvælges efter det valgte og det sidst brugte', () => {
    expect(activityAfterProjectChange({ picker: withDefault, projectId: null, current: null, lastUsed: null, useDefault: true })).toBe('adm');
    expect(activityAfterProjectChange({ picker: withDefault, projectId: null, current: null, lastUsed: 'meet', useDefault: true })).toBe('meet');
  });

  it('forvælges ikke, når projektet ikke tillader den, eller når en post redigeres', () => {
    expect(activityAfterProjectChange({ picker: withDefault, projectId: 'p1', current: null, lastUsed: null, useDefault: true })).toBeNull();
    expect(activityAfterProjectChange({ picker: withDefault, projectId: null, current: null, lastUsed: null })).toBeNull();
  });
});

describe('withActivity', () => {
  it('adds the id only when set', () => {
    expect(withActivity({ hours: 1 }, 'adv')).toEqual({ hours: 1, activityTypeId: 'adv' });
    expect(withActivity({ hours: 1 }, null)).toEqual({ hours: 1 });
    expect(withActivity({ hours: 1 }, undefined)).not.toHaveProperty('activityTypeId');
  });
});

describe('rememberActivity', () => {
  it('stores per project and removes on null', () => {
    const a = rememberActivity({}, 'p1', 'adv');
    expect(a).toEqual({ p1: 'adv' });
    const b = rememberActivity(a, null, 'adm');
    expect(b).toEqual({ p1: 'adv', [NO_PROJECT_KEY]: 'adm' });
    expect(rememberActivity(b, 'p1', null)).toEqual({ [NO_PROJECT_KEY]: 'adm' });
    expect(a).toEqual({ p1: 'adv' });
  });
});

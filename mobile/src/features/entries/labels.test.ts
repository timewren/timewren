import { entryContextLabel } from './labels';

describe('entryContextLabel', () => {
  it('shows the activity before the tags', () => {
    expect(entryContextLabel({
      project: { name: 'Website', client: { name: 'Acme' } },
      activityType: { name: 'Møder' },
      tags: [{ name: 'Haster' }],
    })).toBe('Website · Acme · Møder, Haster');
  });

  it('works without an activity', () => {
    expect(entryContextLabel({ client: { name: 'Acme' }, activityType: null })).toBe('Acme');
  });
});

import { emptyProject, toProjectInput, validateProject } from './project-form-logic';

describe('project-form-logic', () => {
  it('validateProject', () => {
    expect(validateProject(emptyProject(null))).toHaveProperty('name');
    expect(validateProject({ ...emptyProject('c1'), name: 'Projekt' })).toEqual({});
    expect(validateProject({ ...emptyProject('c1'), name: 'Projekt', hourlyRate: 'x' })).toHaveProperty('hourlyRate');
    expect(validateProject({ ...emptyProject('c1'), name: 'Projekt', fixedPrice: '10.000' })).toHaveProperty('fixedPrice');
    expect(validateProject({ ...emptyProject('c1'), name: 'Projekt', monthlyBudgetHours: '12,5' })).toEqual({});
  });

  it('toProjectInput: intern projekt uden kunde, tal normaliseres', () => {
    const input = toProjectInput({ ...emptyProject(null), name: ' P ', hourlyRate: '900,5', description: '' }, undefined);
    expect(input.clientId).toBeNull();
    expect(input.name).toBe('P');
    expect(input.hourlyRate).toBe('900.5');
    expect(input.fixedPrice).toBeUndefined();
    expect(input.description).toBeUndefined();
    expect(input.status).toBe('active');
  });

  it('toProjectInput: en redigering beholder samlet budget og datoer, som formularen ikke viser', () => {
    // `projects.update` erstatter hele rækken: udeladte felter bliver slettet.
    const existing = {
      budgetHours: '120.00',
      startDate: new Date('2026-10-01T00:00:00.000Z'),
      endDate: null,
    } as Parameters<typeof toProjectInput>[1];
    const input = toProjectInput({ ...emptyProject('c1'), name: 'Projekt' }, existing);
    expect(input.budgetHours).toBe('120.00');
    expect(input.startDate).toBe('2026-10-01T00:00:00.000Z');
    expect(input.endDate).toBeUndefined();
  });
});

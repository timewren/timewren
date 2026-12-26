import { emptyPrepaid, prepaidValuesFrom, toPrepaidEditInput, toPrepaidInput, validatePrepaid } from './prepaid-form-logic';

const VALID = { ...emptyPrepaid('c1'), name: '10 timer', totalHours: '10', hourlyRate: '850' };

describe('prepaid-form-logic', () => {
  it('validatePrepaid spejler backendens grænser', () => {
    const errors = validatePrepaid(emptyPrepaid(null));
    expect(errors).toHaveProperty('name');
    expect(errors).toHaveProperty('clientId');
    expect(errors).toHaveProperty('totalHours');
    expect(errors).toHaveProperty('hourlyRate');
    expect(validatePrepaid(VALID)).toEqual({});
    expect(validatePrepaid({ ...VALID, totalHours: '0' })).toHaveProperty('totalHours');
    expect(validatePrepaid({ ...VALID, hourlyRate: '0' })).toEqual({});
    expect(validatePrepaid({ ...VALID, hourlyRate: '-1' })).toHaveProperty('hourlyRate');
    expect(validatePrepaid({ ...VALID, expiryDate: '06-12-2026' })).toHaveProperty('expiryDate');
    expect(validatePrepaid({ ...VALID, expiryDate: '2026-12-06' })).toEqual({});
  });

  it('toPrepaidInput: tal som numbers, købsdato = i dag', () => {
    const input = toPrepaidInput({ ...VALID, totalHours: '7,5', expiryDate: '', autoDeduct: false }, new Date('2026-09-06T10:00:00'));
    expect(input.totalHours).toBe(7.5);
    expect(input.hourlyRate).toBe(850);
    expect(input.purchaseDate).toBe('2026-09-06');
    expect(input.expiryDate).toBeUndefined();
    expect(input.autoDeduct).toBe(false);
    expect(input.clientId).toBe('c1');
  });

  it('toPrepaidInput: overtræksregel og klipstørrelse', () => {
    expect(toPrepaidInput(VALID)).toMatchObject({ overdraftPolicy: 'block', clipSizeMinutes: null });
    expect(toPrepaidInput({ ...VALID, overdraftPolicy: 'invoice', clipSizeMinutes: '15' })).toMatchObject({ overdraftPolicy: 'invoice', clipSizeMinutes: 15 });
    expect(toPrepaidInput({ ...VALID, clipSizeMinutes: '999' }).clipSizeMinutes).toBeNull();
  });

  it('prepaidValuesFrom: et eksisterende kort kan gemmes uændret', () => {
    const pkg = {
      name: 'Support 2026',
      clientId: 'c1',
      totalHours: '20.00',
      hourlyRate: '850.50',
      expiryDate: new Date('2026-12-31T00:00:00'),
      description: null,
      autoDeduct: false,
      overdraftPolicy: 'allow',
      clipSizeMinutes: 30,
    } as unknown as Parameters<typeof prepaidValuesFrom>[0];
    const values = prepaidValuesFrom(pkg);
    expect(values).toMatchObject({ totalHours: '20', hourlyRate: '850,5', expiryDate: '2026-12-31', overdraftPolicy: 'allow', clipSizeMinutes: '30', autoDeduct: false });
    expect(validatePrepaid(values)).toEqual({});
    expect(toPrepaidInput(values)).toMatchObject({ totalHours: 20, hourlyRate: 850.5, clipSizeMinutes: 30, overdraftPolicy: 'allow' });
  });

  describe('datoer ved redigering, uafhængigt af telefonens tidszone', () => {
    // Web gemmer YYYY-MM-DD som UTC-midnat (`new Date('2026-12-31')`), og
    // fornyelse gemmer købsdatoen som et øjeblik (`new Date()`). 23:30Z er
    // næste dag i Danmark, så den lokale kalenderdag ville flytte købsdatoen.
    // Samme fil er kørt med TZ=America/New_York (se PR-beskrivelsen).
    const pkg = {
      name: 'Support 2026',
      clientId: 'c1',
      totalHours: '20.00',
      hourlyRate: '850.00',
      purchaseDate: '2026-01-01T23:30:00.000Z',
      expiryDate: '2026-12-31T00:00:00.000Z',
      description: null,
      autoDeduct: true,
      overdraftPolicy: 'block',
      clipSizeMinutes: null,
    } as unknown as Parameters<typeof prepaidValuesFrom>[0] & { purchaseDate: string; expiryDate: string };

    it('viser udløbsdatoen som den kalenderdag, web gemte', () => {
      expect(prepaidValuesFrom(pkg).expiryDate).toBe('2026-12-31');
    });

    it('sender købs- og udløbsdato uændret tilbage ved en navnerettelse', () => {
      const values = { ...prepaidValuesFrom(pkg), name: 'Support 2026 (rettet)' };
      expect(toPrepaidEditInput(values, pkg)).toMatchObject({
        name: 'Support 2026 (rettet)',
        purchaseDate: '2026-01-01T23:30:00.000Z',
        expiryDate: '2026-12-31T00:00:00.000Z',
      });
    });

    it('sender en ændret udløbsdato som den indtastede dag', () => {
      const values = { ...prepaidValuesFrom(pkg), expiryDate: '2027-06-30' };
      expect(toPrepaidEditInput(values, pkg).expiryDate).toBe('2027-06-30');
      expect(toPrepaidEditInput({ ...values, expiryDate: '' }, { ...pkg, expiryDate: null }).expiryDate).toBeUndefined();
    });
  });

  it('prepaidValuesFrom: ukendt regel falder tilbage til afvis', () => {
    const pkg = { name: 'X', clientId: 'c1', totalHours: '1', hourlyRate: '0', expiryDate: null, description: '', autoDeduct: true, overdraftPolicy: 'weird', clipSizeMinutes: null } as unknown as Parameters<typeof prepaidValuesFrom>[0];
    expect(prepaidValuesFrom(pkg)).toMatchObject({ overdraftPolicy: 'block', clipSizeMinutes: '', expiryDate: '' });
  });
});

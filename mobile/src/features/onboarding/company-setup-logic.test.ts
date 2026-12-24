import { applyCvrToCompany, EMPTY_COMPANY, toCompanyInput } from './company-setup-logic';

const COMPANY = {
  cvrNumber: '39413892',
  name: 'Mahope',
  address: 'Testvej 1, 2 tv',
  city: 'Aarhus C',
  postalCode: '8000',
  country: 'Danmark',
  status: 'Aktiv',
  phoneNumber: '12345678',
  email: 'info@mahope.dk',
};

describe('company-setup-logic', () => {
  it('applyCvrToCompany: udfylder en tom formular fra opslaget', () => {
    expect(applyCvrToCompany(EMPTY_COMPANY, COMPANY)).toEqual({
      name: 'Mahope',
      email: 'info@mahope.dk',
      cvrNumber: '39413892',
      address: 'Testvej 1, 2 tv',
      postalCode: '8000',
      city: 'Aarhus C',
    });
  });

  it('applyCvrToCompany: overskriver aldrig det, brugeren har tastet', () => {
    const typed = { ...EMPTY_COMPANY, name: 'Mit firma', email: 'mig@firma.dk', city: 'Odense', cvrNumber: '39 41 38 92' };
    const patch = applyCvrToCompany(typed, COMPANY);
    expect(patch.name).toBe('Mit firma');
    expect(patch.email).toBe('mig@firma.dk');
    expect(patch.city).toBe('Odense');
    expect(patch.address).toBe('Testvej 1, 2 tv');
    // CVR-nummeret normaliseres til opslagets.
    expect(patch.cvrNumber).toBe('39413892');
  });

  it('applyCvrToCompany: opslag uden e-mail giver tom e-mail, ikke "undefined"', () => {
    const patch = applyCvrToCompany(EMPTY_COMPANY, { ...COMPANY, email: undefined } as never);
    expect(patch.email).toBe('');
  });

  it('toCompanyInput: trimmer og udelader tomme valgfrie felter', () => {
    const input = toCompanyInput({ ...EMPTY_COMPANY, name: ' Mahope ', email: ' a@b.dk ', cvrNumber: ' ', address: 'Vej 1' });
    expect(input).toEqual({
      name: 'Mahope',
      email: 'a@b.dk',
      cvrNumber: undefined,
      address: 'Vej 1',
      postalCode: undefined,
      city: undefined,
    });
  });
});

import type { RouterInputs, RouterOutputs } from '~/api/app-router';
import { blankToUndefined } from '~/features/clients/client-logic';

type CvrCompany = NonNullable<RouterOutputs['integrations']['cvrLookup']>;
type CompanyInput = RouterInputs['onboarding']['saveCompanyProfile'];

export type CompanyValues = {
  name: string;
  email: string;
  cvrNumber: string;
  address: string;
  postalCode: string;
  city: string;
};

export const EMPTY_COMPANY: CompanyValues = {
  name: '',
  email: '',
  cvrNumber: '',
  address: '',
  postalCode: '',
  city: '',
};

/**
 * Udfyld tomme felter fra et CVR-opslag — overskriv aldrig noget brugeren har tastet
 * (samme regel som kundeformularen, `applyCvr`). CVR-nummeret sættes til opslagets
 * normaliserede nummer.
 */
export function applyCvrToCompany(values: CompanyValues, company: CvrCompany): CompanyValues {
  return {
    name: values.name.trim() ? values.name : company.name,
    email: values.email.trim() ? values.email : (company.email ?? ''),
    cvrNumber: company.cvrNumber || values.cvrNumber,
    address: values.address.trim() ? values.address : company.address,
    postalCode: values.postalCode.trim() ? values.postalCode : company.postalCode,
    city: values.city.trim() ? values.city : company.city,
  };
}

/** Input til `onboarding.saveCompanyProfile`: tomme valgfrie felter udelades. */
export function toCompanyInput(v: CompanyValues): CompanyInput {
  return {
    name: v.name.trim(),
    email: v.email.trim(),
    cvrNumber: blankToUndefined(v.cvrNumber),
    address: blankToUndefined(v.address),
    postalCode: blankToUndefined(v.postalCode),
    city: blankToUndefined(v.city),
  };
}

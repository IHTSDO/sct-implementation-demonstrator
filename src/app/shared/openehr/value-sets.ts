import { OptCodeSet } from './opt-model';

const anyOf = (codes: string[]) => codes.map((code) => `<< ${code}`).join(' OR ');

/**
 * ECL equivalents of the FHIR value sets the sample templates point at. Terminology servers
 * do not always hold these ValueSet resources, but any SNOMED CT server can run the ECL.
 * Taken from the `compose` of IPS 2.0.0 and FHIR R4.
 */
export const VALUE_SET_ECL: Record<string, string> = {
  'http://hl7.org/fhir/uv/ips/ValueSet/problems-uv-ips':
    '(< 404684003 |Clinical finding| OR < 243796009 |Situation with explicit context| OR < 272379006 |Event| OR << 160245001 |No current problems or disability|)',
  'http://hl7.org/fhir/uv/ips/ValueSet/allergies-intolerances-uv-ips':
    '(< 105590001 |Substance| OR < 373873005 |Pharmaceutical / biologic product| OR < 420134006 |Propensity to adverse reaction| OR << 716186003 |No known allergy|)',
  'http://hl7.org/fhir/uv/ips/ValueSet/allergy-reaction-uv-ips': `(${anyOf([
    '4386001', '9826008', '23924001', '24079001', '31996006', '39579001', '41291007', '43116000', '49727002', '51599000', '62315008',
    '70076002', '73442001', '76067001', '91175000', '126485001', '162290004', '195967001', '247472004', '267036007', '271757001',
    '271759003', '271807003', '410430005', '418363000', '422400008', '422587007', '698247007', '702809001', '768962006', '781682005',
  ])})`,
  'http://hl7.org/fhir/ValueSet/body-site': '<< 442083009 |Anatomical or acquired body structure|',
};

/** SNOMED CT ECL for an external code set, or null when it cannot be expressed. */
export function eclForCodeSet(cs: OptCodeSet | undefined): string | null {
  if (cs?.kind !== 'external') return null;
  if (cs.reference?.ecl) return cs.reference.ecl;
  const url = cs.reference?.valueSetUrl?.split('|')[0];
  return url ? VALUE_SET_ECL[url] ?? null : null;
}

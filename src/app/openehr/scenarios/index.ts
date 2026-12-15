import { extractLinks } from '../../shared/openehr/json-links';
import { ALLERGY } from './allergy';
import { DIAGNOSIS } from './diagnosis';
import { PHYSICAL_EXAM } from './physical-exam';
import { Scenario } from './scenario.model';
import { VITAL_SIGNS } from './vital-signs';

export const SCENARIOS: Scenario[] = [VITAL_SIGNS, DIAGNOSIS, ALLERGY, PHYSICAL_EXAM];

export const scenarioForTemplate = (templateId: string): Scenario | undefined => SCENARIOS.find((s) => s.templateId === templateId);

/** Clean JSON for both sides, plus where each item appears in it. */
export function prepareScenario(s: Scenario) {
  const openehr = extractLinks(s.openehr);
  const fhir = extractLinks(s.fhir);
  for (const item of s.items) {
    for (const p of item.fhirPointers ?? []) fhir.pointers.set(item.id, [...(fhir.pointers.get(item.id) ?? []), p]);
  }
  return { openehrJson: openehr.json, openehrPointers: openehr.pointers, fhirJson: fhir.json, fhirPointers: fhir.pointers };
}

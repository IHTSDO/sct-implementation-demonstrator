/**
 * Operational templates shipped with the demo (assets/openehr/templates). To add one, copy the
 * file, append an entry, add `templates.<key>` to the openehr i18n files and document its origin
 * and licence in assets/openehr/templates/SOURCES.md.
 */
export interface OpenehrTemplateConfig {
  /** URL segment and file name without extension. */
  id: string;
  /** Translation key under `templates`. */
  key: string;
  label: string;
  source: string;
  sourceUrl?: string;
  licence: string;
}

export const templateFile = (id: string): string => `${id}.opt`;

const CKM_LICENCE = 'CC BY-SA 4.0';
const FERRO = 'openEHR CKM export (via FerroHEALTH/FerroEHR)';

export const OPENEHR_TEMPLATES: OpenehrTemplateConfig[] = [
  { id: 'vital-signs-monitoring', key: 'vitalSignsMonitoring', label: 'Vital signs monitoring', source: 'CaboLabs openEHR-SDK', sourceUrl: 'https://github.com/CaboLabs/openEHR-SDK', licence: 'Apache-2.0 (template), CC BY-SA 4.0 (archetypes)' },
  { id: 'ips-problem-list', key: 'ipsProblemList', label: 'IPS Problem List', source: FERRO, sourceUrl: 'https://ckm.openehr.org/ckm/templates/1013.26.1363', licence: CKM_LICENCE },
  { id: 'ips-allergies-and-intolerances', key: 'ipsAllergies', label: 'IPS Allergies and Intolerances', source: FERRO, sourceUrl: 'https://ckm.openehr.org/ckm/templates/1013.26.1365', licence: CKM_LICENCE },
  { id: 'physical-examination', key: 'physicalExamination', label: 'Physical examination', source: 'Anne Højen, built from openEHR CKM archetypes', sourceUrl: 'https://ckm.openehr.org/ckm/archetypes/1013.1.6153', licence: 'Apache-2.0 (template), CC BY-SA 4.0 (archetypes)' },
  { id: 'vital-signs-ckm', key: 'vitalSignsCkm', label: 'Vital signs (CKM)', source: FERRO, sourceUrl: 'https://ckm.openehr.org/ckm/', licence: CKM_LICENCE },
  { id: 'ehrn-vital-signs', key: 'ehrnVitalSigns', label: 'EHRN Vital signs (EHRbase)', source: 'EHRbase openEHR_SDK', sourceUrl: 'https://github.com/ehrbase/openEHR_SDK', licence: 'Apache-2.0 (template), CC BY-SA (archetypes)' },
  { id: 'psychotherapy-note', key: 'psychotherapyNote', label: 'Psychotherapy note', source: 'CaboLabs EHRServer', sourceUrl: 'https://github.com/ppazos/cabolabs-ehrserver', licence: 'Apache-2.0' },
  { id: 'teaching-edge-cases', key: 'teachingEdgeCases', label: 'Teaching edge cases (synthetic)', source: 'Anne Højen, synthetic teaching template', sourceUrl: 'https://github.com/aHoejen/snomed-in-openehr', licence: 'Apache-2.0' },
];

import { OptNode, OptTemplate } from './opt-model';

/** "openEHR-EHR-OBSERVATION.blood_pressure.v2" -> "OBSERVATION.blood_pressure.v2" */
export const shortArchetype = (id: string | null): string => id?.replace(/^[^-]+-[^-]+-(?=[A-Z_]+\.)/, '') ?? '';

/** Public page of a SNOMED CT or LOINC code, or null for other terminologies. */
export function codeUrl(family: string | null | undefined, code: string): string | null {
  if (/^SNOMED/i.test(family ?? '') && /^\d+$/.test(code)) return `https://browser.ihtsdotools.org/?perspective=full&conceptId1=${code}&edition=MAIN&languages=en`;
  if (/^(LOINC|LNC)/i.test(family ?? '') && /^\d+-\d$/.test(code)) return `https://loinc.org/${code}/`;
  return null;
}

export const familyShort = (family: string): string => (family === 'SNOMED CT' ? 'SCT' : family);
export const familyClass = (family: string): string => (family === 'SNOMED CT' ? 'sct' : family === 'LOINC' ? 'loinc' : 'other');

export interface ArchetypeRoot {
  node: OptNode;
  /** The archetype root this one sits in; null for the template's own root. */
  parent: OptNode | null;
}

/** Archetypes of a template in tree order; the first one is the template's root. */
export function archetypeRoots(template: OptTemplate): ArchetypeRoot[] {
  const byId = new Map(template.nodes.map((n) => [n.id, n]));
  return template.nodes
    .filter((n) => n.kind === 'archetype_root')
    .map((node) => ({ node, parent: byId.get(byId.get(node.parentId ?? '')?.archetypeRootRef ?? '') ?? null }));
}

/** Find a node by archetype and archetype path; `instance` names the copy when an archetype is used twice. */
export function findNode(template: OptTemplate, archetypeId: string, path: string, instance?: string): OptNode | null {
  const name = (id: string | null) => template.nodes.find((n) => n.id === id)?.name;
  return template.nodes.find((n) => n.archetypeRootId === archetypeId && n.archetypePath === path && (!instance || name(n.archetypeRootRef) === instance)) ?? null;
}

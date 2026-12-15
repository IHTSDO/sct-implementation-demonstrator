import { SCENARIOS, prepareScenario } from '../../../openehr/scenarios';
import { OPENEHR_TEMPLATES } from '../../../openehr/openehr-templates.config';
import { JsonValue } from '../json-links';
import { loadTestTemplate } from '../openehr-testing';
import { buildComposition, readComposition } from './composition';
import { FormInstance, allFields, buildFormModel, fieldError, hasValue, missingRequired, newInstance } from './form-model';

const TIME = '2026-12-15T09:00:00+01:00';
const field = (root: FormInstance, name: string) => allFields(root).find((f) => f.def.name === name)!;

/** Every recorded value of a canonical JSON document, as comparable text. */
function values(json: JsonValue, out: string[] = []): string[] {
  if (Array.isArray(json)) json.forEach((x) => values(x, out));
  else if (json && typeof json === 'object') {
    if (json._type === 'ELEMENT') {
      const v = json.value;
      out.push([json.archetype_node_id, v.defining_code?.code_string ?? v.symbol?.defining_code?.code_string ?? v.magnitude ?? v.numerator ?? v.value].join('|'));
    } else Object.values(json).forEach((x) => values(x, out));
  }
  return out;
}

describe('openEHR form', () => {
  it('builds a form for every template shipped with the demo', async () => {
    for (const c of OPENEHR_TEMPLATES) {
      const t = await loadTestTemplate(c.id);
      const root = newInstance(buildFormModel(t));
      expect(allFields(root).length).withContext(c.id).toBeGreaterThan(0);
      expect(buildComposition(root, { template: t, time: TIME })).withContext(c.id).toBeNull();
    }
  });

  for (const s of SCENARIOS) {
    it(`reads and rebuilds the recorded data of ${s.id}`, async () => {
      const t = await loadTestTemplate(s.templateId);
      const source = prepareScenario(s).openehrJson;
      const root = readComposition(buildFormModel(t), source);
      const rebuilt = buildComposition(root, { template: t, time: TIME })!;
      expect(rebuilt['_type']).toBe(source._type);
      expect(values(rebuilt).sort()).toEqual(values(source).sort());
      expect(allFields(root).filter(fieldError)).toEqual([]);
    });
  }

  it('records local answers, with suggested SNOMED CT mappings only when asked to', async () => {
    const t = await loadTestTemplate('vital-signs-monitoring');
    const root = newInstance(buildFormModel(t));
    const position = field(root, 'Position');
    position.value = { code: 'at1001' };
    const coded = (suggestedMappings: boolean) => JSON.stringify(buildComposition(root, { template: t, time: TIME, suggestedMappings }));
    expect(coded(false)).toContain('at1001');
    expect(coded(false)).not.toContain('33586001');
    expect(coded(true)).toContain('33586001');
  });

  it('checks ranges and required items', async () => {
    const t = await loadTestTemplate('vital-signs-monitoring');
    const root = newInstance(buildFormModel(t));
    expect(missingRequired(root).length).toBe(0);
    const systolic = field(root, 'Systolic');
    systolic.value = { number: 120, units: 'mm[Hg]' };
    expect(fieldError(systolic)).toBeNull();
    systolic.value.number = -5;
    expect(fieldError(systolic)).toBe('range');
    systolic.value.number = null;
    expect(hasValue(systolic)).toBeFalse();
  });

  it('offers SNOMED CT search for the IPS value sets', async () => {
    const t = await loadTestTemplate('ips-problem-list');
    const name = field(newInstance(buildFormModel(t)), 'Problem/Diagnosis name');
    expect(name.def.options.find((o) => o.type === 'coded-search')?.ecl).toContain('404684003');
  });
});

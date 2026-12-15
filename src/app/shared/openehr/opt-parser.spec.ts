import { aqlFor, bindingsToCsv, describeReferenceSetUri, formatOccurrences, formatRange, normaliseBinding, parseOpt } from './opt-parser';
import { findNode } from './opt-display';
import { loadTestTemplate } from './openehr-testing';

const BP = 'openEHR-EHR-OBSERVATION.blood_pressure.v2';

describe('opt-parser', () => {
  it('rejects text that is not an OPT', () => {
    expect(() => parseOpt('<a/>')).toThrowError();
    expect(() => parseOpt('not xml')).toThrowError();
  });

  it('normalises the ways archetypes write SNOMED CT bindings', () => {
    for (const [terminology, code] of [['SNOMED-CT', '271649006'], ['SNOMED-CT(2003)', '271649006'], ['SNOMED-CT', '[SNOMED-CT(2003)::271649006]']]) {
      const b = normaliseBinding(terminology, code);
      expect(b.code).withContext(`${terminology} ${code}`).toBe('271649006');
      expect(b.family).toBe('SNOMED CT');
    }
    expect(normaliseBinding('SNOMED-CT(2003)', '271649006').version).toBe('2003');
    expect(normaliseBinding('LNC205', '8310-5').family).toBe('LOINC');
  });

  it('reads the ECL of a SNOMED CT value set URI', () => {
    const r = describeReferenceSetUri('terminology://fhir.hl7.org/ValueSet/$expand?url=http://snomed.info/sct?fhir_vs=ecl/%3C%3C%20404684003');
    expect(r.ecl).toContain('<< 404684003');
  });

  it('formats occurrences and ranges', () => {
    expect(formatOccurrences({ lower: 0, upper: null, lowerIncluded: true, upperIncluded: true })).toBe('0..*');
    expect(formatRange({ lower: 0, upper: 1000, lowerIncluded: true, upperIncluded: false })).toContain('1000');
  });

  it('parses names, bindings, units and paths of blood pressure', async () => {
    const t = await loadTestTemplate('vital-signs-monitoring');
    const systolic = t.nodes.find((n) => n.archetypeRootId === BP && n.nodeId === 'at0004')!;
    expect(systolic.name).toBe('Systolic');
    expect(systolic.bindings.map((b) => b.code)).toContain('271649006');
    expect(systolic.values[0].units?.map((u) => u.units)).toEqual(['mm[Hg]']);
    expect(findNode(t, BP, systolic.archetypePath)).toBe(systolic);
    expect(aqlFor(systolic, t)).toContain(BP);
  });

  it('gives repeated archetypes their own paths', async () => {
    const t = await loadTestTemplate('physical-examination');
    const copies = t.nodes.filter((n) => n.archetypeId === 'openEHR-EHR-CLUSTER.exam.v2');
    expect(copies.map((n) => n.name)).toEqual(['Chest examination', 'Abdominal examination']);
    expect(copies[0].path).not.toBe(copies[1].path);
  });

  it('exports one CSV line per binding', async () => {
    const t = await loadTestTemplate('vital-signs-ckm');
    const csv = bindingsToCsv([{ ...t.bindings[0], text: 'with "quotes", and comma' }]);
    expect(csv).toContain('"with ""quotes"", and comma"');
    expect(bindingsToCsv(t.bindings).trim().split(/\r?\n/).length).toBe(t.bindings.length + 1);
  });
});

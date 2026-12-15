import { loadTestTemplate } from './openehr-testing';
import { BINDING_REVIEWS, SUGGESTED_BINDINGS, bindingReview, suggestionsFor } from './term-binding-catalog';
import { OptTemplate } from './opt-model';

const IDS = ['vital-signs-monitoring', 'ips-problem-list', 'ips-allergies-and-intolerances', 'physical-examination', 'vital-signs-ckm', 'ehrn-vital-signs', 'psychotherapy-note', 'teaching-edge-cases'];

describe('term binding catalogue', () => {
  let templates: OptTemplate[];
  beforeAll(async () => (templates = await Promise.all(IDS.map(loadTestTemplate))));

  it('only targets at-codes that exist in the archetypes', () => {
    for (const [archetypeId, s] of Object.entries(SUGGESTED_BINDINGS)) {
      const terms = templates.flatMap((t) => t.archetypes).filter((a) => a.archetypeId === archetypeId);
      expect(terms.length).withContext(archetypeId).toBeGreaterThan(0);
      for (const code of [...Object.keys(s.nodes ?? {}), ...Object.keys(s.values ?? {}), ...Object.keys(s.valueSets ?? {})]) {
        expect(terms.some((a) => a.terms.has(code))).withContext(`${archetypeId} ${code}`).toBeTrue();
      }
    }
  });

  it('shows every suggestion in at least one template', () => {
    const shown = new Set(templates.flatMap(suggestionsFor).map((r) => `${r.node.archetypeRootId}|${r.kind}|${r.target}`));
    const unused = Object.entries(SUGGESTED_BINDINGS).flatMap(([a, s]) => [
      ...Object.keys(s.nodes ?? {}).map((c) => `${a}|node|${c}`),
      ...Object.keys(s.values ?? {}).map((c) => `${a}|value|${c}`),
      ...Object.keys(s.valueSets ?? {}).map((c) => `${a}|valueSet|${c}`),
    ]).filter((k) => !shown.has(k));
    expect(unused).toEqual([]);
  });

  it('never suggests a concept where the archetype already binds one', () => {
    for (const t of templates) {
      for (const r of suggestionsFor(t)) {
        if (r.kind === 'node') expect(r.node.bindings.some((b) => b.family === 'SNOMED CT')).withContext(r.text).toBeFalse();
      }
    }
  });

  it('reviews only bindings that exist', () => {
    const reviewed = new Set(templates.flatMap((t) => t.bindings).filter((b) => bindingReview(b)).map((b) => `${b.archetypeId}|${b.target}`));
    const expected = Object.entries(BINDING_REVIEWS).flatMap(([a, r]) => Object.keys(r).map((c) => `${a}|${c}`));
    expect([...reviewed].sort()).toEqual(expected.sort());
  });
});

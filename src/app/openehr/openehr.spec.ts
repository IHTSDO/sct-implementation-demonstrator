import { codeUrl, findNode, shortArchetype } from '../shared/openehr/opt-display';
import { loadTestTemplate } from '../shared/openehr/openehr-testing';
import { resolvePointer } from '../shared/openehr/json-links';
import { ExplorerTemplate, TreeOptions, ViewNode, suggestionsToCsv } from './openehr-explorer/explorer-view';
import { fhirCodings, fhirSummary, groupItems, sentAsTextOnly, systemName } from './openehr-scenario/scenario-view';
import { BINDING_REVIEWS, SUGGESTED_BINDINGS } from '../shared/openehr/term-binding-catalog';
import { OPENEHR_TEMPLATES } from './openehr-templates.config';
import { SCENARIOS, prepareScenario } from './scenarios';

const ALL: TreeOptions = { showStructure: false, showSlots: false, search: '', highlight: null };
const flat = (v: ViewNode | null): ViewNode[] => (v ? [v, ...v.children.flatMap(flat)] : []);

describe('openEHR scenarios', () => {
  for (const s of SCENARIOS) {
    describe(s.id, () => {
      const data = prepareScenario(s);

      it('links every item to the recorded data and, unless it is not sent, to the message', () => {
        for (const i of s.items) {
          const recorded = data.openehrPointers.get(i.id) ?? [];
          const sent = data.fhirPointers.get(i.id) ?? [];
          if (i.how !== 'context') expect(recorded.length).withContext(i.id).toBeGreaterThan(0);
          expect(sent.length > 0).withContext(i.id).toBe(i.fhir !== null);
          for (const p of recorded) expect(resolvePointer(data.openehrJson, p)).withContext(i.id).toBeDefined();
          for (const p of sent) expect(resolvePointer(data.fhirJson, p)).withContext(i.id).toBeDefined();
          if (i.fhir) expect(fhirSummary(data.fhirJson, sent)).withContext(i.id).not.toBe('');
        }
      });

      it('points at nodes and local codes that exist in its template', async () => {
        const t = await loadTestTemplate(s.templateId);
        expect(t.nodes.filter((n) => n.kind === 'archetype_root').length - 1).toBe(s.archetypeCount);
        for (const i of s.items) {
          if (i.openehr.path === null) continue;
          const node = findNode(t, i.openehr.archetype, i.openehr.path, i.openehr.instance);
          expect(node).withContext(i.id).not.toBeNull();
          if (i.openehr.localCode) {
            const codes = node!.values.flatMap((v) => v.codeSet?.codes.map((c) => c.code) ?? []);
            expect(codes).withContext(i.id).toContain(i.openehr.localCode);
          }
          for (const term of i.terms.filter((x) => x.source === 'archetype')) {
            const own = [...node!.bindings, ...node!.values.flatMap((v) => v.codeSet?.codes.flatMap((c) => c.bindings ?? []) ?? [])];
            expect(own.map((b) => b.code)).withContext(i.id).toContain(term.code);
          }
        }
      });

      it('shows every item exactly once, with or without the template', async () => {
        const t = await loadTestTemplate(s.templateId);
        for (const template of [null, t]) {
          const shown = groupItems(s.items, template).flatMap((g) => g.items.map((i) => i.id));
          expect(shown.sort()).toEqual(s.items.map((i) => i.id).sort());
        }
      });
    });
  }

  it('reads every coding the message carries for an item, in message order', () => {
    const vitals = SCENARIOS.find((s) => s.id === 'vital-signs')!;
    const { fhirJson, fhirPointers } = prepareScenario(vitals);
    const sent = (id: string) => fhirCodings(fhirJson, fhirPointers.get(id)!).map((c) => `${systemName(c.system)} ${c.code}`);
    expect(sent('bp')).toEqual(['LOINC 85354-9', 'SNOMED CT 364090009']);
    expect(sent('bp-sys')).toEqual(['LOINC 8480-6', 'SNOMED CT 271649006']);
  });

  it('tells plain text from a code guessed from text', () => {
    const allergy = SCENARIOS.find((s) => s.id === 'allergy')!;
    const { fhirJson, fhirPointers } = prepareScenario(allergy);
    const item = (id: string) => allergy.items.find((i) => i.id === id)!;
    expect(sentAsTextOnly(item('route'), fhirJson, fhirPointers.get('route')!)).toBeTrue();
    expect(sentAsTextOnly(item('category'), fhirJson, fhirPointers.get('category')!)).toBeFalse();
  });
});

describe('openEHR template explorer', () => {
  it('hides structure and slots, and lifts their children', async () => {
    const v = new ExplorerTemplate(await loadTestTemplate('vital-signs-monitoring'));
    const simple = flat(v.tree(ALL)).map((x) => x.node);
    expect(simple.some((n) => n.rmType === 'HISTORY' || n.kind === 'slot')).toBeFalse();
    expect(simple.some((n) => n.name === 'Systolic')).toBeTrue();
    expect(flat(v.tree({ ...ALL, showStructure: true, showSlots: true })).length).toBe(v.template.nodes.length);
  });

  it('finds nodes by code and by highlight', async () => {
    const v = new ExplorerTemplate(await loadTestTemplate('vital-signs-monitoring'));
    const found = flat(v.tree({ ...ALL, search: '271649006' })).filter((x) => x.match);
    expect(found.map((x) => x.node.name)).toEqual(['Systolic']);
    expect(v.tree({ ...ALL, search: 'no such thing' })).toBeNull();
    const review = flat(v.tree({ ...ALL, highlight: 'review' })).filter((x) => x.match).map((x) => x.node.name);
    expect(review).toContain('Cuff size');
  });

  it('labels suggestions as such in the CSV', async () => {
    const v = new ExplorerTemplate(await loadTestTemplate('physical-examination'));
    const lines = suggestionsToCsv(v.suggestions).trim().split('\r\n');
    expect(lines.length).toBe(v.suggestions.length + 1);
    expect(lines[1]).toContain('not part of the archetype');
  });

  it('formats archetype ids and code links', () => {
    expect(shortArchetype('openEHR-EHR-OBSERVATION.exam.v1')).toBe('OBSERVATION.exam.v1');
    expect(codeUrl('LOINC', '8480-6')).toBe('https://loinc.org/8480-6/');
    expect(codeUrl('local', 'at0001')).toBeNull();
  });
});

describe('openEHR translations', () => {
  const load = (lang: string) =>
    fetch(`/assets/i18n/openehr/openehr-${lang}.json`)
      .then((r) => (r.ok ? r : fetch(`/base/src/assets/i18n/openehr/openehr-${lang}.json`)))
      .then((r) => r.json());
  const keys = (x: any, prefix = ''): string[] => (typeof x === 'object' ? Object.entries(x).flatMap(([k, v]) => keys(v, `${prefix}${k}.`)) : [prefix.slice(0, -1)]);

  it('has the same keys in English and Spanish', async () => {
    const [en, es] = await Promise.all([load('en'), load('es')]);
    expect(keys(es).sort()).toEqual(keys(en).sort());
  });

  it('has a text for everything the data refers to', async () => {
    const have = new Set(keys(await load('en')));
    const need = [
      ...OPENEHR_TEMPLATES.map((t) => `templates.${t.key}`),
      ...Object.values(BINDING_REVIEWS).flatMap((r) => Object.values(r).map((x) => `catalog.reviews.${x.noteKey}`)),
      ...Object.values(SUGGESTED_BINDINGS)
        .flatMap((s) => [...Object.values(s.nodes ?? {}), ...Object.values(s.values ?? {}), ...Object.values(s.valueSets ?? {})])
        .flatMap((x) => (x.noteKey ? [`catalog.notes.${x.noteKey}`] : [])),
      ...SCENARIOS.flatMap((s) => [
        ...Array.from({ length: s.points }, (_, n) => `scenarios.${s.key}.points.p${n + 1}`),
        ...s.sources.map((_, n) => `scenarios.${s.key}.sources.s${n + 1}`),
        ...s.items.flatMap((i) => ['binding', ...(i.hasNote ? ['note'] : []), ...(i.translateLabel ? ['label'] : [])].map((f) => `scenarios.${s.key}.items.${i.key}.${f}`)),
      ]),
    ];
    expect(need.filter((k) => !have.has(k))).toEqual([]);
  });
});

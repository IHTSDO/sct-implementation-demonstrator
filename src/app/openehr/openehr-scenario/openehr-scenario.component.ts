import { Component, DestroyRef, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { catchError, combineLatest, distinctUntilChanged, map, of, switchMap, tap } from 'rxjs';
import { ConceptStatus, TerminologyService } from '../../services/terminology.service';
import { JsonValue, invertPointers } from '../../shared/openehr/json-links';
import { ArchetypeRoot, archetypeRoots, codeUrl, familyClass, familyShort, findNode, shortArchetype } from '../../shared/openehr/opt-display';
import { OptNode, OptTemplate } from '../../shared/openehr/opt-model';
import { OptTemplateService } from '../../shared/openehr/opt-template.service';
import { BindingReview, SuggestedConcept, bindingReview, suggestedNodeBinding, suggestedValueBinding } from '../../shared/openehr/term-binding-catalog';
import { OPENEHR_TEMPLATES, templateFile } from '../openehr-templates.config';
import { SCENARIOS, prepareScenario } from '../scenarios';
import { How, OUTCOMES, Outcome, Scenario, ScenarioItem, ScenarioTerm, outcomeIcon, outcomeOf } from '../scenarios/scenario.model';
import { ItemGroup, fhirCodings, fhirSummary, groupItems, sentAsTextOnly, snippets, systemName } from './scenario-view';

interface ConceptCard extends ScenarioTerm {
  items: ScenarioItem[];
}

export type Panel = 'screen' | 'model' | 'flow';
const PANELS: Panel[] = ['screen', 'model', 'flow'];


/** Follow each recorded item from openEHR, through SNOMED CT, to FHIR. */
@Component({
  selector: 'app-openehr-scenario',
  templateUrl: './openehr-scenario.component.html',
  styleUrls: ['./openehr-scenario.component.css'],
  standalone: false,
})
export class OpenehrScenarioComponent implements OnInit {
  readonly total = SCENARIOS.length;
  readonly outcomes = OUTCOMES;
  readonly outcomeOf = outcomeOf;
  readonly outcomeIcon = outcomeIcon;
  readonly codeUrl = codeUrl;
  readonly familyShort = familyShort;
  readonly familyClass = familyClass;

  scenario!: Scenario;
  pointNumbers: number[] = [];
  next!: Scenario;
  data!: ReturnType<typeof prepareScenario>;
  openehrLinks = new Map<string, string[]>();
  fhirLinks = new Map<string, string[]>();
  concepts: ConceptCard[] = [];
  counts: Record<Outcome, number> = { automatic: 0, rule: 0, decision: 0, lost: 0 };

  template: OptTemplate | null = null;
  roots: ArchetypeRoot[] = [];
  groups: ItemGroup[] = [];
  /** null: not checked yet, or the server did not answer. */
  statuses: Map<string, ConceptStatus> | null = null;
  serverUnavailable = false;

  selected: string | null = null;
  outcome: Outcome | null = null;
  showJson = false;
  /** Which part of the story is shown: the clinician's screen, the model, or the exchange. */
  panel: Panel = 'screen';
  readonly panels = PANELS;
  readonly panelIcons: Record<Panel, string> = { screen: 'desktop_windows', model: 'view_quilt', flow: 'send' };

  constructor(
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly templates: OptTemplateService,
    private readonly terminology: TerminologyService,
    private readonly transloco: TranslocoService,
    private readonly destroyRef: DestroyRef,
  ) {}

  ngOnInit(): void {
    const scenario$ = this.route.paramMap.pipe(
      map((p) => p.get('id')),
      distinctUntilChanged(),
      map((id) => SCENARIOS.find((s) => s.id === id)),
    );

    scenario$
      .pipe(
        tap((s) => (s ? this.open(s) : this.router.navigate(['/openehr'], { replaceUrl: true }))),
        switchMap((s) => (s ? this.templates.load(templateFile(s.templateId)).pipe(catchError(() => of(null))) : of(null))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((t) => {
        this.template = t;
        this.roots = t ? archetypeRoots(t) : [];
        this.regroup();
      });

    // One request per scenario, repeated when the site's server, edition or language changes.
    combineLatest([scenario$, this.terminology.snowstormFhirBase$, this.terminology.editionAndLanguage$])
      .pipe(
        tap(() => {
          this.statuses = null;
          this.serverUnavailable = false;
        }),
        switchMap(([s]) => (s ? this.terminology.getConceptStatuses(this.snomedCodes(s)).pipe(catchError(() => of(null))) : of(new Map<string, ConceptStatus>()))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((statuses) => {
        this.statuses = statuses;
        this.serverUnavailable = !statuses;
      });

    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((q) => {
      this.selected = q.get('item');
      this.showJson = q.get('view') === 'json';
      // A link to an item, outcome or JSON view is about the data flow.
      const panel = q.get('panel');
      this.panel = PANELS.includes(panel as Panel) ? (panel as Panel) : q.get('item') || q.get('outcome') || this.showJson ? 'flow' : 'screen';
      const outcome = q.get('outcome');
      this.outcome = OUTCOMES.find((o) => o.key === outcome)?.key ?? null;
      this.regroup();
    });
  }

  private open(s: Scenario): void {
    this.scenario = s;
    this.pointNumbers = Array.from({ length: s.points }, (_, n) => n + 1);
    this.next = SCENARIOS[(SCENARIOS.indexOf(s) + 1) % SCENARIOS.length];
    this.data = prepareScenario(s);
    this.openehrLinks = invertPointers(this.data.openehrPointers);
    this.fhirLinks = invertPointers(this.data.fhirPointers);
    this.template = null;
    this.roots = [];
    this.counts = { automatic: 0, rule: 0, decision: 0, lost: 0 };
    for (const i of s.items) this.counts[outcomeOf(i.how)]++;
    this.concepts = this.conceptCards(s);
    this.regroup();
    window.scrollTo(0, 0);
  }

  private regroup(): void {
    if (!this.scenario) return;
    this.groups = groupItems(this.scenario.items.filter((i) => !this.outcome || outcomeOf(i.how) === this.outcome), this.template);
  }

  private conceptCards(s: Scenario): ConceptCard[] {
    const cards = new Map<string, ConceptCard>();
    for (const item of s.items) {
      for (const term of item.terms) {
        const key = `${term.system}|${term.code}`;
        const card = cards.get(key) ?? { ...term, items: [] };
        card.items.push(item);
        cards.set(key, card);
      }
    }
    const order = ['SNOMED CT', 'LOINC', 'FHIR'];
    return [...cards.values()].sort((a, b) => order.indexOf(a.system) - order.indexOf(b.system));
  }

  private snomedCodes(s: Scenario): string[] {
    return s.items.flatMap((i) => i.terms.filter((t) => t.system === 'SNOMED CT').map((t) => t.code));
  }

  // ---------------------------------------------------------------- URL state

  private setQuery(queryParams: Record<string, string | null>): void {
    this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge', replaceUrl: true });
  }

  select(id: string): void {
    const item = this.scenario.items.find((i) => i.id === id);
    const hidden = item && this.outcome && outcomeOf(item.how) !== this.outcome;
    this.setQuery(hidden ? { item: id, outcome: null } : { item: id });
  }

  setOutcome(outcome: Outcome | null): void {
    this.setQuery({ outcome: outcome === this.outcome ? null : outcome });
  }

  setPanel(panel: Panel): void {
    this.setQuery({ panel });
  }

  setJson(on: boolean): void {
    this.setQuery({ view: on ? 'json' : null });
  }

  get selectedItem(): ScenarioItem | null {
    return this.scenario.items.find((i) => i.id === this.selected) ?? null;
  }

  // ---------------------------------------------------------------- what a row shows

  label(i: ScenarioItem): string {
    return i.translateLabel ? this.text(`scenarios.${this.scenario.key}.items.${i.key}.label`) : i.label;
  }

  itemText(i: ScenarioItem, field: 'note' | 'binding'): string {
    return this.text(`scenarios.${this.scenario.key}.items.${i.key}.${field}`);
  }

  labels = (items: ScenarioItem[]) => items.map((i) => this.label(i)).join(', ');
  isConceptSelected = (c: ConceptCard) => c.items.some((i) => i.id === this.selected);

  storedKey(i: ScenarioItem): string | null {
    if (i.openehr.localCode) return 'localCode';
    return i.how === 'coded' || i.how === 'text' || i.how === 'context' ? i.how : null;
  }

  snomedTerms = (i: ScenarioItem) => i.terms.filter((t) => t.system === 'SNOMED CT' && t.source !== 'possible');
  otherTerms = (i: ScenarioItem) => i.terms.filter((t) => t.system !== 'SNOMED CT' && t.source !== 'possible');
  /** Who stated a SNOMED CT code: the archetype authors, the clinician, or SNOMED International's suggestion. */
  originKey = (t: ScenarioTerm): string | null => (['archetype', 'recorded', 'mapping'].includes(t.source) ? t.source : null);
  possibleTerms = (i: ScenarioItem) => i.terms.filter((t) => t.source === 'possible');

  /**
   * Codes shown in the FHIR column. When the message carries codings from more than one system
   * (LOINC and SNOMED CT, say), all of them, in message order; otherwise the non-SNOMED CT terms.
   */
  fhirTerms(i: ScenarioItem): ScenarioTerm[] {
    const others = this.otherTerms(i);
    const codings = fhirCodings(this.data.fhirJson, this.pointers(i));
    if (new Set(codings.map((c) => c.system)).size < 2) return others;
    const sent: ScenarioTerm[] = codings.map((c) => {
      const system = systemName(c.system);
      return i.terms.find((t) => t.system === system && t.code === c.code)
        ?? { system, code: c.code, display: c.display ?? '', source: 'fhirProfile' };
    });
    return [...sent, ...others.filter((t) => !sent.some((s) => s.system === t.system && s.code === t.code))];
  }

  noSnomedKey(i: ScenarioItem): string {
    if (i.how === 'direct') return 'notNeeded';
    if (i.how === 'text') return 'noCode';
    return this.otherTerms(i).some((t) => t.system === 'FHIR') ? 'fhirCode' : 'none';
  }

  pointers = (i: ScenarioItem) => this.data.fhirPointers.get(i.id) ?? [];
  textOnly = (i: ScenarioItem) => sentAsTextOnly(i, this.data.fhirJson, this.pointers(i));

  sent(i: ScenarioItem): string {
    const value = fhirSummary(this.data.fhirJson, this.pointers(i)) || '–';
    return this.textOnly(i) ? `“${value}”` : value;
  }

  openehrSnippets = (i: ScenarioItem) => this.snippetCache(`o|${i.id}`, () => snippets(this.data.openehrJson, this.data.openehrPointers.get(i.id) ?? []));
  fhirSnippets = (i: ScenarioItem) => this.snippetCache(`f|${i.id}`, () => snippets(this.data.fhirJson, this.pointers(i)));

  /** The JSON viewer re-renders on every new reference, so each snippet is built once. */
  private readonly snippetsByItem = new Map<string, JsonValue[]>();
  private snippetCache(key: string, build: () => JsonValue[]): JsonValue[] {
    const full = `${this.scenario.id}|${key}`;
    if (!this.snippetsByItem.has(full)) this.snippetsByItem.set(full, build());
    return this.snippetsByItem.get(full)!;
  }

  // ---------------------------------------------------------------- template context

  /** When the scenario's data was recorded. */
  get recordTime(): string | undefined {
    return this.data?.openehrJson?.context?.start_time?.value;
  }

  get templateLabel(): string {
    return OPENEHR_TEMPLATES.find((t) => t.id === this.scenario.templateId)?.label ?? this.scenario.templateId;
  }

  isUsed(root: OptNode): boolean {
    return this.scenario.items.some((i) => i.openehr.archetype === root.archetypeId);
  }

  get usedCount(): number {
    return this.roots.slice(1).filter((r) => this.isUsed(r.node)).length;
  }

  short = shortArchetype;

  node(i: ScenarioItem): OptNode | null {
    return this.template && i.openehr.path !== null ? findNode(this.template, i.openehr.archetype, i.openehr.path, i.openehr.instance) : null;
  }

  /** Suggested bindings for the item and for the answer recorded, when the archetype has none. */
  suggestions(i: ScenarioItem): { target: string; concept: SuggestedConcept }[] {
    const node = this.node(i);
    if (!node) return [];
    const own = suggestedNodeBinding(node);
    const code = node.values.flatMap((v) => v.codeSet?.codes ?? []).find((c) => c.code === i.openehr.localCode);
    const answer = code ? suggestedValueBinding(node.archetypeRootId, code) : null;
    return [
      ...(own ? [{ target: node.name, concept: own }] : []),
      ...(answer ? [{ target: code!.text ?? code!.code, concept: answer }] : []),
    ];
  }

  review(i: ScenarioItem): BindingReview | null {
    return this.node(i)?.bindings.map(bindingReview).find((r) => !!r) ?? null;
  }

  // ---------------------------------------------------------------- explanations

  private text(key: string, params: Record<string, unknown> = {}): string {
    return this.transloco.translate(`openehr.${key}`, params);
  }

  private archetypeName(i: ScenarioItem): string {
    const short = shortArchetype(i.openehr.archetype);
    const root = this.roots.find((r) => r.node.archetypeId === i.openehr.archetype && (!i.openehr.instance || r.node.name === i.openehr.instance));
    return root ? this.text('why.archetype', { name: root.node.name, id: short }) : this.text('why.archetypeId', { id: short });
  }

  private codeList(terms: ScenarioTerm[]): string {
    return terms.map((t) => `${t.system} ${t.code} “${t.display}”`).join(this.text('why.and'));
  }

  possibleList = (i: ScenarioItem) => this.codeList(this.possibleTerms(i));

  /** The verdict for one item, naming the archetype, item and template involved. */
  reason(i: ScenarioItem): string {
    const p = {
      item: this.label(i),
      arch: this.archetypeName(i),
      tpl: this.text('why.template', { name: this.templateLabel }),
      code: i.openehr.localCode,
      binding: this.bindingClause(i),
    };
    const say = (key: string, extra: Record<string, unknown> = {}) => capitalise(this.text(`why.${key}`, { ...p, ...extra }).trim());
    const strength = i.fhirBinding.strength;
    const byHow: Record<How, () => string> = {
      bound: () => {
        const profile = i.terms.filter((t) => t.source === 'fhirProfile');
        const main = say('bound', { codes: this.codeList(i.terms.filter((t) => t.source === 'archetype')) });
        return profile.length ? `${main} ${say('boundProfile', { codes: this.codeList(profile) })}` : main;
      },
      coded: () => say(strength === 'preferred' ? 'codedPreferred' : 'coded'),
      direct: () => say('direct'),
      context: () => say(i.openehr.path === null ? 'contextPatient' : 'contextTemplate'),
      'fhir-code': () => say('fhirCode'),
      mapped: () => say(i.openehr.localCode ? 'mappedLocal' : strength === 'required-coding' ? 'mappedProfile' : 'mapped'),
      text: () => `${say('text')} ${say(strength === 'required' ? 'textInterpreted' : 'textWords')}`,
      none: () => say('none'),
    };
    return byHow[i.how]();
  }

  stored(i: ScenarioItem): string | null {
    const key = this.storedKey(i);
    if (!key) return null;
    const p = { code: i.openehr.localCode, arch: this.archetypeName(i), tpl: this.text('why.template', { name: this.templateLabel }) };
    return capitalise(this.text(`stored.${key === 'context' && i.openehr.path === null ? 'contextPatient' : key}Long`, p));
  }

  private bindingClause(i: ScenarioItem): string {
    const s = i.fhirBinding.strength;
    if (s === 'required-coding') return '';
    return this.text(`why.clause.${s === 'extensible' ? 'required' : s}`);
  }
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

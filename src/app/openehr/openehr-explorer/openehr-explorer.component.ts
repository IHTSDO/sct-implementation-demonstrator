import { Clipboard } from '@angular/cdk/clipboard';
import { Component, DestroyRef, Input, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { combineLatest, distinctUntilChanged, map, of, switchMap, tap, catchError } from 'rxjs';
import { OpenehrFormChange } from '../../shared/openehr/form/openehr-form.component';
import { JsonObject } from '../../shared/openehr/json-links';
import { codeUrl, familyClass, familyShort, shortArchetype } from '../../shared/openehr/opt-display';
import { OptBinding, OptCodeSet, OptNode } from '../../shared/openehr/opt-model';
import { aqlFor, bindingsToCsv, formatOccurrences, formatRange, parseOpt } from '../../shared/openehr/opt-parser';
import { OptTemplateService } from '../../shared/openehr/opt-template.service';
import { SuggestedValueSet, bindingReview, suggestedNodeBinding, suggestedValueBinding, suggestedValueSet } from '../../shared/openehr/term-binding-catalog';
import { OPENEHR_TEMPLATES, OpenehrTemplateConfig, templateFile } from '../openehr-templates.config';
import { prepareScenario, scenarioForTemplate } from '../scenarios';
import { Scenario } from '../scenarios/scenario.model';
import { ExplorerTemplate, Highlight, ViewNode, suggestionsToCsv } from './explorer-view';
import { UploadedTemplateStore } from './uploaded-template.store';
import { TerminologyService } from '../../services/terminology.service';
import { VALUE_SET_PATTERNS, ValueSetPattern, ValueSetRow, plainTextItems, storedExample, valueSetRows } from '../../shared/openehr/value-set-view';

export type ExplorerTab = 'tree' | 'bindings' | 'valuesets' | 'suggested' | 'form';
const TABS: ExplorerTab[] = ['tree', 'bindings', 'valuesets', 'suggested', 'form'];
const TECH_KEY = 'openehr-explorer-tech';

type SortKey = 'archetypeId' | 'archetypePath' | 'target' | 'text' | 'terminologyRaw' | 'code';

/** Browse an operational template: tree, terminology bindings, suggested bindings and a working form. */
@Component({
  selector: 'app-openehr-explorer',
  templateUrl: './openehr-explorer.component.html',
  styleUrls: ['./openehr-explorer.component.css'],
  standalone: false,
})
export class OpenehrExplorerComponent implements OnInit {
  /**
   * Shown inside another page (a scenario) for one fixed template: no template picker, no upload,
   * no page header. The tab and selected node still live in the page's query parameters.
   */
  @Input() embedded = false;
  /** Template to show when embedded; the route decides otherwise. */
  @Input() templateId: string | null = null;

  readonly templates = OPENEHR_TEMPLATES;
  readonly tabs = TABS;
  readonly sortKeys: SortKey[] = ['archetypeId', 'archetypePath', 'target', 'text', 'terminologyRaw', 'code'];
  readonly codeUrl = codeUrl;
  readonly familyShort = familyShort;
  readonly familyClass = familyClass;
  readonly short = shortArchetype;
  readonly occurrences = formatOccurrences;
  readonly range = formatRange;
  readonly review = bindingReview;
  readonly nodeSuggestion = suggestedNodeBinding;
  readonly valueSuggestion = suggestedValueBinding;

  view: ExplorerTemplate | null = null;
  /** null for the person's own file. */
  config: OpenehrTemplateConfig | null = null;
  scenario: Scenario | null = null;
  fileName = '';
  loading = false;
  error = '';

  tab: ExplorerTab = 'tree';
  selected: OptNode | null = null;
  /** Derived from the selected node when it changes: the template asks for it on every check. */
  selectedValueSet: SuggestedValueSet | null = null;
  aql: string | null = null;

  tree: ViewNode | null = null;
  collapsed = new Set<string>();
  highlight: Highlight | null = null;
  search = '';
  tech = localStorage.getItem(TECH_KEY) === '1';
  showStructure = false;
  showSlots = false;
  chips: { key: Highlight; value: string; tone: string }[] = [];
  archetypes: OptNode[] = [];

  bindings: OptBinding[] = [];
  bindingFamilies: string[] = [];
  bindingSearch = '';
  bindingFamily = '';
  hideUnmatched = false;
  sortKey: SortKey | null = null;
  sortDir = 1;

  readonly vsPatterns = VALUE_SET_PATTERNS;
  readonly storedExample = storedExample;
  vsRows: ValueSetRow[] = [];
  vsPlain: OptNode[] = [];
  vsCounts: Record<ValueSetPattern, number> = { local: 0, list: 0, reference: 0, any: 0, suggested: 0 };
  vsPattern: ValueSetPattern | null = null;
  /** Live expansions by ECL: a few members and the total, from the terminology server. */
  expansions = new Map<string, { total: number; members: { code: string; display: string }[] } | 'loading' | 'error'>();

  formComposition: JsonObject | null = null;
  formChange: OpenehrFormChange | null = null;
  /** Form field with the focus: its part of the JSON is highlighted. */
  formFocus: string | null = null;
  suggestedMappings = true;

  constructor(
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly loader: OptTemplateService,
    private readonly store: UploadedTemplateStore,
    private readonly transloco: TranslocoService,
    private readonly clipboard: Clipboard,
    private readonly snackBar: MatSnackBar,
    private readonly destroyRef: DestroyRef,
    private readonly terminology: TerminologyService,
  ) {}

  ngOnInit(): void {
    const id$ = this.embedded ? of(this.templateId) : this.route.paramMap.pipe(map((p) => p.get('templateId')));
    const loaded$ = id$.pipe(
      distinctUntilChanged(),
      tap((id) => {
        this.view = null;
        this.error = '';
        this.config = this.templates.find((t) => t.id === id) ?? null;
        this.loading = !!this.config;
      }),
      switchMap((id) => {
        if (!id) return of(this.store.current?.template ?? null);
        if (!this.config) return of('unknownTemplate');
        return this.loader.load(templateFile(id)).pipe(catchError(() => of('loadFailed')));
      }),
      tap((result) => {
        this.loading = false;
        if (typeof result === 'string') {
          this.error = result;
          return;
        }
        if (!result) return;
        this.fileName = this.config ? '' : this.store.current?.fileName ?? '';
        this.open(new ExplorerTemplate(result));
      }),
    );

    combineLatest([loaded$, this.route.queryParamMap])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(([, q]) => {
        this.tab = TABS.find((t) => t === q.get('tab')) ?? 'tree';
        if (this.view) this.showNode(q.get('node'));
      });
  }

  private open(view: ExplorerTemplate): void {
    this.view = view;
    const { template } = view;
    this.vsRows = valueSetRows(template);
    this.vsPlain = plainTextItems(template);
    this.vsPattern = null;
    this.vsCounts = { local: 0, list: 0, reference: 0, any: 0, suggested: 0 };
    for (const r of this.vsRows) this.vsCounts[r.pattern]++;
    this.scenario = this.config ? scenarioForTemplate(this.config.id) ?? null : null;
    this.archetypes = template.nodes.filter((n) => n.kind === 'archetype_root' && n !== template.root);
    this.selected = null;
    this.collapsed = new Set();
    this.highlight = null;
    this.search = '';
    this.chips = this.buildChips(view);
    this.bindingFamilies = [...new Set(template.bindings.map((b) => b.family))].sort();
    this.bindingFamily = this.bindingSearch = '';
    this.sortKey = null;
    this.filterBindings();
    this.formComposition = null;
    this.formChange = null;
    this.renderTree();
  }

  private buildChips(view: ExplorerTemplate): { key: Highlight; value: string; tone: string }[] {
    const f = view.template.findings;
    const h = view.highlights;
    const count = (key: Highlight, tone: string) => ({ key, value: String(h[key].size), tone, hide: !h[key].size });
    return [
      { key: 'bound' as const, value: `${f.elementsBound}/${f.elements}`, tone: 'ok', hide: false },
      count('unbound', 'warn'),
      count('localOnly', 'warn'),
      count('partly', 'warn'),
      count('external', 'info'),
      count('stamped', 'warn'),
      count('removed', 'muted'),
      count('suggested', 'suggest'),
      count('review', 'warn'),
    ].filter((c) => !c.hide);
  }

  // ---------------------------------------------------------------- loading

  pickTemplate(id: string): void {
    this.router.navigate(['/openehr/explorer', id], { queryParams: this.tab === 'tree' ? {} : { tab: this.tab } });
  }

  async openFile(file: File | undefined | null): Promise<void> {
    if (!file) return;
    try {
      this.store.current = { template: parseOpt(await file.text()), fileName: file.name };
    } catch (e) {
      this.snackBar.open(`${file.name}: ${(e as Error).message}`, this.transloco.translate('openehr.close'), { duration: 8000 });
      return;
    }
    if (this.route.snapshot.paramMap.get('templateId')) {
      this.router.navigate(['/openehr/explorer']);
    } else {
      this.error = '';
      this.fileName = file.name;
      this.open(new ExplorerTemplate(this.store.current.template));
      this.router.navigate([], { relativeTo: this.route, queryParams: {} });
      this.showNode(null);
    }
  }

  fileChosen(input: HTMLInputElement): void {
    this.openFile(input.files?.[0]);
    input.value = '';
  }

  dropped(event: DragEvent): void {
    event.preventDefault();
    if (this.embedded) return;
    this.openFile(event.dataTransfer?.files[0]);
  }

  // ---------------------------------------------------------------- tree

  select(n: OptNode): void {
    this.router.navigate([], { relativeTo: this.route, queryParams: { node: n.id, tab: null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  private showNode(id: string | null): void {
    const { template, byId } = this.view!;
    const node = byId.get(id ?? '') ?? template.nodes.find((n) => n.kind === 'element') ?? template.root;
    if (node === this.selected) return;
    this.selected = node;
    this.selectedValueSet = suggestedValueSet(node);
    this.aql = aqlFor(node, template);
    for (let p = byId.get(node.parentId ?? ''); p; p = byId.get(p.parentId ?? '')) this.collapsed.delete(p.id);
    if (!this.view!.isVisibleKind(node, this)) {
      if (node.kind === 'slot') this.showSlots = true;
      else this.showStructure = true;
    }
    this.renderTree();
    if (id) setTimeout(() => document.getElementById(`openehr-node-${id}`)?.scrollIntoView({ block: 'nearest' }));
  }

  renderTree(): void {
    this.tree = this.view?.tree(this) ?? null;
  }

  isOpen(n: OptNode): boolean {
    return !!this.highlight || !!this.search.trim() || !this.collapsed.has(n.id);
  }

  toggle(n: OptNode): void {
    if (!this.collapsed.delete(n.id)) this.collapsed.add(n.id);
  }

  collapseToArchetypes(): void {
    this.collapsed = new Set(this.archetypes.map((n) => n.id));
  }

  setHighlight(key: Highlight | null): void {
    this.highlight = key === this.highlight ? null : key;
    this.renderTree();
    if (this.tab !== 'tree') this.goToTab('tree');
  }

  setTech(on: boolean): void {
    this.tech = on;
    localStorage.setItem(TECH_KEY, on ? '1' : '0');
  }

  goToTab(tab: ExplorerTab): void {
    if (tab === this.tab) return;
    this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === 'tree' ? null : tab }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  icon(n: OptNode): string {
    if (n.kind === 'archetype_root') return n.rmType === 'COMPOSITION' ? 'description' : n.rmType === 'SECTION' ? 'folder' : 'extension';
    return n.kind === 'element' ? 'radio_button_unchecked' : n.kind === 'slot' ? 'input' : 'folder_open';
  }

  /** Data type of an element in plain words, else the reference model class. */
  kindText(n: OptNode): string {
    const tr = (key: string, params = {}) => this.transloco.translate(`openehr.kinds.${key}`, params);
    if (n.kind === 'element') return [...new Set(n.values.map((v) => (v.rmType.startsWith('DV_') ? tr(v.rmType.replace(/<.*/, '')) : v.rmType)))].join(tr('or'));
    if (n.kind === 'slot') return tr('slot');
    const rm = n.rmType.toLowerCase().replace(/_/g, ' ');
    return n.kind === 'archetype_root' ? tr('archetype', { rm }) : rm;
  }

  typeText = (n: OptNode) => n.values.map((v) => v.rmType).join(' | ');

  flags(n: OptNode): Highlight[] {
    const h = this.view!.highlights;
    const shown: Highlight[] = ['unbound', 'localOnly', 'partly', 'external', 'stamped', 'removed', 'suggested', 'review'];
    if (this.tech) return shown.filter((k) => h[k].has(n.id));
    return this.highlight && this.highlight !== 'bound' && h[this.highlight].has(n.id) ? [this.highlight] : [];
  }

  // ---------------------------------------------------------------- details

  archetypeOf(n: OptNode): string | null {
    return this.view!.byId.get(n.archetypeRootRef ?? '')?.archetypeId ?? null;
  }

  path = (n: OptNode) => n.valuePath ?? n.path;
  archetypePath = (n: OptNode) => n.archetypeValuePath ?? n.archetypePath;
  hasOrdinals = (cs: OptCodeSet) => cs.codes.some((c) => c.ordinal != null);

  copy(text: string): void {
    this.clipboard.copy(text);
    this.snackBar.open(this.transloco.translate('openehr.json.copied'), undefined, { duration: 2000 });
  }

  // ---------------------------------------------------------------- bindings table

  filterBindings(): void {
    const q = this.bindingSearch.trim().toLowerCase();
    const rows = this.view!.template.bindings.filter(
      (b) =>
        !(this.hideUnmatched && b.targetKind === 'unmatched') &&
        (!this.bindingFamily || b.family === this.bindingFamily) &&
        (!q || [b.archetypeId, b.path, b.target, b.text, b.terminologyRaw, b.code].join(' ').toLowerCase().includes(q)),
    );
    const key = this.sortKey;
    if (key) rows.sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? ''), undefined, { numeric: true }) * this.sortDir);
    this.bindings = rows;
  }

  sortBy(key: SortKey): void {
    this.sortDir = this.sortKey === key ? -this.sortDir : 1;
    this.sortKey = key;
    this.filterBindings();
  }

  openBinding(b: OptBinding): void {
    const node = this.view!.byId.get(b.nodeRef ?? '');
    if (node) this.openInTree(node);
  }

  // ---------------------------------------------------------------- value sets

  get vsShown(): ValueSetRow[] {
    return this.vsPattern ? this.vsRows.filter((r) => r.pattern === this.vsPattern) : this.vsRows;
  }

  setVsPattern(p: ValueSetPattern): void {
    this.vsPattern = this.vsPattern === p ? null : p;
  }

  /** First members and size of a SNOMED CT value set, once per ECL. */
  expand(ecl: string): void {
    if (this.expansions.get(ecl) && this.expansions.get(ecl) !== 'error') return;
    this.expansions.set(ecl, 'loading');
    this.terminology
      .expandValueSet(ecl, '', 0, 8)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          const e = res?.expansion;
          this.expansions.set(ecl, e ? { total: e.total ?? e.contains?.length ?? 0, members: (e.contains ?? []).map((c: any) => ({ code: c.code, display: c.display })) } : 'error');
        },
        error: () => this.expansions.set(ecl, 'error'),
      });
  }

  expansion(ecl: string) {
    const e = this.expansions.get(ecl);
    return e && typeof e === 'object' ? e : null;
  }

  stored = (r: ValueSetRow) => JSON.stringify(storedExample(r));

  openInTree(node: OptNode): void {
    this.highlight = null;
    this.search = '';
    this.renderTree();
    this.select(node);
  }

  exportBindings(): void {
    this.saveCsv(bindingsToCsv(this.bindings), 'bindings');
  }

  exportSuggestions(): void {
    this.saveCsv(suggestionsToCsv(this.view!.suggestions), 'suggested-bindings');
  }

  private saveCsv(csv: string, suffix: string): void {
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.view!.template.templateId.replace(/[^\w.-]+/g, '_')}-${suffix}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ---------------------------------------------------------------- form

  fillExample(): void {
    // A fresh copy each time, so pressing it again restores the example.
    this.formComposition = structuredClone(prepareScenario(this.scenario!).openehrJson);
  }

  clearForm(): void {
    this.formComposition = {};
  }
}

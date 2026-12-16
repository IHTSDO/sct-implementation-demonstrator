import { Component, DestroyRef, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { Clipboard } from '@angular/cdk/clipboard';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, catchError, of } from 'rxjs';
import { TerminologyService } from '../../../services/terminology.service';
import { TranslocoModule } from '@jsverse/transloco';
import { AppMaterialModule } from '../../app-material.module';
import { BindingsModule } from '../../bindings.module';
import { JsonObject } from '../json-links';
import { OptTemplate } from '../opt-model';
import { formatRange } from '../opt-parser';
import { suggestedNodeBinding, suggestedValueBinding } from '../term-binding-catalog';
import { buildComposition, mappingsForCode, readComposition } from './composition';
import { FieldError, FieldOption, FormInstance, FormNode, allFields, buildFormModel, currentOption, fieldError, hasValue, missingRequired, newInstance, numberRange } from './form-model';

export interface OpenehrFormChange {
  /** openEHR canonical JSON, or null while the form is empty. */
  composition: JsonObject | null;
  /** Number of required items without a value. */
  missing: number;
  /** Number of values outside the template's constraints. */
  errors: number;
  /** JSON pointer in `composition` -> id of the field written there (see `focused`). */
  links: Map<string, string[]>;
}

/**
 * Renders an openEHR operational template (OPT 1.4) as a Material form and emits canonical JSON.
 *
 *   <app-openehr-template-form [template]="template" [composition]="initial" (changed)="save($event)" />
 *
 * Coded items constrained to a SNOMED CT value set search it with the template's own ECL.
 * Data types it cannot capture are shown as not supported rather than hidden.
 */
@Component({
  selector: 'app-openehr-template-form',
  templateUrl: './openehr-form.component.html',
  styleUrls: ['./openehr-form.component.css'],
  standalone: true,
  imports: [AppMaterialModule, BindingsModule, TranslocoModule],
})
export class OpenehrTemplateFormComponent implements OnChanges {
  @Input({ required: true }) template!: OptTemplate;
  /** Canonical JSON to start from. */
  @Input() composition: JsonObject | null = null;
  /** Record the suggested SNOMED CT concepts for local codes as term mappings. */
  @Input() suggestedMappings = false;
  /** ISO date/time of the recording; defaults to now. */
  @Input() time?: string;
  /** Show only what the starting composition filled in, as a compact screen of a recording. */
  @Input() filledOnly = false;
  @Output() changed = new EventEmitter<OpenehrFormChange>();
  /** Id of the field that has the focus, to find its part of the JSON through `links`. */
  @Output() focused = new EventEmitter<string>();

  root!: FormInstance;

  /** Stable objects for the autocomplete, which reacts to every new reference. */
  private readonly searches = new WeakMap<FormInstance, { binding: { ecl: string; title: string }; term: { code: string; display: string } | null }>();
  private openedAt = new Date().toISOString();

  private shown = new WeakSet<FormInstance>();
  visible = (i: FormInstance): boolean => !this.filledOnly || this.shown.has(i);

  /** Preferred terms of the SNOMED CT codes the form shows, from the terminology server. */
  private terms = new Map<string, string>();
  private termsRequest?: Subscription;

  constructor(
    private readonly clipboard: Clipboard,
    private readonly terminology: TerminologyService,
    private readonly destroyRef: DestroyRef,
  ) {}

  readonly option = currentOption;
  readonly filled = hasValue;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['template'] || changes['composition']) {
      const model = buildFormModel(this.template);
      this.loadTerms(model);
      this.root = this.composition ? readComposition(model, this.composition) : newInstance(model);
      this.openedAt = new Date().toISOString();
    }
    if (changes['template'] || changes['composition'] || changes['filledOnly']) {
      // Fixed when the form opens, so a field does not vanish while someone clears it.
      this.shown = new WeakSet();
      const mark = (i: FormInstance): void => {
        if (!hasValue(i)) return;
        this.shown.add(i);
        for (const list of i.children.values()) list.forEach(mark);
      };
      mark(this.root);
    }
    // Let the parent finish its own change detection before it receives the first value.
    Promise.resolve().then(() => this.emit());
  }

  emit(): void {
    const origins = new Map<JsonObject, FormInstance>();
    const composition = buildComposition(this.root, {
      template: this.template, time: this.time ?? this.openedAt, suggestedMappings: this.suggestedMappings,
      track: (element, field) => origins.set(element, field),
    });
    this.changed.emit({
      composition,
      links: this.linksOf(composition, origins),
      missing: missingRequired(this.root).length,
      errors: allFields(this.root).filter((f) => fieldError(f)).length,
    });
  }

  /** Stable id per field copy, for linking it to the JSON. */
  private readonly ids = new WeakMap<FormInstance, string>();
  private nextId = 0;
  idOf(i: FormInstance): string {
    let id = this.ids.get(i);
    if (!id) this.ids.set(i, (id = `f${++this.nextId}`));
    return id;
  }

  focus(i: FormInstance): void {
    this.focused.emit(this.idOf(i));
  }

  private linksOf(json: JsonObject | null, origins: Map<JsonObject, FormInstance>): Map<string, string[]> {
    const links = new Map<string, string[]>();
    const walk = (v: unknown, ptr: string): void => {
      if (!v || typeof v !== 'object') return;
      const field = origins.get(v as JsonObject);
      if (field) links.set(ptr, [this.idOf(field)]);
      for (const [k, x] of Object.entries(v)) walk(x, `${ptr}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`);
    };
    walk(json, '');
    return links;
  }

  instances(parent: FormInstance, def: FormNode): FormInstance[] {
    return parent.children.get(def.id) ?? [];
  }

  add(parent: FormInstance, def: FormNode): void {
    this.instances(parent, def).push(newInstance(def));
    this.emit();
  }

  remove(parent: FormInstance, def: FormNode, index: number): void {
    const list = this.instances(parent, def);
    list.splice(index, 1);
    if (!list.length) list.push(newInstance(def));
    this.emit();
  }

  canAdd(parent: FormInstance, def: FormNode): boolean {
    const max = def.node.occurrences?.upper;
    return !this.filledOnly && def.repeats && def.options.length + def.children.length > 0 && (max == null || this.instances(parent, def).length < max);
  }

  setOption(i: FormInstance, index: number): void {
    i.option = index;
    const units = i.def.options[index].units?.[0]?.units;
    i.value = units ? { units } : {};
    this.searches.delete(i);
    this.emit();
  }

  search(i: FormInstance) {
    let s = this.searches.get(i);
    if (!s) {
      s = {
        binding: { ecl: currentOption(i)!.ecl!, title: i.def.name },
        term: i.value.code ? { code: i.value.code, display: i.value.display ?? i.value.code } : null,
      };
      this.searches.set(i, s);
    }
    return s;
  }

  setConcept(i: FormInstance, concept: { code?: string; display?: string } | null): void {
    i.value = concept?.code ? { code: concept.code, display: concept.display } : {};
    this.emit();
  }

  datePart = (i: FormInstance) => i.value.text?.slice(0, 10) ?? '';
  timePart = (i: FormInstance) => i.value.text?.slice(11, 16) ?? '';

  /** openEHR allows partial date/times, so the time is optional. */
  setDateTime(i: FormInstance, date: string, time: string): void {
    i.value.text = date ? (time ? `${date}T${time}:00` : date) : '';
    this.emit();
  }

  error(i: FormInstance): FieldError | null {
    return fieldError(i);
  }

  range(i: FormInstance): string {
    const r = numberRange(i);
    return r ? formatRange(r) : '';
  }

  /** SNOMED CT meaning of the question itself. */
  meaning(i: FormInstance | FormNode): { code: string; label: string; suggested: boolean } | null {
    const node = 'def' in i ? i.def.node : i.node;
    const own = node.bindings.find((b) => b.family === 'SNOMED CT');
    if (own) return { code: own.code, label: this.sct(own.code, own.text), suggested: false };
    const s = suggestedNodeBinding(node);
    return s ? { code: s.code, label: this.sct(s.code, s.display), suggested: true } : null;
  }

  /** The usual way of writing a concept: "364090009 |Systemic arterial pressure|". */
  sct(code: string, fallback?: string | null): string {
    const term = this.terms.get(code) ?? fallback;
    return term && term !== code ? `${code} |${term}|` : code;
  }

  /** One request for every SNOMED CT code the form can show. */
  private loadTerms(model: FormNode): void {
    const codes = new Set<string>();
    const walk = (d: FormNode): void => {
      const m = this.meaning(d);
      if (m) codes.add(m.code);
      for (const o of d.options) for (const c of o.codes ?? []) mappingsForCode(d.node.archetypeRootId, c, true).forEach((x) => codes.add(x.code));
      d.children.forEach(walk);
    };
    walk(model);
    this.termsRequest?.unsubscribe();
    this.termsRequest = this.terminology
      .getConceptStatuses([...codes])
      .pipe(catchError(() => of(null)), takeUntilDestroyed(this.destroyRef))
      .subscribe((statuses) => {
        this.terms = new Map([...(statuses ?? new Map()).entries()].filter(([, st]) => !!st.display).map(([code, st]) => [code, st.display!]));
      });
  }

  /** What is recorded for the chosen answer: the local code, and its SNOMED CT concept if it has one. */
  answer(i: FormInstance): { local: string; sct: { label: string; suggested: boolean }[] } | null {
    const code = currentOption(i)?.codes?.find((c) => c.code === i.value.code);
    if (!code) return null;
    const fallback = suggestedValueBinding(i.def.node.archetypeRootId, code)?.display;
    const sct = mappingsForCode(i.def.node.archetypeRootId, code, this.suggestedMappings).map((m) => ({ label: this.sct(m.code, fallback), suggested: m.suggested }));
    return { local: code.code, sct };
  }

  optionKey(o: FieldOption): string {
    if (o.suggested) return 'suggestedSearch';
    return o.type === 'coded-search' || o.type === 'coded-list' ? 'coded' : o.type;
  }

  /** What the info menu of a field or group shows: its openEHR identity, its bindings, and the recorded answer. */
  bindingInfo(i: FormInstance): {
    openehr: string;
    question: { label: string; suggested: boolean } | null;
    answers: { kind: 'ecl' | 'suggestedEcl' | 'local'; text: string }[];
    recorded: string | null;
  } {
    const node = i.def.node;
    const m = this.meaning(i);
    const answers: { kind: 'ecl' | 'suggestedEcl' | 'local'; text: string }[] = [];
    for (const o of i.def.options ?? []) {
      if (o.type === 'coded-search' && o.ecl) answers.push({ kind: o.suggested ? 'suggestedEcl' : 'ecl', text: o.ecl });
      if ((o.type === 'coded-list' || o.type === 'ordinal') && o.codes?.length) {
        const lines = o.codes.map((c) => {
          const sct = mappingsForCode(node.archetypeRootId, c, true).map((x) => this.sct(x.code, suggestedValueBinding(node.archetypeRootId, c)?.display));
          return `${c.code} ${c.text ?? ''}${sct.length ? ' → SCT: ' + sct.join(', ') : ''}`;
        });
        answers.push({ kind: 'local', text: lines.join('\n') });
      }
    }
    const types = [...new Set((i.def.options ?? []).map((o) => o.rmType).filter(Boolean))];
    const openehr = [
      node.archetypeRootId,
      `${node.rmType}${node.nodeId ? ' · ' + node.nodeId : ''}${types.length ? ' · ' + types.join(' | ') : ''}`,
      node.archetypePath || node.path,
    ].filter(Boolean).join('\n');
    let recorded: string | null = null;
    const a = this.answer(i);
    if (a) recorded = `local::${a.local}${a.sct.length ? ' → SCT: ' + a.sct.map((s) => s.label).join(', ') : ''}`;
    else if (currentOption(i)?.type === 'coded-search' && i.value.code) recorded = `SNOMED-CT::${this.sct(i.value.code, i.value.display)}`;
    return { openehr, question: m ? { label: this.sct(m.code), suggested: m.suggested } : null, answers, recorded };
  }

  copy(text: string): void {
    this.clipboard.copy(text);
  }
}

import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { TranslocoModule } from '@jsverse/transloco';
import { AppMaterialModule } from '../../app-material.module';
import { BindingsModule } from '../../bindings.module';
import { JsonObject } from '../json-links';
import { OptTemplate } from '../opt-model';
import { formatRange } from '../opt-parser';
import { suggestedNodeBinding } from '../term-binding-catalog';
import { buildComposition, mappingsForCode, readComposition } from './composition';
import { FieldError, FieldOption, FormInstance, FormNode, allFields, buildFormModel, currentOption, fieldError, hasValue, missingRequired, newInstance, numberRange } from './form-model';

export interface OpenehrFormChange {
  /** openEHR canonical JSON, or null while the form is empty. */
  composition: JsonObject | null;
  /** Number of required items without a value. */
  missing: number;
  /** Number of values outside the template's constraints. */
  errors: number;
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
  @Output() changed = new EventEmitter<OpenehrFormChange>();

  root!: FormInstance;

  /** Stable objects for the autocomplete, which reacts to every new reference. */
  private readonly searches = new WeakMap<FormInstance, { binding: { ecl: string; title: string }; term: { code: string; display: string } | null }>();
  private openedAt = new Date().toISOString();

  readonly option = currentOption;
  readonly filled = hasValue;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['template'] || changes['composition']) {
      const model = buildFormModel(this.template);
      this.root = this.composition ? readComposition(model, this.composition) : newInstance(model);
      this.openedAt = new Date().toISOString();
    }
    // Let the parent finish its own change detection before it receives the first value.
    Promise.resolve().then(() => this.emit());
  }

  emit(): void {
    this.changed.emit({
      composition: buildComposition(this.root, { template: this.template, time: this.time ?? this.openedAt, suggestedMappings: this.suggestedMappings }),
      missing: missingRequired(this.root).length,
      errors: allFields(this.root).filter((f) => fieldError(f)).length,
    });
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
    return def.repeats && def.options.length + def.children.length > 0 && (max == null || this.instances(parent, def).length < max);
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
  meaning(i: FormInstance): { code: string; suggested: boolean } | null {
    const own = i.def.node.bindings.find((b) => b.family === 'SNOMED CT');
    if (own) return { code: own.code, suggested: false };
    const s = suggestedNodeBinding(i.def.node);
    return s ? { code: s.code, suggested: true } : null;
  }

  /** What is recorded for the chosen answer: "at0048 → SNOMED CT 6736007". */
  answerHint(i: FormInstance): string {
    const code = currentOption(i)?.codes?.find((c) => c.code === i.value.code);
    if (!code) return '';
    const mapped = mappingsForCode(i.def.node.archetypeRootId, code, this.suggestedMappings).map((m) => m.code);
    return mapped.length ? `${code.code} → SNOMED CT ${mapped.join(', ')}` : code.code;
  }

  optionKey(o: FieldOption): string {
    return o.type === 'coded-search' || o.type === 'coded-list' ? 'coded' : o.type;
  }
}

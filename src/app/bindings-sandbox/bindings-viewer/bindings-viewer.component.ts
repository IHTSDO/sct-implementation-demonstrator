import { Component, EventEmitter, Input, OnChanges, Output, OnInit, SimpleChanges } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { SnackAlertComponent } from 'src/app/alerts/snack-alert';
import { LinkedConcept, isLinkedBinding, toLinkedConcept } from 'src/app/bindings/linked-binding/linked-binding.utils';
import { CalculatedExpression } from 'src/app/bindings/calculated-binding/calculated-expression';
import { groupCellKey, rowKey } from 'src/app/bindings/sdc/sdc-keys';
import { SdcToolkit, loadSdcToolkit } from 'src/app/bindings/sdc/sdc-loader';

/** Demo subject for the generated QuestionnaireResponse and the resources extracted from it. */
const DEMO_SUBJECT = { reference: 'Patient/123' };

@Component({
    selector: 'app-bindings-viewer',
    templateUrl: './bindings-viewer.component.html',
    styleUrl: './bindings-viewer.component.css',
    standalone: false
})
export class BindingsViewerComponent implements OnInit, OnChanges {

  @Input() spec: any;
  @Input() showTitle: boolean = true;
  // Optional edition URI forwarded to terminology-backed bindings (pin a SNOMED edition).
  @Input() editionUri?: string;
  /** Optional FHIR base URL for all bindings; defaults to the site-wide terminology server. */
  @Input() terminologyServer?: string;
  /** Emits the extracted FHIR transaction Bundle each time it is rebuilt. */
  @Output() responseBundleChange = new EventEmitter<any>();

  output: any = {};
  outputStr: string = '{}';

  response: any = {};
  responseStr: string = '{}';
  /** SDC Questionnaire for the spec, with the extraction extensions declared in the spec. */
  questionnaire: any = {};
  /** QuestionnaireResponse for the values entered so far. */
  questionnaireResponse: any = {};
  /** Transaction Bundle extracted (SDC $extract) from the QuestionnaireResponse. */
  responseBundle: any = {};
  responseBundleStr: string = '{}';

  /** Concept currently selected in each link-source field, keyed by binding id. */
  sourceValues: Record<string, LinkedConcept | null> = {};

  /** Parsed SDC calculatedExpression (or parse error) per Calculated binding. */
  private calculations = new Map<any, { expression?: CalculatedExpression; error?: string }>();

  /** SDC export/extraction code, loaded on demand; set once the Questionnaire is built. */
  private sdc?: SdcToolkit;

  constructor(private _snackBar: MatSnackBar) { } 
  ngOnChanges(changes: SimpleChanges): void {
    if (changes['spec']) {
      this.sourceValues = {};
      this.spec?.bindings?.forEach((binding: any) => {
        // A new viewer starts with the spec's own row count, even if the spec object was reused.
        binding.initialCount ??= binding.count ?? 1;
        binding.count = binding.initialCount;
        binding.type = this.normalizeBindingType(binding.type);
        // Group children render once per group row; they are not repeatable on their own.
        (binding.bindings ?? []).forEach((child: any) => {
          child.count = 1;
          child.type = this.normalizeBindingType(child.type);
        });
      });
      this.compileCalculations();
    }
    // After type normalization, which the Questionnaire builder relies on.
    if (changes['spec'] || changes['terminologyServer']) {
      const spec = this.spec;
      loadSdcToolkit().then(sdc => {
        if (spec !== this.spec) {
          return;
        }
        this.sdc = sdc;
        this.questionnaire = spec ? sdc.buildQuestionnaire(spec, { terminologyServer: this.terminologyServer }) : {};
        if (Object.keys(this.output).length) {
          this.refreshResponseBundle();
        }
      });
    }
  }

  /** Parse every Calculated binding's expression once per spec; unknown %variables are reported. */
  private compileCalculations(): void {
    this.calculations = new Map();
    const ids = new Set((this.spec?.bindings ?? []).map((b: any) => b.id).filter((id: any) => !!id));
    (this.spec?.bindings ?? [])
      .filter((binding: any) => binding.type === 'Calculated')
      .forEach((binding: any) => {
        try {
          const expression = new CalculatedExpression(binding.calculatedExpression ?? '');
          const unknown = expression.variables.filter(name => !ids.has(name));
          this.calculations.set(binding, unknown.length
            ? { error: `Unknown variable: ${unknown.map(name => '%' + name).join(', ')}` }
            : { expression });
        } catch (error: any) {
          this.calculations.set(binding, { error: `Invalid calculated expression: ${error?.message ?? error}` });
        }
      });
  }

  /** Recompute Calculated bindings from the current values of the fields they reference. */
  private updateCalculations(): void {
    this.calculations.forEach(({ expression }, binding) => {
      if (!expression) {
        return;
      }
      const variables: Record<string, number | null> = {};
      expression.variables.forEach(name => {
        const source = this.spec.bindings.find((b: any) => b.id === name);
        const raw = source ? this.output[source.title]?.value : null;
        variables[name] = raw === null || raw === undefined || raw === '' ? null : Number(raw);
      });
      const value = expression.evaluate(variables);
      if (value === null) {
        delete this.output[binding.title];
      } else {
        this.output[binding.title] = binding.code ? { code: binding.code, value } : { value };
      }
    });
  }

  calculatedValue(binding: any): number | null {
    return this.output[binding.title]?.value ?? null;
  }

  calculatedError(binding: any): string | null {
    return this.calculations.get(binding)?.error ?? null;
  }

  ngOnInit(): void {
  }

  addRow(binding: any) {
    binding.count++;
  }

  removeRow(binding: any) {
    if (!binding.bindings?.length) {
      // Drop the value captured in the row being removed.
      const key = this.rowKey(binding, binding.count - 1);
      if (this.output[key]) {
        delete this.output[key];
        this.outputStr = JSON.stringify(this.output, null, 2);
        this.refreshResponse();
      }
    }
    if (binding.bindings?.length) {
      // Drop the values captured in the Group row being removed.
      const prefix = `${binding.title} [${binding.count}] / `;
      Object.keys(this.output).filter(key => key.startsWith(prefix)).forEach(key => delete this.output[key]);
      this.outputStr = JSON.stringify(this.output, null, 2);
      this.refreshResponse();
    }
    binding.count--;
  }

  getBindingType(binding: any): string {
    return this.normalizeBindingType(binding?.type);
  }

  /** Fixed answer options (bindings without ECL), one per line; coded options show their code. */
  optionsAsText(binding: any): string {
    return (binding?.options ?? [])
      .map((o: any) => o?.code ? `${o.code} |${o.display ?? ''}|` : `${o?.display ?? ''}`)
      .join('\n');
  }

  /** Output key for a child field in a given row of a Group binding. */
  groupKey(group: any, row: number, child: any): string {
    return groupCellKey(group.title, row, child.title);
  }

  /** Output key for a row of a repeatable field: the title, then `Title [n]` from the second row. */
  rowKey(binding: any, row: number): string {
    return rowKey(binding.title, row);
  }

  /** Whether the info menu has anything to show for this binding (or, for a Group, its children). */
  hasInfo(binding: any): boolean {
    const own = !!(binding?.code || binding?.ecl || binding?.valueSetUrl || binding?.eclTemplate ||
      binding?.options?.length || binding?.unit || binding?.calculatedExpression);
    return own || (binding?.bindings ?? []).some((child: any) => this.hasInfo(child));
  }

  isLinked(binding: any): boolean {
    return isLinkedBinding(binding);
  }

  bindingTitleById(id: string): string {
    return this.spec?.bindings?.find((b: any) => b.id === id)?.title ?? '';
  }

  recordSourceValue(binding: any, value: any): void {
    if (!binding?.id) {
      return;
    }
    this.sourceValues = { ...this.sourceValues, [binding.id]: toLinkedConcept(value) };
  }

  isSupportedBindingType(binding: any): boolean {
    return [
      'Autocomplete',
      'Select (Single)',
      'Select (Multiple)',
      'Options',
      'Multi-prefix search select',
      'Section header',
      'Text box',
      'Integer',
      'Decimal',
      'Checkbox',
      'Checkbox multiple',
      'Group',
      'Calculated'
    ].includes(this.getBindingType(binding));
  }

  private normalizeBindingType(type: string | null | undefined): string {
    const normalizedType = (type || '').trim().toLowerCase();
    switch (normalizedType) {
      case 'autocomplete':
        return 'Autocomplete';
      case 'select':
      case 'select (single)':
        return 'Select (Single)';
      case 'select (multiple)':
        return 'Select (Multiple)';
      case 'options':
        return 'Options';
      case 'multi-prefix search select':
        return 'Multi-prefix search select';
      case 'section header':
        return 'Section header';
      case 'text box':
      case 'textbox':
        return 'Text box';
      case 'integer':
        return 'Integer';
      case 'decimal':
        return 'Decimal';
      case 'checkbox':
        return 'Checkbox';
      case 'checkbox multiple':
        return 'Checkbox multiple';
      case 'group':
        return 'Group';
      case 'calculated':
        return 'Calculated';
      default:
        return type || '';
    }
  }

  optionSelected(title: string, code: string, event: any) {
    this.output[title] = {
      code: code,
      value: event
    }

    // remove code property if null
    if (!code) {
      delete this.output[title].code;
    }

    this.updateCalculations();
    this.outputStr = JSON.stringify(this.output, null, 2);
    this.refreshResponse();
  }

  refreshResponse() {
    this.response = {};
    for (let binding of this.spec.bindings) {
      this.response[binding.title] = {};
      if (binding.code) {
        this.response[binding.title].code = binding.code;
      }
      if (binding.unit) {
        this.response[binding.title].unit = binding.unit;
      }
    }
    for (let [key, value] of Object.entries(this.output)) {
        this.response[key] = this.response[key] ?? {};
        if (this.output[key].code) {
          this.response[key].code = this.output[key].code;
        }
        if (this.output[key].value) {
          this.response[key].value = this.output[key].value;
        }
    }
    this.responseStr = JSON.stringify(this.response, null, 2);
    this.refreshResponseBundle();
  }

  /** Rebuild the QuestionnaireResponse and extract the FHIR resources from it (SDC $extract). */
  refreshResponseBundle() {
    const sdc = this.sdc;
    if (!sdc) {
      return; // Rebuilt as soon as the toolkit has loaded.
    }
    this.questionnaireResponse = sdc.buildQuestionnaireResponse(this.spec, this.output, {
      questionnaireUrl: this.questionnaire?.url,
      subject: DEMO_SUBJECT
    });
    this.responseBundle = sdc.extractBundle(this.questionnaire, this.questionnaireResponse);
    this.responseBundleStr = JSON.stringify(this.responseBundle, null, 2);
    this.responseBundleChange.emit(this.responseBundle);
  }

  copyToClipboard(ecl: string) {
    navigator.clipboard.writeText(ecl);
    this._snackBar.openFromComponent(SnackAlertComponent, {
      duration: 2000,
      data: "Copied to clipboard"
    });
  }
}

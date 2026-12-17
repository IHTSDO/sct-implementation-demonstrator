import { SNOMED_SYSTEM } from './sdc-constants';
import { groupCellKey, rowKey } from './sdc-keys';
import { QuestionnaireSpec, isQuantityBinding, questionnaireLayout } from './sdc-questionnaire';

/**
 * Builds the QuestionnaireResponse for a bindings spec from the values captured by the bindings
 * viewer. `output` is keyed by field title; repeated rows use `Title [n]` (n >= 2) and Group cells
 * use `Group [row] / Child`, each entry holding `{ value }`.
 */

export interface ResponseContext {
  questionnaireUrl?: string;
  subject?: any;
  authored?: string;
}

export function buildQuestionnaireResponse(spec: QuestionnaireSpec, output: Record<string, any>, context: ResponseContext = {}): any {
  const layout = questionnaireLayout(spec);
  const items: any[] = [];

  (spec.bindings ?? []).forEach(binding => {
    const linkId = layout.linkIds.get(binding)!;
    if (binding.type === 'Section header') {
      return;
    }
    if (binding.type === 'Group') {
      for (let row = 0; row < (binding.count ?? 1); row++) {
        const children = (binding.bindings ?? [])
          .map((child: any) => answeredItem(child, layout.linkIds.get(child)!,
            [output[groupCellKey(binding.title, row, child.title)]?.value]))
          .filter((child: any) => !!child);
        if (children.length) {
          items.push({ linkId, text: binding.title, item: children });
        }
      }
      return;
    }
    const raws = [];
    for (let row = 0; row < (binding.count ?? 1); row++) {
      raws.push(output[rowKey(binding.title, row)]?.value);
    }
    const item = answeredItem(binding, linkId, raws);
    if (item) {
      items.push(item);
    }
  });

  const response: any = {
    resourceType: 'QuestionnaireResponse',
    status: 'completed',
    authored: context.authored ?? new Date().toISOString(),
    item: items
  };
  if (context.questionnaireUrl) {
    response.questionnaire = context.questionnaireUrl;
  }
  if (context.subject) {
    response.subject = context.subject;
  }
  if (layout.wrapperLinkId) {
    response.item = items.length ? [{ linkId: layout.wrapperLinkId, text: spec.title, item: items }] : [];
  }
  return response;
}

function answeredItem(binding: any, linkId: string, raws: any[]): any {
  const answer = raws
    .flatMap(raw => Array.isArray(raw) ? raw : [raw])
    .map(raw => toAnswer(binding, raw))
    .filter(answer => !!answer);
  return answer.length ? { linkId, text: binding.title, answer } : null;
}

/** One captured value as a QuestionnaireResponse answer, or null when empty/unsupported. */
export function toAnswer(binding: any, raw: any): any {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }
  switch (binding.type) {
    case 'Decimal':
    case 'Integer':
    case 'Calculated': {
      const value = Number(raw);
      if (raw === '' || Number.isNaN(value)) {
        return null;
      }
      if (isQuantityBinding(binding)) {
        return {
          valueQuantity: {
            value,
            unit: binding.unit.display,
            system: binding.unit.system ?? SNOMED_SYSTEM,
            code: binding.unit.code
          }
        };
      }
      return binding.type === 'Integer' ? { valueInteger: Math.trunc(value) } : { valueDecimal: value };
    }
    case 'Text box': {
      const text = String(raw).trim();
      return text ? { valueString: text } : null;
    }
  }
  if (typeof raw === 'boolean') {
    return { valueBoolean: raw };
  }
  if (typeof raw === 'string') {
    const text = raw.trim();
    return text ? { valueString: text } : null;
  }
  if (typeof raw === 'object') {
    if (typeof raw.code === 'string' && raw.code) {
      return { valueCoding: { system: raw.system ?? SNOMED_SYSTEM, code: raw.code, display: raw.display } };
    }
    if (!raw.code && typeof raw.display === 'string' && raw.display) {
      return { valueString: raw.display };
    }
  }
  return null;
}

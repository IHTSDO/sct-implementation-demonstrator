import { OptBinding, OptNode, OptTemplate } from '../../shared/openehr/opt-model';
import { SuggestionRow, bindingReview, suggestionsFor } from '../../shared/openehr/term-binding-catalog';

/** Containers that add nesting but little meaning for a reader; hidden unless asked for. */
const STRUCTURAL = new Set(['HISTORY', 'ITEM_TREE', 'ITEM_LIST', 'ITEM_SINGLE', 'ITEM_TABLE', 'EVENT_CONTEXT', 'ITEM_STRUCTURE']);

export type Highlight = 'bound' | 'unbound' | 'localOnly' | 'partly' | 'external' | 'stamped' | 'removed' | 'suggested' | 'review';

export interface ViewNode {
  node: OptNode;
  children: ViewNode[];
  /** The node itself matches the search or highlight, not just something inside it. */
  match: boolean;
}

export interface TreeOptions {
  showStructure: boolean;
  showSlots: boolean;
  search: string;
  highlight: Highlight | null;
}

/** Bindings of a node and of the local codes it offers. */
export const allBindings = (n: OptNode): OptBinding[] => [...n.bindings, ...n.values.flatMap((v) => v.codeSet?.codes.flatMap((c) => c.bindings ?? []) ?? [])];

/** A parsed template plus everything the explorer derives from it once. */
export class ExplorerTemplate {
  readonly byId: Map<string, OptNode>;
  readonly suggestions: SuggestionRow[];
  readonly highlights: Record<Highlight, Set<string>>;
  private readonly haystacks = new Map<string, string>();

  constructor(readonly template: OptTemplate) {
    const { nodes, findings: f } = template;
    this.byId = new Map(nodes.map((n) => [n.id, n]));
    this.suggestions = suggestionsFor(template);
    const ids = (test: (n: OptNode) => boolean) => new Set(nodes.filter(test).map((n) => n.id));
    this.highlights = {
      bound: ids((n) => n.kind === 'element' && n.bindings.length > 0),
      unbound: ids((n) => n.kind === 'element' && !n.removed && !n.bindings.length),
      localOnly: new Set(f.localOnlyValueSets),
      partly: new Set(f.partlyBoundValueSets),
      external: new Set(f.externalValueSets),
      stamped: ids((n) => allBindings(n).some((b) => b.version)),
      removed: ids((n) => n.removed),
      suggested: new Set(this.suggestions.map((s) => s.node.id)),
      review: ids((n) => allBindings(n).some((b) => !!bindingReview(b))),
    };
  }

  isVisibleKind(n: OptNode, o: Pick<TreeOptions, 'showStructure' | 'showSlots'>): boolean {
    if (n === this.template.root) return true;
    if (n.kind === 'slot') return o.showSlots;
    return n.kind !== 'structure' || !STRUCTURAL.has(n.rmType) || o.showStructure;
  }

  /** The visible tree: hidden nodes are skipped and their children take their place. */
  tree(o: TreeOptions): ViewNode | null {
    const q = o.search.trim().toLowerCase();
    const filtering = !!q || !!o.highlight;
    const matches = (n: OptNode) => (!o.highlight || this.highlights[o.highlight].has(n.id)) && (!q || this.haystack(n).includes(q));
    const build = (node: OptNode): ViewNode[] => {
      const children = node.children.flatMap(build);
      if (!this.isVisibleKind(node, o)) return children;
      const match = filtering && matches(node);
      return filtering && !match && !children.length ? [] : [{ node, children, match }];
    };
    return build(this.template.root)[0] ?? null;
  }

  private haystack(n: OptNode): string {
    let text = this.haystacks.get(n.id);
    if (text === undefined) {
      text = [
        n.name, n.archetypeText, n.nodeId, n.archetypeId, n.rmType,
        ...allBindings(n).flatMap((b) => [b.code, b.terminologyRaw]),
        ...n.values.flatMap((v) => [v.rmType, ...(v.codeSet?.codes.flatMap((c) => [c.code, c.text]) ?? []), ...(v.units?.map((u) => u.units) ?? [])]),
      ].filter(Boolean).join(' ').toLowerCase();
      this.haystacks.set(n.id, text);
    }
    return text;
  }
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV of the suggested bindings; kept apart from the archetypes' own bindings on purpose. */
export function suggestionsToCsv(rows: SuggestionRow[]): string {
  const head = ['archetype_id', 'archetype_path', 'node_or_code', 'text', 'kind', 'terminology', 'code', 'display', 'ecl', 'status'];
  const body = rows.map((r) => [r.node.archetypeRootId, r.node.archetypePath, r.target, r.text, r.kind, 'SNOMED CT', r.code, r.display, r.ecl, 'suggestion, not part of the archetype']);
  return [head, ...body].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * Light helpers shared by the bindings viewer, NCPT and the SDC toolkit. Keep this file free of
 * imports from the toolkit so importing it does not pull the toolkit into a static bundle.
 */

/** URL- and file-name-safe slug, e.g. `Nutrition Diagnosis` -> `nutrition-diagnosis`. */
export function slugify(text: string | undefined): string {
  return (text ?? 'form').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'form';
}

/**
 * Keys under which the bindings viewer stores captured values: the field title for the first row,
 * `Title [n]` for further rows of a repeatable field, `Group [row] / Child` for Group cells.
 */
export function rowKey(title: string, row: number): string {
  return row === 0 ? title : `${title} [${row + 1}]`;
}

export function groupCellKey(groupTitle: string, row: number, childTitle: string): string {
  return `${groupTitle} [${row + 1}] / ${childTitle}`;
}

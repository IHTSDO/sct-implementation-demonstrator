import { Component, Inject } from '@angular/core';
import { Clipboard } from '@angular/cdk/clipboard';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService } from '@jsverse/transloco';

import { CatalogAntigen, CatalogProduct, VaccineCatalog } from '../immunization-schedule.model';

export interface VaccineTerminologyDialogData {
  catalog: VaccineCatalog;
  /** What the dialog was opened from, e.g. "MMR · Dose 2 of 2". */
  heading: string;
  /** Products to show; the first is focused. Empty when only the antigens are known. */
  products: CatalogProduct[];
  /** Antigens of the dose, used when no product is known. */
  antigens: string[];
  /** Localised antigen name. */
  antigenName: (id: string) => string;
}

/** One antigen of the focused product: product -> antigen grouper -> target disease. */
interface Layer {
  antigen: CatalogAntigen;
  name: string;
  /** Diagram row centre, in SVG units. */
  y: number;
  diseaseLabel: string;
}

interface CvxLink {
  cvx: string;
  name: string;
  exact: boolean;
}

const ROW = 64;
const TOP = 16;
/** Product box: wrapped term lines plus the concept id. */
const LINE = 15;
const WRAP_CHARS = 32;
const MAX_LINES = 7;

/**
 * Shows the terminology behind a vaccine: the SNOMED CT product, the antigen groupers it falls
 * under (what schedule rules count), the target diseases (FHIR targetDisease), the CDSi, WHO
 * SMART and ICD-11 crosswalks, the CVX types that map to the product, and the other products
 * that carry each antigen.
 */
@Component({
  selector: 'app-vaccine-terminology-dialog',
  templateUrl: './vaccine-terminology-dialog.component.html',
  styleUrls: ['./vaccine-terminology-dialog.component.css'],
  standalone: false,
})
export class VaccineTerminologyDialogComponent {
  product?: CatalogProduct;
  layers: Layer[] = [];
  cvx: CvxLink[] = [];
  /** Other products per antigen, for the alternatives panels. */
  alternatives = new Map<string, CatalogProduct[]>();
  height = 0;
  /** Product term wrapped for the diagram box. */
  productLines: string[] = [];
  productTop = 0;
  productHeight = 0;
  readonly columns = ['antigen', 'grouper', 'disease', 'crosswalk', 'ecl'];

  constructor(
    @Inject(MAT_DIALOG_DATA) public data: VaccineTerminologyDialogData,
    private readonly clipboard: Clipboard,
    private readonly snackBar: MatSnackBar,
    private readonly transloco: TranslocoService,
  ) {
    this.focus(data.products[0]);
  }

  /** Products the user can switch between at the top: the ones passed in, plus any picked from alternatives. */
  get choices(): CatalogProduct[] {
    const list = [...this.data.products];
    if (this.product && !list.some((p) => p.code === this.product!.code)) list.unshift(this.product);
    return list;
  }

  focus(product: CatalogProduct | undefined): void {
    this.product = product;
    const antigenIds = product?.antigens.length ? product.antigens : this.data.antigens;
    const antigens = antigenIds
      .map((id) => this.data.catalog.antigens.find((a) => a.id === id))
      .filter((a): a is CatalogAntigen => !!a);
    // The product box grows with its term; antigens and product are centred on each other.
    this.productLines = product ? this.wrap(product.display) : [];
    this.productHeight = 20 + Math.max(1, this.productLines.length) * LINE + 18;
    const blockHeight = Math.max(1, antigens.length) * ROW;
    const content = Math.max(blockHeight, this.productHeight);
    this.productTop = TOP + (content - this.productHeight) / 2;
    const blockTop = TOP + (content - blockHeight) / 2;
    this.layers = antigens.map((antigen, i) => ({
      antigen,
      name: this.data.antigenName(antigen.id),
      y: blockTop + i * ROW + ROW / 2,
      diseaseLabel: this.shorten(antigen.targetDisease.display ?? antigen.targetDisease.code, 21),
    }));
    this.height = content + TOP * 2;
    this.cvx = product
      ? this.data.catalog.cvx.flatMap((c) => {
          const link = c.products.find((p) => p.code === product.code);
          return link ? [{ cvx: c.cvx, name: c.name, exact: link.exact }] : [];
        }).sort((a, b) => Number(b.exact) - Number(a.exact) || a.cvx.localeCompare(b.cvx))
      : [];
    this.alternatives = new Map(
      antigens.map((a) => [
        a.id,
        this.data.catalog.products
          .filter((p) => p.antigens.includes(a.id) && p.code !== product?.code)
          .sort((x, y) => Number(!!y.grouper) - Number(!!x.grouper) || x.antigens.length - y.antigens.length || x.display.localeCompare(y.display)),
      ]),
    );
  }

  selectByCode(code: string): void {
    this.focus(this.choices.find((p) => p.code === code));
  }

  /** Edition date from the version URI, e.g. ".../version/20260701" -> "2026-07-01". */
  get edition(): string {
    const version = this.data.catalog.meta.snomedVersion;
    const date = /(\d{4})(\d{2})(\d{2})$/.exec(version);
    return date ? `${date[1]}-${date[2]}-${date[3]}` : version;
  }

  /** Product box centre, in SVG units. */
  get productY(): number {
    return this.productTop + this.productHeight / 2;
  }

  /** Baseline centre of a wrapped term line. */
  lineY(index: number): number {
    return this.productTop + 12 + index * LINE + LINE / 2;
  }

  edge(layer: Layer): string {
    const x1 = 240;
    const x2 = 268;
    const mid = (x1 + x2) / 2;
    return `M${x1} ${this.productY} C${mid} ${this.productY}, ${mid} ${layer.y}, ${x2} ${layer.y}`;
  }

  sameAntigens(product: CatalogProduct): boolean {
    const target = this.product?.antigens ?? this.data.antigens;
    return product.antigens.length === target.length && target.every((a) => product.antigens.includes(a));
  }

  copy(text: string): void {
    this.clipboard.copy(text);
    this.snackBar.open(this.transloco.translate('benefitsDemo.vaccineTerminology.copied'), undefined, { duration: 1500 });
  }

  /** Word-wraps a term into diagram lines, ending with an ellipsis when it does not fit. */
  private wrap(text: string): string[] {
    const lines: string[] = [];
    let current = '';
    for (const word of text.split(/\s+/)) {
      if (current && (current + ' ' + word).length > WRAP_CHARS) {
        lines.push(current);
        current = word;
      } else {
        current = current ? current + ' ' + word : word;
      }
    }
    if (current) lines.push(current);
    if (lines.length > MAX_LINES) {
      lines.length = MAX_LINES;
      lines[MAX_LINES - 1] = this.shorten(lines[MAX_LINES - 1] + ' …', WRAP_CHARS);
    }
    return lines.map((l) => this.shorten(l, WRAP_CHARS));
  }

  private shorten(text: string, max: number): string {
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }
}

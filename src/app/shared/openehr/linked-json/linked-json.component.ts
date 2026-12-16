import { Clipboard } from '@angular/cdk/clipboard';
import { Component, ElementRef, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { AppMaterialModule } from '../../app-material.module';
import { JsonLine, JsonValue, jsonLines } from '../json-links';

/** Pretty-printed JSON whose parts can be linked to items, highlighted and clicked. */
@Component({
  selector: 'app-openehr-linked-json',
  templateUrl: './linked-json.component.html',
  styleUrls: ['./linked-json.component.css'],
  standalone: true,
  imports: [AppMaterialModule, TranslocoModule],
})
export class LinkedJsonComponent implements OnChanges {
  @Input() json: JsonValue = null;
  /** JSON pointer -> ids of the items found there (see `invertPointers`). */
  @Input() links: Map<string, string[]> = new Map();
  @Input() selected: string | null = null;
  /** `focus`: mark the selected part in yellow, as the place being written. */
  @Input() tone: 'select' | 'focus' = 'select';
  @Input() label = 'JSON';
  /** When set, a download button saves the JSON under this name (without extension). */
  @Input() fileName = '';
  @Output() picked = new EventEmitter<string>();

  lines: JsonLine[] = [];

  constructor(
    private readonly host: ElementRef<HTMLElement>,
    private readonly clipboard: Clipboard,
    private readonly snackBar: MatSnackBar,
    private readonly transloco: TranslocoService,
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['json'] || changes['links']) this.lines = this.json == null ? [] : jsonLines(this.json, this.links);
    // Also when the JSON changes: a field being filled in only now gets its lines.
    if ((changes['selected'] || changes['json']) && this.selected) setTimeout(() => this.scrollToSelected());
  }

  isSelected(line: JsonLine): boolean {
    return !!this.selected && line.links.includes(this.selected);
  }

  /** Pick the innermost item under the click. */
  pick(line: JsonLine): void {
    if (line.links.length) this.picked.emit(line.links[line.links.length - 1]);
  }

  copy(): void {
    this.clipboard.copy(JSON.stringify(this.json, null, 2));
    this.snackBar.open(this.transloco.translate('openehr.json.copied'), undefined, { duration: 2000 });
  }

  download(): void {
    const url = URL.createObjectURL(new Blob([JSON.stringify(this.json, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.fileName}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private scrollToSelected(): void {
    const box = this.host.nativeElement.querySelector<HTMLElement>('.json-box');
    const line = box?.querySelector<HTMLElement>('.line.selected');
    if (!box || !line) return;
    const b = box.getBoundingClientRect();
    const l = line.getBoundingClientRect();
    if (l.top < b.top || l.bottom > b.bottom) box.scrollTop += l.top - b.top - 12;
  }
}

import { Clipboard } from '@angular/cdk/clipboard';
import { Component, Inject } from '@angular/core';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { saveAs } from 'file-saver';

export interface NcptFhirDocument {
  label: string;
  jsonString: string;
  fileName: string;
}

export interface NcptFhirTab {
  label: string;
  description: string;
  /** One JSON document per form (or a single one); several show a form selector. */
  documents: NcptFhirDocument[];
}

export interface NcptBundleDialogData {
  summary: string;
  tabs: NcptFhirTab[];
}

@Component({
  selector: 'app-ncpt-bundle-dialog',
  templateUrl: './ncpt-bundle-dialog.component.html',
  styleUrls: ['./ncpt-bundle-dialog.component.css'],
  standalone: false
})
export class NcptBundleDialogComponent {
  /** Selected document index per tab. */
  selected: number[];

  constructor(
    @Inject(MAT_DIALOG_DATA) public data: NcptBundleDialogData,
    private clipboard: Clipboard,
    private snackBar: MatSnackBar
  ) {
    this.selected = data.tabs.map(() => 0);
  }

  current(tabIndex: number): NcptFhirDocument {
    return this.data.tabs[tabIndex].documents[this.selected[tabIndex]];
  }

  download(tabIndex: number): void {
    const document = this.current(tabIndex);
    const blob = new Blob([document.jsonString], { type: 'application/fhir+json;charset=utf-8' });
    saveAs(blob, document.fileName);
  }

  copy(tabIndex: number): void {
    this.clipboard.copy(this.current(tabIndex).jsonString);
    this.snackBar.open('JSON copied to the clipboard', 'Close', { duration: 2000 });
  }
}

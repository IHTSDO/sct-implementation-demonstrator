import { Clipboard } from '@angular/cdk/clipboard';
import { Component, Inject } from '@angular/core';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { saveAs } from 'file-saver';

export interface NcptBundleDialogData {
  jsonString: string;
  fileName: string;
  entryCount: number;
}

@Component({
  selector: 'app-ncpt-bundle-dialog',
  templateUrl: './ncpt-bundle-dialog.component.html',
  styleUrls: ['./ncpt-bundle-dialog.component.css'],
  standalone: false
})
export class NcptBundleDialogComponent {
  constructor(
    @Inject(MAT_DIALOG_DATA) public data: NcptBundleDialogData,
    private clipboard: Clipboard,
    private snackBar: MatSnackBar
  ) {}

  download(): void {
    const blob = new Blob([this.data.jsonString], { type: 'application/fhir+json;charset=utf-8' });
    saveAs(blob, this.data.fileName);
  }

  copy(): void {
    this.clipboard.copy(this.data.jsonString);
    this.snackBar.open('FHIR Bundle copied to the clipboard', 'Close', { duration: 2000 });
  }
}

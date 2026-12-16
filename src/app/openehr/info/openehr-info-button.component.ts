import { Component, ContentChild, Input, TemplateRef } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { OpenehrInfoDialogComponent } from './openehr-info-dialog.component';

/** Small info button; the `<ng-template>` inside it is the explanation shown in a dialog. */
@Component({
  selector: 'app-openehr-info',
  template: `@if (text) {
      <button mat-stroked-button color="accent" type="button" class="text-button" (click)="open($event)" aria-haspopup="dialog"><mat-icon>{{ icon }}</mat-icon>{{ text }}</button>
    } @else {
      <button mat-icon-button type="button" class="info-button" (click)="open($event)" [attr.aria-label]="label || title" aria-haspopup="dialog"><mat-icon>info_outline</mat-icon></button>
    }`,
  styles: [
    `:host { display: inline-flex; vertical-align: middle; } .info-button { --mat-icon-button-state-layer-size: 32px; width: 32px; height: 32px; padding: 6px; line-height: 1; color: #0277bd; } .info-button mat-icon { width: 20px; height: 20px; font-size: 20px; }`,
  ],
  standalone: false,
})
export class OpenehrInfoButtonComponent {
  @Input() title = '';
  @Input() label = '';
  /** Show a labelled button instead of the small info icon. */
  @Input() text = '';
  @Input() icon = 'info_outline';
  @ContentChild(TemplateRef) content!: TemplateRef<unknown>;

  constructor(private readonly dialog: MatDialog) {}

  open(event: Event): void {
    event.stopPropagation();
    this.dialog.open(OpenehrInfoDialogComponent, { data: { title: this.title, content: this.content }, width: '640px', maxWidth: '94vw', autoFocus: 'dialog' });
  }
}

import { Component, Inject, TemplateRef, ViewEncapsulation } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { NavigationStart, Router } from '@angular/router';
import { filter } from 'rxjs';

@Component({
  selector: 'app-openehr-info-dialog',
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <mat-dialog-content class="openehr-info-content"><ng-container *ngTemplateOutlet="data.content"></ng-container></mat-dialog-content>
    <mat-dialog-actions align="end" *transloco="let t; prefix: 'openehr'">
      <button mat-button mat-dialog-close>{{ t('close') }}</button>
    </mat-dialog-actions>
  `,
  // The projected explanation belongs to another component, so these styles must reach it.
  encapsulation: ViewEncapsulation.None,
  styles: [
    `.mat-mdc-dialog-container .openehr-info-content { color: rgba(0, 0, 0, 0.8); line-height: 1.5; letter-spacing: normal; } .openehr-info-content p { margin: 0 0 10px; } .openehr-info-content > :first-child { margin-bottom: 14px; }`,
  ],
  standalone: false,
})
export class OpenehrInfoDialogComponent {
  constructor(
    @Inject(MAT_DIALOG_DATA) readonly data: { title: string; content: TemplateRef<unknown> },
    ref: MatDialogRef<OpenehrInfoDialogComponent>,
    router: Router,
  ) {
    // Links inside the explanation lead to another screen of the demo.
    router.events.pipe(filter((e) => e instanceof NavigationStart), takeUntilDestroyed()).subscribe(() => ref.close());
  }
}

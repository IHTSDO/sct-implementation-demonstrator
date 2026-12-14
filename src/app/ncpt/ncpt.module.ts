import { ClipboardModule } from '@angular/cdk/clipboard';
import { NgModule } from '@angular/core';
import { RouterModule } from '@angular/router';
import { AppMaterialModule } from '../shared/app-material.module';
import { BindingsModule } from '../shared/bindings.module';
import { UiSharedModule } from '../shared/ui-shared.module';
import { NcptBundleDialogComponent } from './ncpt-bundle-dialog/ncpt-bundle-dialog.component';
import { NcptComponent } from './ncpt.component';

/** Lazy-loaded NCPT demo (route `/ncpt`). */
@NgModule({
  declarations: [NcptComponent, NcptBundleDialogComponent],
  imports: [
    AppMaterialModule,
    ClipboardModule,
    BindingsModule,
    UiSharedModule,
    RouterModule.forChild([{ path: '', component: NcptComponent }]),
  ],
})
export class NcptModule {}

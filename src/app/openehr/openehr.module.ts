import { NgModule } from '@angular/core';
import { TRANSLOCO_SCOPE, TranslocoModule } from '@jsverse/transloco';
import { OpenehrTemplateFormComponent } from '../shared/openehr/form/openehr-form.component';
import { LinkedJsonComponent } from '../shared/openehr/linked-json/linked-json.component';
import { UiSharedModule } from '../shared/ui-shared.module';
import { OpenehrInfoButtonComponent } from './info/openehr-info-button.component';
import { OpenehrInfoDialogComponent } from './info/openehr-info-dialog.component';
import { OpenehrBindingsComponent } from './openehr-bindings/openehr-bindings.component';
import { OpenehrExplorerComponent } from './openehr-explorer/openehr-explorer.component';
import { OpenehrHomeComponent } from './openehr-home/openehr-home.component';
import { OpenehrRoutingModule } from './openehr-routing.module';
import { OpenehrScenarioComponent } from './openehr-scenario/openehr-scenario.component';

/**
 * SNOMED CT in openEHR (/openehr): teaching demo adapted from Anne Højen's
 * github.com/aHoejen/snomed-in-openehr. Reusable openEHR code lives in shared/openehr.
 */
@NgModule({
  declarations: [OpenehrHomeComponent, OpenehrBindingsComponent, OpenehrScenarioComponent, OpenehrExplorerComponent, OpenehrInfoButtonComponent, OpenehrInfoDialogComponent],
  imports: [UiSharedModule, TranslocoModule, OpenehrRoutingModule, LinkedJsonComponent, OpenehrTemplateFormComponent],
  providers: [{ provide: TRANSLOCO_SCOPE, useValue: 'openehr' }],
})
export class OpenehrModule {}

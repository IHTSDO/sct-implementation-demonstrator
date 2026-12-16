import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { OpenehrBindingsComponent } from './openehr-bindings/openehr-bindings.component';
import { OpenehrExplorerComponent } from './openehr-explorer/openehr-explorer.component';
import { OpenehrHomeComponent } from './openehr-home/openehr-home.component';
import { OpenehrScenarioComponent } from './openehr-scenario/openehr-scenario.component';

const routes: Routes = [
  { path: '', component: OpenehrHomeComponent },
  { path: 'scenarios/:id', component: OpenehrScenarioComponent },
  { path: 'bindings', component: OpenehrBindingsComponent },
  { path: 'explorer', component: OpenehrExplorerComponent },
  { path: 'explorer/:templateId', component: OpenehrExplorerComponent },
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule],
})
export class OpenehrRoutingModule {}

import { Component } from '@angular/core';
import { OPENEHR_TEMPLATES } from '../openehr-templates.config';
import { SCENARIOS } from '../scenarios';

type FlowStep = 'archetypes' | 'template' | 'instance' | 'fhir' | 'snomed';

/** Landing page of the openEHR demo: how the pieces fit together, then the clinical scenarios. */
@Component({
  selector: 'app-openehr-home',
  templateUrl: './openehr-home.component.html',
  styleUrls: ['./openehr-home.component.css'],
  standalone: false,
})
export class OpenehrHomeComponent {
  readonly scenarios = SCENARIOS;
  readonly steps: { key: Exclude<FlowStep, 'snomed'>; icon: string; tone: string }[] = [
    { key: 'archetypes', icon: 'extension', tone: 'def' },
    { key: 'template', icon: 'view_quilt', tone: 'def' },
    { key: 'instance', icon: 'edit_note', tone: 'inst' },
    { key: 'fhir', icon: 'send', tone: 'msg' },
  ];
  /** Definition steps lead to the explorer, the others to the scenarios. */
  readonly definitionSteps: FlowStep[] = ['archetypes', 'template'];
  readonly external: Record<string, string> = {
    archetypes: 'https://ckm.openehr.org/ckm/',
    snomed: 'https://browser.ihtsdotools.org/',
  };

  templateLabel(id: string): string {
    return OPENEHR_TEMPLATES.find((t) => t.id === id)?.label ?? id;
  }
}

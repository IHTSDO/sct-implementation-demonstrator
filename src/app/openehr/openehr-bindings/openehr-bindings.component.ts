import { Component } from '@angular/core';
import { GUIDE_LINKS } from '../guide-links';
import { SCENARIOS } from '../scenarios';

/** A short explainer: how openEHR archetypes bind to SNOMED CT, in the practical guide's terms. */
@Component({
  selector: 'app-openehr-bindings',
  templateUrl: './openehr-bindings.component.html',
  styleUrls: ['./openehr-bindings.component.css'],
  standalone: false,
})
export class OpenehrBindingsComponent {
  readonly scenarios = SCENARIOS;
  readonly guide = GUIDE_LINKS;

  /** How a coded item can get its answers, from least to most interoperable (as in the practical guide). */
  readonly ways = [
    { key: 'text', stored: 'DV_TEXT "Lying flat"' },
    { key: 'local', stored: 'local::at1003' },
    { key: 'bound', stored: 'local::at0067 → SCT 33586001' },
    { key: 'external', stored: 'SNOMED-CT::368208006' },
  ];
}

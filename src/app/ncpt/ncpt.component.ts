import { HttpClient } from '@angular/common/http';
import { Component, OnDestroy, OnInit, QueryList, ViewChild, ViewChildren } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Subject, lastValueFrom, takeUntil } from 'rxjs';
import { TerminologyService } from '../services/terminology.service';
import { RefsetViewerComponent } from '../util/refset-viewer/refset-viewer.component';
import { BindingsViewerComponent } from '../bindings-sandbox/bindings-viewer/bindings-viewer.component';
import { NcptBundleDialogComponent, NcptBundleDialogData, NcptFhirDocument } from './ncpt-bundle-dialog/ncpt-bundle-dialog.component';
import { slugify } from '../bindings/sdc/sdc-keys';

const BUNDLE_FILE_NAME = 'ncpt-demo-bundle.json';

/**
 * The page always uses SnowstormX, whatever server is selected site-wide, so the NCPT reference set
 * is guaranteed to be available. SnowstormX loads the refset (published in the International
 * Derivatives package) into its International Edition.
 */
const NCPT_FHIR_BASE = 'https://implementation-demo.snomedtools.org/fhir';
const NCPT_SERVER_NAME = 'SnowstormX';
const INTERNATIONAL_EDITION_URI = 'http://snomed.info/sct/900000000000207008';

const NCPT_REFSET_ECL = '^ 1303957004 |Nutrition Care Process Terminology reference set|';
/** Same value set as the Problem and structured Etiology fields in Nutrition Diagnosis.json. */
const NCPT_DIAGNOSIS_ECL = `${NCPT_REFSET_ECL} AND (< 404684003 |Clinical finding| OR < 413350009 |Finding with explicit context (situation)|)`;
/** Same value set as the Intervention type field in NCPT_Intervention_form.json. */
const NCPT_INTERVENTION_ECL = `${NCPT_REFSET_ECL} AND < 71388002 |Procedure|`;

export type RefsetView = 'all' | 'diagnoses' | 'interventions';

/** Refset viewer filters: each one is an ECL query run against the terminology server. */
const REFSET_VIEWS: Record<RefsetView, { label: string; ecl: string; note: string }> = {
  all: {
    label: 'All members',
    ecl: NCPT_REFSET_ECL,
    note: 'All members of the NCPT reference set.'
  },
  diagnoses: {
    label: 'Nutrition diagnoses',
    ecl: NCPT_DIAGNOSIS_ECL,
    note: 'Nutrition diagnosis value set, used by the Problem and Etiology (nutrition problem) fields.'
  },
  interventions: {
    label: 'Nutrition interventions',
    ecl: NCPT_INTERVENTION_ECL,
    note: 'Nutrition intervention value set, used by the Intervention type field.'
  }
};

@Component({
    selector: 'app-ncpt',
    templateUrl: './ncpt.component.html',
    styleUrl: './ncpt.component.css',
    standalone: false
})
export class NcptComponent implements OnInit, OnDestroy {

  @ViewChild('refsetViewer') refsetViewerComponent: RefsetViewerComponent | undefined;
  @ViewChildren(BindingsViewerComponent) formViewers!: QueryList<BindingsViewerComponent>;

  emptySpec: any = {};
  specs = [
    { specFile: "Nutrition Assessment.json", spec: this.emptySpec },
    { specFile: "Nutrition Diagnosis.json", spec: this.emptySpec },
    { specFile: "NCPT_Intervention_form.json", spec: this.emptySpec },
  ];

  readonly fhirBase = NCPT_FHIR_BASE;
  readonly serverName = NCPT_SERVER_NAME;

  /**
   * Latest versioned International Edition URI on SnowstormX, e.g.
   * http://snomed.info/sct/900000000000207008/version/20260701 (unversioned if the lookup fails).
   */
  editionUri: string | undefined;
  editionResolved = false;

  /** Active tab: the forms in order, then the refset viewer. */
  selectedTab = 0;
  /** Bumped by Save to recreate the forms empty (simulated save, nothing is stored). */
  formsVersion = 0;

  /** Refset viewer filter: the whole refset or one of the value sets used by the forms. */
  refsetView: RefsetView = 'all';
  readonly refsetViews = Object.entries(REFSET_VIEWS).map(([value, view]) => ({ value, ...view }));

  private destroy$ = new Subject<void>();

  constructor(
    private http: HttpClient,
    private terminologyService: TerminologyService,
    private snackBar: MatSnackBar,
    private dialog: MatDialog
  ) { }

  ngOnInit() {
    this.loadSpecs();

    this.terminologyService.getLatestCodeSystemVersionFromServer(NCPT_FHIR_BASE, INTERNATIONAL_EDITION_URI)
      .pipe(takeUntil(this.destroy$))
      .subscribe(uri => {
        this.editionUri = uri;
        this.editionResolved = true;
        setTimeout(() => this.updateRefset());
      });
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Release date of the resolved edition, formatted YYYY-MM-DD (empty if unversioned). */
  get editionDate(): string {
    const date = this.editionUri?.split('/version/')[1] ?? '';
    return date.length === 8 ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}` : date;
  }

  get refsetEcl(): string {
    return REFSET_VIEWS[this.refsetView].ecl;
  }

  get refsetNote(): string {
    return REFSET_VIEWS[this.refsetView].note;
  }

  eclCopied() {
    this.snackBar.open('ECL copied to the clipboard', 'OK', { duration: 2000 });
  }

  nextForm() {
    this.selectedTab = Math.min(this.selectedTab + 1, this.specs.length - 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** Demo only: nothing is stored. Clear the forms and go back to the first one. */
  simulateSave() {
    this.snackBar.open(
      'Demo only: the record was not saved. In a real system it would be stored in the EHR. The forms have been cleared.',
      'OK',
      { duration: 8000 }
    );
    this.formsVersion++;
    this.selectedTab = 0;
    this.hasCapturedData = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** True when any form has captured at least one value; drives the Start over button. */
  hasCapturedData = false;

  /** Recompute after the viewers settle, so the flag never changes mid change detection. */
  onResponseChange() {
    setTimeout(() => this.hasCapturedData = this.capturedEntries.length > 0);
  }

  /** Clear every form and return to the first one, without the simulated save. */
  startOver() {
    this.formsVersion++;
    this.selectedTab = 0;
    this.hasCapturedData = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    this.snackBar.open('The forms have been cleared.', 'OK', { duration: 3000 });
  }

  /** Transaction entries extracted (SDC $extract) from every form's QuestionnaireResponse. */
  get capturedEntries(): any[] {
    return (this.formViewers?.toArray() ?? []).flatMap(viewer => viewer.responseBundle?.entry ?? []);
  }

  /** One FHIR transaction Bundle with the resources extracted from all forms, or null when empty. */
  private buildBundle(): any | null {
    const entries = this.capturedEntries;
    if (!entries.length) {
      return null;
    }
    return {
      resourceType: 'Bundle',
      type: 'transaction',
      timestamp: new Date().toISOString(),
      entry: entries
    };
  }

  private notifyEmptyBundle() {
    this.snackBar.open('Nothing captured yet: fill in at least one field.', 'OK', { duration: 5000 });
  }

  /** Per-form SDC artefacts: the Questionnaire and the QuestionnaireResponse for the current answers. */
  private formDocuments(kind: 'questionnaire' | 'questionnaireResponse'): NcptFhirDocument[] {
    return (this.formViewers?.toArray() ?? []).map(viewer => {
      const title = viewer.spec?.title ?? 'Form';
      const suffix = kind === 'questionnaire' ? 'questionnaire' : 'questionnaire-response';
      return {
        label: title,
        jsonString: JSON.stringify(viewer[kind], null, 2),
        fileName: `${slugify(title)}-${suffix}.json`
      };
    });
  }

  /** Show the extracted Bundle, plus the SDC Questionnaires and QuestionnaireResponses behind it. */
  viewBundle() {
    const bundle = this.buildBundle();
    if (!bundle) {
      this.notifyEmptyBundle();
      return;
    }
    const counts = new Map<string, number>();
    bundle.entry.forEach((entry: any) => {
      const type = entry.resource.resourceType;
      counts.set(type, (counts.get(type) ?? 0) + 1);
    });
    const data: NcptBundleDialogData = {
      summary: [...counts].map(([type, count]) => `${count} ${type}`).join(' · '),
      tabs: [
        {
          label: 'Extracted resources',
          description: 'Transaction Bundle produced by SDC extraction ($extract) from the QuestionnaireResponses.',
          documents: [{ label: 'Bundle', jsonString: JSON.stringify(bundle, null, 2), fileName: BUNDLE_FILE_NAME }]
        },
        {
          label: 'QuestionnaireResponses',
          description: 'The answers captured in each form.',
          documents: this.formDocuments('questionnaireResponse')
        },
        {
          label: 'Questionnaires (SDC)',
          description: 'SDC Questionnaires with the extraction rules (definitionExtract, item.definition, observationExtract).',
          documents: this.formDocuments('questionnaire')
        }
      ]
    };
    this.dialog.open(NcptBundleDialogComponent, { data, width: '960px', maxWidth: '95vw', maxHeight: '90vh' });
  }

  /** Download the combined FHIR transaction Bundle. */
  downloadBundle() {
    const bundle = this.buildBundle();
    if (!bundle) {
      this.notifyEmptyBundle();
      return;
    }
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/fhir+json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = BUNDLE_FILE_NAME;
    link.click();
    URL.revokeObjectURL(url);
  }

  loadSpecs() {
    this.specs.forEach(async (spec) => {
      spec.spec = this.emptySpec;
      const data: any = await lastValueFrom(this.http.get('assets/specs/ncpt/' + spec.specFile));
      spec.spec = data;
    });
  }

  updateRefset() {
    // Load the refset members the first time the viewer is shown.
    const viewer = this.refsetViewerComponent;
    if (viewer && !viewer.refsetMembers.length && !viewer.searching) {
      viewer.cleanAndGetMembers();
    }
  }

}

import { HttpClient } from '@angular/common/http';
import { Component, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { Subject, lastValueFrom, takeUntil } from 'rxjs';
import { TerminologyService } from '../services/terminology.service';
import { RefsetViewerComponent } from '../util/refset-viewer/refset-viewer.component';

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

@Component({
    selector: 'app-ncpt',
    templateUrl: './ncpt.component.html',
    styleUrl: './ncpt.component.css',
    standalone: false
})
export class NcptComponent implements OnInit, OnDestroy {

  @ViewChild('refsetViewer') refsetViewerComponent: RefsetViewerComponent | undefined;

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

  /** Refset viewer filter: the whole refset or only the nutrition diagnosis value set. */
  refsetView: 'all' | 'diagnoses' = 'all';

  private destroy$ = new Subject<void>();

  constructor(private http: HttpClient, private terminologyService: TerminologyService) { }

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
    return this.refsetView === 'diagnoses' ? NCPT_DIAGNOSIS_ECL : NCPT_REFSET_ECL;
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

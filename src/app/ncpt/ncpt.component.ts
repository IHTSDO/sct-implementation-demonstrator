import { HttpClient } from '@angular/common/http';
import { Component, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { Subject, distinctUntilChanged, filter, lastValueFrom, switchMap, takeUntil } from 'rxjs';
import { TerminologyService } from '../services/terminology.service';
import { RefsetViewerComponent } from '../util/refset-viewer/refset-viewer.component';

/** The NCPT reference set is published in the SNOMED International Derivatives package. */
const DERIVATIVES_EDITION_URI = 'http://snomed.info/sct/705115006';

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

  /**
   * Latest versioned Derivatives URI on the current server, e.g.
   * http://snomed.info/sct/705115006/version/20260701. Undefined while resolving, or when
   * the server has no Derivatives edition (fields then use the site-wide edition).
   */
  editionUri: string | undefined;
  editionResolved = false;
  derivativesMissing = false;

  /** Refset viewer filter: the whole refset or only the nutrition diagnosis value set. */
  refsetView: 'all' | 'diagnoses' = 'all';

  private destroy$ = new Subject<void>();

  constructor(private http: HttpClient, private terminologyService: TerminologyService) { }

  ngOnInit() {
    this.loadSpecs();

    this.terminologyService.snowstormFhirBase$
      .pipe(
        filter(base => !!base),
        distinctUntilChanged(),
        switchMap(base => {
          this.editionResolved = false;
          return this.terminologyService.getLatestCodeSystemVersionFromServer(base, DERIVATIVES_EDITION_URI);
        }),
        takeUntil(this.destroy$)
      )
      .subscribe(uri => {
        // Without a matching CodeSystem the service echoes the unversioned URI back.
        this.derivativesMissing = !uri.startsWith(`${DERIVATIVES_EDITION_URI}/version/`);
        this.editionUri = this.derivativesMissing ? undefined : uri;
        this.editionResolved = true;
        setTimeout(() => this.updateRefset());
      });
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Release date of the resolved Derivatives edition, formatted YYYY-MM-DD. */
  get editionDate(): string {
    const date = this.editionUri?.split('/version/')[1] ?? '';
    return date.length === 8 ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}` : date;
  }

  /** Key that recreates the bindings when the pinned edition changes. */
  get editionKey(): string {
    return this.editionUri ?? 'site-edition';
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
    // Load once per viewer instance; a new edition recreates the viewer.
    const viewer = this.refsetViewerComponent;
    if (viewer && !viewer.refsetMembers.length && !viewer.searching) {
      viewer.cleanAndGetMembers();
    }
  }

}

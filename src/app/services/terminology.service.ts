import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { catchError, concatMap, finalize, firstValueFrom, map, Observable, of, shareReplay, tap, throwError, timeout } from 'rxjs';
import { MatSnackBar } from '@angular/material/snack-bar';
import { SnackAlertComponent } from '../alerts/snack-alert';
import { BehaviorSubject, combineLatest } from 'rxjs';
import { debounceTime, distinctUntilChanged, startWith } from 'rxjs/operators';


type ConceptType = {
  code: string;
  display: string;
};

type Relationship = {
  type: ConceptType;
  target: ConceptType;
};

type NormalForm = {
  groups: Relationship[][];
};

interface CodeDisplay {
  code: string;
  display?: string;
}

/** Canonical FHIR ValueSet summary for picker UIs (`url` is authoritative). */
export interface ValueSetSummary {
  url: string;
  title: string;
}

/** Parsed outcome from CodeSystem/$validate-code. */
export interface ValidateCodeResult {
  result: boolean;
  inactive?: boolean;
  message?: string;
  display?: string;
  requestError?: boolean;
}

/**
 * Terminology server implementation, detected from `CapabilityStatement.software.name`.
 * Drives server-specific request formats (e.g. the language refset dialect in Accept-Language).
 */
export type TerminologyServerKind = 'snowstorm' | 'snowstorm-lite' | 'ontoserver' | 'other';

/** Active replacement concept from inactive association translate. */
export interface SnomedReplacementConcept {
  code: string;
  display: string;
}

export interface ConceptStatus {
  active: boolean;
  display: string | null;
}

@Injectable({
  providedIn: 'root'
})

export class TerminologyService {
  
  
  /** Pause between consecutive terminology requests of one flow, to stay under server rate limits. */
  static readonly REQUEST_PACING_MS = 300;
  /** Servers that block bursts quickly get a longer pause (public Snowstorm sits behind a strict WAF). */
  static readonly STRICT_SERVER_PACING_MS = 1000;
  private static readonly STRICT_SERVERS = ['snomedbrowser.org'];

  snowstormFhirBase = '';
  defaultFhirUrlParam = 'http://snomed.info/sct'; // 'http://snomed.info/sct/11000221109/version/20211130'
  fhirUrlParam = this.defaultFhirUrlParam;
  lang = 'en';
  languageRefsetConcept: any = null;

  private snowstormFhirBaseSubject = new BehaviorSubject<string>(this.snowstormFhirBase);
  private fhirUrlParamSubject = new BehaviorSubject<string>(this.fhirUrlParam);
  private langSubject = new BehaviorSubject<string>(this.lang);
  private languageRefsetConceptSubject = new BehaviorSubject<any>(this.languageRefsetConcept);
  private context!: any;
  private contextSubject = new BehaviorSubject<any>(this.context);
  private editionNameSubject = new BehaviorSubject<string>('Edition');

  private expandValuesetCache = new Map<string, { timestamp: number, data: any }>();
  private readonly CACHE_LIMIT = 100;
  private readonly CACHE_DURATION = 20 * 60 * 60 * 1000; // 20 hours in milliseconds
  private readonly CACHE_KEY = 'valueSetCache';

  /** Session cache and in-flight deduplication for `GET ValueSet` list (sandbox picker). */
  private valueSetsListCache = new Map<string, ValueSetSummary[]>();
  private valueSetsListInFlight = new Map<string, Observable<ValueSetSummary[]>>();

  /** Server kind per FHIR base; persisted because a server's implementation practically never changes. */
  private serverKindCache = new Map<string, { kind: TerminologyServerKind; timestamp: number }>();
  private serverKindInFlight = new Map<string, Observable<TerminologyServerKind>>();
  private readonly SERVER_KIND_CACHE_KEY = 'terminologyServerKinds';
  private readonly SERVER_KIND_CACHE_DURATION = 30 * 24 * 60 * 60 * 1000; // 30 days
  private serverKindSubject = new BehaviorSubject<TerminologyServerKind>('other');

  public editionsDetails$: BehaviorSubject<any[]> = new BehaviorSubject<any[]>([]);
  public languages$: BehaviorSubject<string[]> = new BehaviorSubject<string[]>(['cs', 'da', 'de', 'en', 'es', 'et', 'fi', 'fr', 'it', 'ko', 'mi', 'nl', 'no', 'sv']);
  public filteredLanguageMetadata$: BehaviorSubject<any> = new BehaviorSubject<any>({ contexts: [] });
  public contexts$: BehaviorSubject<any[]> = new BehaviorSubject<any[]>([]);
  
  /** Full language metadata for all editions (used for on-the-fly context calculation) */
  private languageMetadata: any = { editions: [] };


  // For external components to subscribe to
  snowstormFhirBase$ = this.snowstormFhirBaseSubject.asObservable();
  fhirUrlParam$ = this.fhirUrlParamSubject.asObservable();
  lang$ = this.langSubject.asObservable();
  languageRefsetConcept$ = this.languageRefsetConceptSubject.asObservable();
  context$ = this.contextSubject.asObservable();
  editionName$ = this.editionNameSubject.asObservable();
  serverKind$ = this.serverKindSubject.asObservable();

  /**
   * Emits `edition|language` whenever the selected edition or the computed
   * language context changes. Selecting an edition updates the language
   * context afterwards, so changes are debounced into one emission; use this
   * for results that depend on both (e.g. displays in the edition's language).
   */
  editionAndLanguage$: Observable<string> = combineLatest([
    this.fhirUrlParam$,
    this.lang$,
    this.languageRefsetConcept$,
    this.context$,
    this.serverKind$
  ]).pipe(
    debounceTime(300),
    map(() => `${this.fhirUrlParam}|${this.getComputedLanguageContext()}`),
    distinctUntilChanged()
  );

  /**
   * Emits the current `edition|language` key immediately and again whenever it
   * changes. Use it to (re)load expansions whose displays depend on the selected
   * edition and language, e.g. option lists rendered by the bindings.
   */
  editionAndLanguageNow$(): Observable<string> {
    return this.editionAndLanguage$.pipe(
      startWith(`${this.fhirUrlParam}|${this.getComputedLanguageContext()}`),
      distinctUntilChanged()
    );
  }


  constructor(private http: HttpClient, private _snackBar: MatSnackBar) { 
    this.loadCache();
    this.loadServerKindCache();
    this.loadLanguageMetadata();
  }

  /** Load language metadata for on-the-fly context calculation */
  private loadLanguageMetadata(): void {
    this.http.get('assets/language/national-language-metadata.json').subscribe({
      next: (data: any) => {
        this.languageMetadata = data || { editions: [] };
      },
      error: () => {
        this.languageMetadata = { editions: [] };
      }
    });
  }

  setSnowstormFhirBase(url: string) {
    this.snowstormFhirBase = url;
    this.snowstormFhirBaseSubject.next(url);
    this.languageRefsetConcept = null;
    this.serverKindSubject.next(this.getServerKind(url));
    this.detectServerKind(url).subscribe((kind) => {
      if (this.snowstormFhirBase === url && this.serverKindSubject.value !== kind) {
        this.serverKindSubject.next(kind);
      }
    });
  }
  
  setFhirUrlParam(url: string) {
    this.fhirUrlParam = url;
    this.fhirUrlParamSubject.next(url);
    this.languageRefsetConcept = null;
    
    // Update edition name when URL changes
    this.getCodeSystem(url).subscribe((response: any) => {
      const editionName = response?.entry?.[0]?.resource?.title?.replace('SNOMED CT release ', '') || 'Edition';
      this.editionNameSubject.next(editionName);
    });
  }

  setFhirUrlParamLocal(url: string) {
    this.fhirUrlParam = url;
    this.languageRefsetConcept = null;
  }
  
  setLang(lang: string) {
    this.lang = lang;
    this.langSubject.next(lang);
    this.setLanguageRefsetConcept(null);
    this.setContext(null);
  }

  setLanguageRefsetConcept(languageRefsetConcept: any) {
    this.languageRefsetConcept = languageRefsetConcept;
    this.languageRefsetConceptSubject.next(languageRefsetConcept);
    this.setContext(null);
  }

  setContext(context: any) {
    this.context = context;
    this.contextSubject.next(context);
  }

  getSnowstormFhirBase() {
    return this.snowstormFhirBase;
  }

  getFhirUrlParam() {
    return this.fhirUrlParam;
  }

  /**
   * Edition URI to record in `coding.version` for concepts picked in the
   * selected edition, or undefined when no specific edition is selected.
   */
  getSelectedEditionVersion(): string | undefined {
    const uri = this.fhirUrlParam;
    return uri && uri.startsWith('http://snomed.info/sct/') ? uri : undefined;
  }

  getLang() {
    return this.lang;
  }

  getLanguageRefsetConcept() {
    return this.languageRefsetConcept;
  }

  getContext() {
    return this.context;
  }

  getComputedLanguageContext(): string {
    if (this.context) {
      const dialects = this.context.languageDialects;
      if (this.isOntoserver() && dialects && this.isSnowstormLanguageFormat(dialects)) {
        const { lang, refsetCode } = this.parseSnowstormLanguageFormat(dialects);
        return this.toLanguageCode(lang, refsetCode);
      }
      return dialects ?? this.lang;
    } else if (this.languageRefsetConcept) {
      const code = String(this.languageRefsetConcept.code);
      if (this.isOntoserver()) {
        return this.toLanguageCode(this.lang, code);
      }
      return this.lang + '-X-' + code;
    } else return this.lang;
  }

  getComputedLanguageContextForSelection(
    lang: string,
    languageRefsetConcept?: any,
    context?: any,
    fhirBase?: string
  ): string {
    const effectiveLang = lang || this.lang;
    const effectiveFhirBase = fhirBase || this.snowstormFhirBase;

    if (context) {
      const dialects = context.languageDialects;
      if (this.isOntoserverBase(effectiveFhirBase) && dialects && this.isSnowstormLanguageFormat(dialects)) {
        const { lang, refsetCode } = this.parseSnowstormLanguageFormat(dialects);
        return this.toLanguageCode(lang, refsetCode);
      }
      return dialects ?? effectiveLang;
    }

    if (languageRefsetConcept) {
      const code = String(languageRefsetConcept.code);
      if (this.isOntoserverBase(effectiveFhirBase)) {
        return this.toLanguageCode(effectiveLang, code);
      }
      return effectiveLang + '-X-' + code;
    }

    return effectiveLang;
  }

  /** True when the configured FHIR base is an Ontoserver (different language refset format). */
  private isOntoserver(): boolean {
    return this.isOntoserverBase(this.snowstormFhirBase);
  }

  private isOntoserverBase(fhirBase: string): boolean {
    return this.getServerKind(fhirBase) === 'ontoserver';
  }

  /**
   * Server kind for a FHIR base, synchronously: the detected kind once `/metadata`
   * has been read, otherwise a guess from the URL until detection completes.
   */
  getServerKind(fhirBase: string = this.snowstormFhirBase): TerminologyServerKind {
    const key = this.serverKindKey(fhirBase);
    return this.serverKindCache.get(key)?.kind ?? this.guessServerKindFromUrl(key);
  }

  /**
   * Detects the server kind from `CapabilityStatement.software.name`, cached per base
   * (memory + localStorage) and deduplicated while in flight. Falls back to the URL
   * guess, uncached, when the metadata cannot be read.
   */
  detectServerKind(fhirBase: string = this.snowstormFhirBase): Observable<TerminologyServerKind> {
    const key = this.serverKindKey(fhirBase);
    if (!key) return of('other');
    const cached = this.serverKindCache.get(key);
    if (cached) return of(cached.kind);
    const inFlight = this.serverKindInFlight.get(key);
    if (inFlight) return inFlight;

    const headers = new HttpHeaders({ 'Accept': 'application/fhir+json' });
    const request$ = this.http.get<any>(`${fhirBase.replace(/\/+$/, '')}/metadata?_summary=true`, { headers }).pipe(
      timeout(10000),
      map((statement) => {
        const name = String(statement?.software?.name ?? '').toLowerCase();
        if (!name) throw new Error('CapabilityStatement without software.name');
        const kind: TerminologyServerKind = name.includes('ontoserver')
          ? 'ontoserver'
          : name.includes('snowstorm lite')
            ? 'snowstorm-lite'
            : name.includes('snowstorm')
              ? 'snowstorm'
              : 'other';
        this.serverKindCache.set(key, { kind, timestamp: Date.now() });
        this.saveServerKindCache();
        return kind;
      }),
      catchError(() => of(this.guessServerKindFromUrl(key))),
      finalize(() => this.serverKindInFlight.delete(key)),
      shareReplay(1)
    );
    this.serverKindInFlight.set(key, request$);
    return request$;
  }

  private serverKindKey(fhirBase: string): string {
    return (fhirBase || '').trim().replace(/\/+$/, '').toLowerCase();
  }

  private guessServerKindFromUrl(fhirBase: string): TerminologyServerKind {
    const url = (fhirBase || '').toLowerCase();
    if (url.includes('ontoserver')) return 'ontoserver';
    if (url.includes('snowstorm-lite')) return 'snowstorm-lite';
    return 'other';
  }

  private loadServerKindCache(): void {
    try {
      const stored = JSON.parse(localStorage.getItem(this.SERVER_KIND_CACHE_KEY) || '{}');
      const now = Date.now();
      Object.entries(stored).forEach(([key, entry]: [string, any]) => {
        if (entry?.kind && now - entry.timestamp < this.SERVER_KIND_CACHE_DURATION) {
          this.serverKindCache.set(key, entry);
        }
      });
    } catch {
      // Storage unavailable or corrupt: detection simply runs again.
    }
  }

  private saveServerKindCache(): void {
    try {
      localStorage.setItem(this.SERVER_KIND_CACHE_KEY, JSON.stringify(Object.fromEntries(this.serverKindCache)));
    } catch {
      // Storage unavailable: the in-memory cache still applies for this session.
    }
  }

  /** Matches Snowstorm format e.g. en-X-900000000000509007 (lang-X-refsetCode). */
  private isSnowstormLanguageFormat(value: string): boolean {
    return /^[a-z]{2}-X-\d+$/i.test(value);
  }

  /** Parses Snowstorm format en-X-900000000000509007 into { lang, refsetCode }. */
  private parseSnowstormLanguageFormat(value: string): { lang: string; refsetCode: string } {
    const match = value.match(/^([a-z]{2})-X-(\d+)$/i);
    if (match) {
      return { lang: match[1], refsetCode: match[2] };
    }
    return { lang: this.lang, refsetCode: '' };
  }

  /** Ontoserver-style language dialect: e.g. en-x-sctlang-00000000-00000000-00000000 */
  private toLanguageCode(lang: string, langRefset: string): string {
    if (langRefset.length > 16) {
      return `${lang}-x-sctlang-${langRefset.substring(0, 8)}-${langRefset.substring(8, 16)}-${langRefset.substring(16)}`;
    } else if (langRefset.length > 8) {
      return `${lang}-x-sctlang-${langRefset.substring(0, 8)}-${langRefset.substring(8)}`;
    } else {
      return `${lang}-x-sctlang-${langRefset}`;
    }
  }

  getCodeSystems() {
    if (!this.snowstormFhirBase) return of({});
    const fhirBase = this.snowstormFhirBase;
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    return this.detectServerKind(fhirBase).pipe(
      concatMap((kind) => {
        let requestUrl = `${fhirBase}/CodeSystem`;
        if (kind === 'ontoserver') {
          requestUrl += `?system=http://snomed.info/sct`;
        }
        return this.http.get<any>(requestUrl, { headers });
      }),
      catchError(this.handleError<any>('getCodeSystems', {}))
    );
  }

  getCodeSystemsFromServer(fhirBase: string, editionUri?: string) {
    let requestUrl = `${fhirBase}/CodeSystem`;
    if (editionUri) {
      requestUrl += `?system=${editionUri}`;
    }
    return this.http.get<any>(requestUrl)
      .pipe(
        catchError(this.handleError<any>('getCodeSystemsFromServer', {}))
      );
  }

  getCodeSystemFromServer(fhirBase: string, versionedUri: string) {
    const requestUrl = `${fhirBase}/CodeSystem?version=${versionedUri}`;
    return this.http.get<any>(requestUrl)
      .pipe(
        catchError(this.handleError<any>('getCodeSystemFromServer', {}))
      );
  }

  /**
   * Resolve the latest versioned CodeSystem URI for a specific edition-level URI
   * on the provided FHIR server.
   * Example:
   * - editionUri:  http://snomed.info/sct/11010000107
   * - versionedUri: http://snomed.info/sct/11010000107/version/20250321
   */
  getLatestCodeSystemVersionFromServer(fhirBase: string, editionUri: string, fallbackVersion?: string): Observable<string> {
    const knownVersionedUri = fallbackVersion || editionUri;
    return this.getCodeSystemsFromServer(fhirBase).pipe(
      map((response: any) => {
        const entries = response?.entry || [];
        const matchingEntries = entries.filter((entry: any) => {
          const version = `${entry?.resource?.version || ''}`;
          return version.startsWith(`${editionUri}/version/`);
        });

        const latestEntry = [...matchingEntries].sort((a: any, b: any) => {
          const aVersion = `${a?.resource?.version || ''}`;
          const bVersion = `${b?.resource?.version || ''}`;
          const aReleaseDate = aVersion.split('/version/')[1] || '';
          const bReleaseDate = bVersion.split('/version/')[1] || '';

          return bReleaseDate.localeCompare(aReleaseDate) || bVersion.localeCompare(aVersion);
        })[0];

        return latestEntry?.resource?.version || knownVersionedUri;
      }),
      catchError(() => of(knownVersionedUri))
    );
  }

  getCodeSystem(version: string) {
    let requestUrl = `${this.snowstormFhirBase}/CodeSystem?version=${version}`;
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(this.handleError<any>('getCodeSystem', {}))
      );
  }

  /**
   * Removes ECL term annotations — the human-readable |Term| written after a concept id.
   * They are optional and cosmetic (the SCTID is authoritative), but their '|' characters
   * collide with FHIR's canonical-URL version separator (url|version) when the ECL is
   * embedded in the $expand `url` query parameter. Strict servers then either reject the
   * request ("Invalid version format for SNOMED") or silently treat everything after the
   * first '|' as a version and drop it — so "<< A |x| OR << B |y|" expands to just "<< A",
   * losing the OR. Stripping the annotations keeps the request identical in meaning while
   * making it safe across servers.
   */
  stripEclTermAnnotations(ecl: string): string {
    if (!ecl) return ecl;
    return ecl.replace(/\|[^|]*\|/g, ' ').replace(/\s+/g, ' ').trim();
  }

  getValueSetExpansionUrl(ecl: string, terms: string, offset?: number, count?:number) {
    if (!offset) offset = 0;
    if (!count) count = 20;
    if (typeof terms != 'string') {
      terms = '';
    }
    let langParam = this.getComputedLanguageContext();
    return `${this.snowstormFhirBase}/ValueSet/$expand?url=${this.fhirUrlParam}?fhir_vs=ecl/${encodeURIComponent(this.stripEclTermAnnotations(ecl))}&count=${count}&offset=${offset}&filter=${encodeURIComponent(terms)}&displayLanguage=${langParam}`;
  }

  getDerivativesValueSetExpansionUrl(ecl: string, terms: string, offset?: number, count?:number) {
    if (!offset) offset = 0;
    if (!count) count = 20;
    if (typeof terms != 'string') {
      terms = '';
    }
    let langParam = this.getComputedLanguageContext();
    const derivativesUri = 'http://snomed.info/sct/705115006';
    return `${this.snowstormFhirBase}/ValueSet/$expand?url=${derivativesUri}?fhir_vs=ecl/${encodeURIComponent(this.stripEclTermAnnotations(ecl))}&count=${count}&offset=${offset}&filter=${encodeURIComponent(terms)}&displayLanguage=${langParam}`;
  }

  expandDerivativesValueSet(ecl: string, terms: string, offset?: number, count?:number): Observable<any> {
    let requestUrl = this.getDerivativesValueSetExpansionUrl(ecl, terms, offset, count);
    const headers = new HttpHeaders({
      'Accept-Language': this.getComputedLanguageContext()
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(this.handleError<any>('expandValueSet', {}))
      );
  }

  /** With `silent`, errors propagate to the caller instead of showing the global snackbar. */
  expandValueSet(ecl: string, terms: string, offset?: number, count?:number, silent = false): Observable<any> {
    let requestUrl = this.getValueSetExpansionUrl(ecl, terms, offset, count);
    const headers = new HttpHeaders({
      'Accept-Language': this.getComputedLanguageContext()
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(silent ? (err) => throwError(() => err) : this.handleError<any>('expandValueSet', {}))
      );
  }

  getAlternateIdentifiers(conceptId: string, fhirBase?: string) {
    // This uses the native API
    // Use provided fhirBase or default to snowstormFhirBase
    const baseUrl = fhirBase || this.snowstormFhirBase;
    let requestUrl = baseUrl.replace('fhir', 'snowstorm/snomed-ct/browser/MAIN/LOINC/concepts/' + conceptId);
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(map(response => response.alternateIdentifiers || []), // Extract only alternateIdentifiers, default to empty array
        catchError(this.handleError<any>('getAlternateIdentifiers', [])) // Handle errors and return an empty array if needed
      );
  }

  /** Builds an inline ValueSet with the expansion's codes, in `version` (default: the site-wide edition). */
  getValueSetFromExpansion(expansion: any, version?: string): any {
    let valueset: { resourceType: string; parameter: any[] } = {
      resourceType: 'Parameters',
      parameter: []
    };

    // Initialize the ValueSet structure
    let valueSetResource = {
      resourceType: 'ValueSet',
      status: 'draft',
      experimental: true,
      compose: {
        include: [
          {
            system: 'http://snomed.info/sct',
            version: version || this.fhirUrlParam,
            concept: [] as { code: string; }[] // Explicitly define the type
          }
        ]
      }
    };

    // Add all concepts from the expansion to the concept array
    if (expansion?.contains) {
      expansion.contains.forEach((concept: any) => {
        valueSetResource.compose.include[0].concept.push({
          code: concept.code
        });
      });
    }

    // Add the ValueSet resource to the parameters
    valueset.parameter.push({
      name: 'valueSet',
      resource: valueSetResource
    });

    return valueset; // Return the valueset object
  }

  expandInlineValueSet(inlineValueSet: any): Observable<any> {
    // For inline expansion, the edition is carried in compose.include.version
    // inside the posted ValueSet payload.
    const requestUrl = `${this.snowstormFhirBase}/ValueSet/$expand`;
    const acceptLanguage = this.getComputedLanguageContext();
    const httpOptions = {
      headers: new HttpHeaders({
          'Content-Type': 'application/fhir+json', // FHIR JSON content type
          'Accept-Language': acceptLanguage,
      })
  };
    return this.http.post<any>(requestUrl, inlineValueSet, httpOptions)
      .pipe(
        catchError(this.handleError<any>('expandInlineValueSet', {}))
      );
  }

  /** True when the given FHIR base (default: current server) is served from the local machine. */
  isLocalTerminologyServer(fhirBase?: string): boolean {
    try {
      const host = new URL(fhirBase || this.snowstormFhirBase).hostname;
      return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');
    } catch {
      return false;
    }
  }

  expandInlineValueSetFromServer(fhirBase: string, inlineValueSet: any, acceptLanguage?: string): Observable<any> {
    const requestUrl = `${fhirBase || this.snowstormFhirBase}/ValueSet/$expand`;
    const resolvedLanguage = acceptLanguage || this.getComputedLanguageContext();
    const httpOptions = {
      headers: new HttpHeaders({
        'Content-Type': 'application/fhir+json',
        'Accept-Language': resolvedLanguage,
      })
    };

    return this.http.post<any>(requestUrl, inlineValueSet, httpOptions)
      .pipe(
        catchError(this.handleError<any>('expandInlineValueSetFromServer', {}))
      );
  }

  /** With `silent`, errors propagate to the caller instead of showing the global snackbar. */
  getLanguageRefsets(moduleId?: string, silent = false) {
    let requestUrl = `${this.snowstormFhirBase}/ValueSet/$expand?url=${this.fhirUrlParam}?fhir_vs=ecl/<< 900000000000506000`;
    if (moduleId) {
      requestUrl += ` {{ C moduleId = ${moduleId} }}`;
    }
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(silent ? (err) => throwError(() => err) : this.handleError<any>('getLanguageRefsets', {}))
      );
  }

  expandValueSetUsingCache(ecl: string, terms: string, offset?: number, count?: number): Observable<any> {
      const requestUrl = this.getValueSetExpansionUrl(ecl, terms, offset, count); 
      const cachedResponse = this.expandValuesetCache.get(requestUrl);

      if (cachedResponse && (Date.now() - cachedResponse.timestamp) < this.CACHE_DURATION) {
        // Move accessed item to end (LRU behavior)
        this.expandValuesetCache.delete(requestUrl);
        this.expandValuesetCache.set(requestUrl, cachedResponse);
        this.saveCache(); // Save changes
        return of(cachedResponse.data);
      }
      const headers = new HttpHeaders({
        'Accept-Language': this.getComputedLanguageContext()
      });
      return this.http.get<any>(requestUrl, { headers }).pipe(
        tap((response: any) => {
          this.manageCacheLimit();
          this.expandValuesetCache.set(requestUrl, { timestamp: Date.now(), data: response });
          this.saveCache(); // Persist cache to localStorage
        }),
        catchError(this.handleError<any>('expandValueSet', {}))
      );
    }
  
    private manageCacheLimit(): void {
      if (this.expandValuesetCache.size >= this.CACHE_LIMIT) {
        // Remove the oldest entry
        const oldestKey = this.expandValuesetCache.keys().next().value;
        if (oldestKey) this.expandValuesetCache.delete(oldestKey);
      }
    }
  
    private saveCache(): void {
      try {
        const cacheArray = Array.from(this.expandValuesetCache.entries());
        localStorage.setItem(this.CACHE_KEY, JSON.stringify(cacheArray));
      } catch (error) {
        // Cache save failed - continue without caching
      }
    }
  
    private loadCache(): void {
      try {
        const cacheData = localStorage.getItem(this.CACHE_KEY);
        if (cacheData) {
          const parsedData: [string, { timestamp: number, data: any }][] = JSON.parse(cacheData);
          this.expandValuesetCache = new Map(parsedData);
        }
      } catch (error) {
        // Cache load failed - continue without cache
      }
    }

  /**
   * Translates `code` with an implicit SNOMED CT concept map (refset).
   * `version` is the edition to resolve the map in, e.g.
   * http://snomed.info/sct/32506021000036107; without it the server uses its
   * default edition, which does not hold extension refset members.
   */
  translate(conceptMapId: string, code: string, system?: string, silent = false, version?: string) {
    if (!system) system = this.defaultFhirUrlParam;
    let requestUrl = `${this.snowstormFhirBase}/ConceptMap/$translate?url=http://snomed.info/sct?fhir_cm=${conceptMapId}&code=${code}&system=${system}`;
    if (version) requestUrl += `&version=${encodeURIComponent(version)}`;
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(silent ? (err) => throwError(() => err) : this.handleError<any>('translate', {}))
      );
  }

  expandValueSetFromServer(
    fhirBase: string,
    fhirUrl: string,
    ecl: string,
    terms: string,
    offset?: number,
    count?:number,
    languageOverride?: string
  ): Observable<any> {
    return this.expandValueSetFromServerRaw(fhirBase, fhirUrl, ecl, terms, offset, count, languageOverride)
      .pipe(
        catchError(this.handleError<any>('expandValueSet', {}))
      );
  }

  /** Same as `expandValueSetFromServer`, but errors propagate (with their HTTP status). */
  expandValueSetFromServerRaw(
    fhirBase: string,
    fhirUrl: string,
    ecl: string,
    terms: string,
    offset?: number,
    count?:number,
    languageOverride?: string
  ): Observable<any> {
    if (!offset) offset = 0;
    if (!count) count = 20;
    if (!fhirBase) fhirBase = this.snowstormFhirBase;
    if (!fhirUrl) fhirUrl = this.fhirUrlParam;
    if (typeof terms != 'string') {
      terms = '';
    }
    // Calculate language context on-the-fly based on the edition being queried
    let langParam = languageOverride || this.computedLanguageContextForUri(fhirUrl);
    // For LOINC SNOMED server, use simpler language parameter (just 'en' instead of language refset)
    const isLoincSnomedServer = fhirBase.includes('loincsnomed');
    const languageParam = isLoincSnomedServer ? 'en' : langParam;
    const eclForRequest = this.stripEclTermAnnotations(ecl);
    let requestUrl = `${fhirBase}/ValueSet/$expand?url=${encodeURIComponent(fhirUrl)}?fhir_vs=ecl/${encodeURIComponent(eclForRequest)}&count=${count}&offset=${offset}&filter=${encodeURIComponent(terms)}&displayLanguage=${languageParam}`;
    const headers = new HttpHeaders({
      'Accept-Language': languageParam
    });
    return this.http.get<any>(requestUrl, { headers });
  }

  /**
   * Splits `codes` into those whose concept belongs to `moduleId` in the edition
   * `fhirUrl`, and those the server reports as unknown in that edition.
   * Codes in neither set exist in the edition but in another module (or are inactive).
   * Uses one `(a OR b ...) {{ C moduleId = X }}` expansion per chunk (see `expandCodeList`).
   */
  async findCodesInModule(
    fhirBase: string,
    fhirUrl: string,
    codes: string[],
    moduleId: string,
    chunkSize = 50
  ): Promise<{ inModule: Set<string>; missing: Set<string> }> {
    const base = (fhirBase || this.snowstormFhirBase).replace(/\/$/, '');
    const { contains, missing } = await this.expandCodeList(codes, chunk => {
      const ecl = `(${chunk.join(' OR ')}) {{ C moduleId = ${moduleId} }}`;
      const requestUrl = `${base}/ValueSet/$expand?url=${encodeURIComponent(fhirUrl)}?fhir_vs=ecl/${encodeURIComponent(ecl)}&count=${chunk.length}`;
      return firstValueFrom(this.http.get<any>(requestUrl));
    }, chunkSize);
    return { inModule: new Set(contains.map(c => c.code)), missing };
  }

  /**
   * Expands `a OR b OR ...` against the selected edition and language, returning
   * the concepts it contains and the codes the server reports as unknown there.
   */
  async expandCodesInSelectedEdition(codes: string[], chunkSize = 50): Promise<{ contains: any[]; missing: Set<string> }> {
    const headers = new HttpHeaders({ 'Accept-Language': this.getComputedLanguageContext() });
    return this.expandCodeList(codes, chunk =>
      firstValueFrom(this.http.get<any>(
        this.getValueSetExpansionUrl(chunk.join(' OR '), '', 0, chunk.length + 50),
        { headers }
      )),
      chunkSize
    );
  }

  /**
   * Runs one expansion per chunk of codes, sequentially. Some servers reject
   * the whole ECL when a code does not exist on the branch; then the SCTIDs
   * named in the error are reported as missing and the chunk is retried
   * without them, and if none can be identified each code is expanded on its
   * own with a short delay between requests.
   */
  private async expandCodeList(
    codes: string[],
    request: (chunk: string[]) => Promise<any>,
    chunkSize: number
  ): Promise<{ contains: any[]; missing: Set<string> }> {
    const contains: any[] = [];
    const missing = new Set<string>();
    const unique = [...new Set(codes.filter(Boolean))];
    const collect = (res: any) => contains.push(...(res?.expansion?.contains ?? []).filter((c: any) => c?.code));

    for (let i = 0; i < unique.length; i += chunkSize) {
      if (i > 0) await this.pace();
      let pending = unique.slice(i, i + chunkSize);
      while (pending.length) {
        try {
          collect(await request(pending));
          break;
        } catch (err: any) {
          // Only an ECL rejection points at specific codes; outages and throttling must surface
          if (!this.isEclRejection(err)) throw err;
          const reported = this.extractUnknownCodesFromError(err, pending);
          if (reported.length) {
            // Snowstorm names one unknown code per error, so retries can chain
            reported.forEach(c => missing.add(c));
            pending = pending.filter(c => !reported.includes(c));
            await this.pace();
            continue;
          }
          for (const code of pending) {
            await this.pace();
            try {
              collect(await request([code]));
            } catch (codeErr: any) {
              if (!this.isEclRejection(codeErr)) throw codeErr;
              missing.add(code);
            }
          }
          break;
        }
      }
    }
    return { contains, missing };
  }

  /** Pause used by `pace()` for the current terminology server. */
  get requestPacingMs(): number {
    const base = this.snowstormFhirBase || '';
    return TerminologyService.STRICT_SERVERS.some(host => base.includes(host))
      ? TerminologyService.STRICT_SERVER_PACING_MS
      : TerminologyService.REQUEST_PACING_MS;
  }

  /** Waits before the next request of a sequential flow (see `requestPacingMs`). */
  pace(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, this.requestPacingMs));
  }

  /**
   * True when the server is limiting or blocking us: 403/429, or status 0, which is
   * how a browser reports a WAF block whose response lacks CORS headers. Flows
   * must stop sending requests and must not cache anything derived from it.
   */
  isThrottlingError(err: any): boolean {
    return err?.status === 403 || err?.status === 429 || err?.status === 0;
  }

  private isEclRejection(err: any): boolean {
    return err?.status === 400 || err?.status === 422;
  }

  /**
   * Codes from `candidates` that an error response reports as unknown.
   * Prefers explicit "Unknown SNOMED Concept Id: X" messages (Snowstorm); otherwise
   * falls back to any candidate the error mentions, unless it mentions all of
   * them, which usually means the ECL was just echoed back.
   */
  private extractUnknownCodesFromError(err: any, candidates: string[]): string[] {
    const body = err?.error;
    const text = [
      typeof body === 'string' ? body : JSON.stringify(body ?? ''),
      err?.message ?? ''
    ].join(' ');

    const explicit = new Set<string>();
    for (const match of text.matchAll(/unknown (?:snomed )?concept ids?:?\s*([\d,\s]+)/gi)) {
      (match[1].match(/\d{6,18}/g) ?? []).forEach(code => explicit.add(code));
    }
    const explicitHits = candidates.filter(c => explicit.has(c));
    if (explicitHits.length) return explicitHits;

    const mentioned = new Set(text.match(/\d{6,18}/g) ?? []);
    const hits = candidates.filter(c => mentioned.has(c));
    return hits.length > 0 && (candidates.length === 1 || hits.length < candidates.length) ? hits : [];
  }

  /**
   * Expands a FHIR ValueSet by canonical `url=` (no ECL). Defaults to this app terminology base when omitted.
   * With `silent`, errors propagate to the caller instead of showing the global snackbar.
   */
  expandValueSetByUrl(valuesetUrl: string, fhirBase?: string, filter?: string, offset?: number, count?: number, silent = false): Observable<any> {
    if (!offset) offset = 0;
    if (!count) count = 1000;
    if (!fhirBase) fhirBase = this.snowstormFhirBase || 'https://tx.fhir.org/r4';
    if (!filter) filter = '';

    const base = fhirBase.replace(/\/$/, '');
    let requestUrl = `${base}/ValueSet/$expand?url=${encodeURIComponent(valuesetUrl)}&count=${count}&offset=${offset}`;
    if (filter) {
      requestUrl += `&filter=${encodeURIComponent(filter)}`;
    }

    const lang = this.getComputedLanguageContext();
    const headers = new HttpHeaders({
      Accept: 'application/fhir+json',
      'Accept-Language': lang,
    });

    return this.http.get<any>(requestUrl, { headers }).pipe(
      catchError(silent ? (err) => throwError(() => err) : this.handleError<any>('expandValueSetByUrl', {}))
    );
  }

  /**
   * Expands answer options for a sandbox binding (ECL-backed or canonical ValueSet URL).
   * With `silent`, errors propagate to the caller instead of showing the global snackbar.
   */
  expandBindingAnswerValueSet(
    binding: { ecl?: string; valueSetUrl?: string },
    filter: string,
    offset?: number,
    count?: number,
    terminologyServer?: string,
    editionUri?: string,
    useExpansionCache?: boolean,
    silent = false
  ): Observable<any> {
    if (!offset) offset = 0;
    if (!count) count = 20;
    const vsUrl = binding?.valueSetUrl?.trim();
    if (vsUrl) {
      const fhirBase = (terminologyServer || this.snowstormFhirBase || '').replace(/\/$/, '');
      if (!fhirBase) {
        return of({});
      }
      return this.expandValueSetByUrl(vsUrl, fhirBase, filter, offset, count, silent);
    }
    const ecl = binding?.ecl ?? '';
    if (!ecl) {
      return of({});
    }
    const terms = typeof filter === 'string' ? filter : '';
    if (terminologyServer || editionUri) {
      const args = [terminologyServer || '', editionUri || '', ecl, terms, offset, count] as const;
      return silent ? this.expandValueSetFromServerRaw(...args) : this.expandValueSetFromServer(...args);
    }
    if (useExpansionCache && !terms && offset === 0) {
      return this.expandValueSetUsingCache(ecl, terms, offset, count);
    }
    return this.expandValueSet(ecl, terms, offset, count, silent);
  }

  /**
   * Lists ValueSet resources (`url`, `title`) from a FHIR server. Session-scoped cache; one in-flight request per key.
   * @param refresh When true, drops cache and in-flight entry for this key and fetches from the server again.
   */
  fetchValueSets(fhirBase?: string, maxCount = 500, refresh = false): Observable<ValueSetSummary[]> {
    const base = (fhirBase || this.snowstormFhirBase || '').replace(/\/$/, '');
    if (!base) {
      return of([]);
    }
    const cacheKey = `${base}|${maxCount}`;
    if (refresh) {
      this.valueSetsListCache.delete(cacheKey);
      this.valueSetsListInFlight.delete(cacheKey);
    }
    if (!refresh && this.valueSetsListCache.has(cacheKey)) {
      return of(this.valueSetsListCache.get(cacheKey)!);
    }
    const existing = this.valueSetsListInFlight.get(cacheKey);
    if (existing && !refresh) {
      return existing;
    }
    const headers = new HttpHeaders({
      Accept: 'application/fhir+json',
      'Accept-Language': this.lang,
    });
    const requestUrl = `${base}/ValueSet?_count=${maxCount}&_elements=url,title,name`;
    const shared$ = this.http.get<any>(requestUrl, { headers }).pipe(
      map((bundle) => this.parseValueSetBundle(bundle)),
      tap((list) => {
        this.valueSetsListCache.set(cacheKey, list);
      }),
      catchError(() => of([])),
      finalize(() => {
        this.valueSetsListInFlight.delete(cacheKey);
      }),
      shareReplay(1)
    );
    this.valueSetsListInFlight.set(cacheKey, shared$);
    return shared$;
  }

  private parseValueSetBundle(bundle: any): ValueSetSummary[] {
    const out: ValueSetSummary[] = [];
    const seen = new Set<string>();
    for (const entry of bundle?.entry || []) {
      const r = entry?.resource;
      if (!r || r.resourceType !== 'ValueSet' || !r.url) {
        continue;
      }
      if (seen.has(r.url)) {
        continue;
      }
      seen.add(r.url);
      const title = (r.title || r.name || r.url) as string;
      out.push({ url: r.url, title });
    }
    return out;
  }

  private handleError<T>(operation = 'operation', result?: T) {
    return (error: any): Observable<T> => {
      this._snackBar.openFromComponent(SnackAlertComponent, {
        duration: 5 * 1000,
        data: error.message,
        panelClass: ['red-snackbar']
      });
      // TODO: send the error to remote logging infrastructure
      // TODO: better job of transforming error for user consumption
  
      // Let the app keep running by returning an empty result.
      return of(result as T);
    };
  }

  private conceptCache = new Map<string, any>();
  private conceptStatusCache = new Map<string, Observable<Map<string, ConceptStatus> | null>>();
  private subsumptionCache = new Map<string, boolean>();

  /**
   * Lightweight subsumption check: is `code` equal to or a descendant of
   * `parentCode`? Implemented as a constrained ECL expansion (`code AND <<
   * parent`) with count 1 — a small request the terminology server tolerates —
   * rather than expanding the parent's full descendant set. Results are cached;
   * a failed/throttled response is never cached, so it is simply retried later.
   */
  isSubsumed(parentCode: string, code: string): Observable<boolean> {
    if (!code || !parentCode) return of(false);
    if (code === parentCode) return of(true);
    const cacheKey = `${this.fhirUrlParam}:${parentCode}:${code}`;
    const cached = this.subsumptionCache.get(cacheKey);
    if (cached !== undefined) return of(cached);
    return this.expandValueSet(`${code} AND << ${parentCode}`, '', 0, 1).pipe(
      map((res: any) => {
        const expansion = res?.expansion;
        const subsumed = ((expansion?.total ?? expansion?.contains?.length ?? 0) as number) > 0;
        // Only cache when the response was well-formed (an errored/throttled call
        // returns {} with no expansion), so a transient failure is not cached.
        if (expansion) {
          this.subsumptionCache.set(cacheKey, subsumed);
        }
        return subsumed;
      })
    );
  }

  /**
   * Status and display of a list of concepts in the selected edition, resolved with a single ECL
   * expansion (`A OR B OR ...`) instead of one `$lookup` per code. Codes the server does not return
   * are reported as not active. Cached per server, edition and language; concurrent callers share one
   * request. Emits null when the server cannot answer, so callers can tell that from "not active".
   */
  getConceptStatuses(codes: string[]): Observable<Map<string, ConceptStatus> | null> {
    const unique = [...new Set(codes)].sort();
    if (!unique.length) return of(new Map<string, ConceptStatus>());
    const key = `${this.snowstormFhirBase}|${this.fhirUrlParam}|${this.getComputedLanguageContext()}|${unique.join(',')}`;
    let statuses$ = this.conceptStatusCache.get(key);
    if (!statuses$) {
      statuses$ = this.expandValueSet(unique.join(' OR '), '', 0, unique.length).pipe(
        map((res: any) => {
          const expansion = res?.expansion;
          if (!expansion) {
            this.conceptStatusCache.delete(key); // Do not keep failures: retry on the next call.
            return null;
          }
          const found = new Map<string, any>((expansion.contains ?? []).map((c: any) => [c.code, c]));
          return new Map<string, ConceptStatus>(
            unique.map((code) => [code, { active: found.has(code) && found.get(code).inactive !== true, display: found.get(code)?.display ?? null }])
          );
        }),
        shareReplay(1)
      );
      this.conceptStatusCache.set(key, statuses$);
    }
    return statuses$;
  }

  lookupConcept(conceptId: string, version?: string, silent = false) {
    if (!version) version = this.fhirUrlParam;
    const cacheKey = `${version}:${conceptId}`;
    const cachedConcept = this.conceptCache.get(cacheKey);
    if (cachedConcept) {
      return of(cachedConcept);
    }
    let requestUrl = `${this.snowstormFhirBase}/CodeSystem/$lookup?system=http://snomed.info/sct&code=${conceptId}&property=normalForm`;
    if (version != 'http://snomed.info/sct') {
      requestUrl += `&version=${version}`;
    }
    const httpOptions = {
      headers: new HttpHeaders({
        'Accept-Language': this.lang
      })
    };

    return this.http.get<any>(requestUrl, httpOptions).pipe(
      tap((concept: any) => {
        this.conceptCache.set(cacheKey, concept);
      }),
      catchError(silent ? (err) => throwError(() => err) : this.handleError<any>('lookupConcept', {}))
    );
  }
  

  getMRCMAttributes(conceptId: string) {
    // https://snowstorm.ihtsdotools.org/snowstorm/snomed-ct/mrcm/MAIN/domain-attributes?parentIds=195967001&proximalPrimitiveModeling=false&contentType=POSTCOORDINATED
    let requestUrl = `${this.snowstormFhirBase.replace('fhir','snowstorm/snomed-ct')}mrcm/MAIN/domain-attributes?parentIds=${conceptId}&proximalPrimitiveModeling=false&contentType=POSTCOORDINATED`;
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    return this.http.get<any>(requestUrl, { headers })
    .pipe(
      catchError(this.handleError<any>('getMRCMAttributes', {}))
    );
  }

  /** Snowstorm native API base derived from the configured FHIR base (`…/fhir` → `…/snowstorm/snomed-ct`). */
  getSnowstormNativeBase(): string {
    const fhirBase = (this.snowstormFhirBase || '').replace(/\/$/, '');
    if (fhirBase.endsWith('/fhir')) {
      return fhirBase.replace(/\/fhir$/, '/snowstorm/snomed-ct');
    }
    return `${fhirBase}/snowstorm/snomed-ct`;
  }

  private nativeCodeSystemsCache = new Map<string, Observable<any[]>>();

  /**
   * Snowstorm branch that holds the active edition (`fhirUrlParam`): the code system
   * matched by module, plus the version branch when the URI pins a version, or the
   * latest released version otherwise. Falls back to `MAIN` when it cannot be resolved.
   */
  getActiveSnowstormBranch(): Observable<string> {
    const base = this.getSnowstormNativeBase();
    const match = (this.fhirUrlParam || '').match(/^http:\/\/snomed\.info\/sct(?:\/(\d+))?(?:\/version\/(\d{8}))?/);
    const moduleId = match?.[1] || '900000000000207008';
    const version = match?.[2];

    let codeSystems$ = this.nativeCodeSystemsCache.get(base);
    if (!codeSystems$) {
      codeSystems$ = this.http.get<any>(`${base}/codesystems`, { headers: new HttpHeaders({ Accept: 'application/json' }) }).pipe(
        map((res: any) => (res?.items ?? []) as any[]),
        catchError((err) => {
          this.nativeCodeSystemsCache.delete(base);
          return throwError(() => err);
        }),
        shareReplay(1)
      );
      this.nativeCodeSystemsCache.set(base, codeSystems$);
    }

    return codeSystems$.pipe(
      map((items) => {
        const codeSystem =
          items.find((cs: any) => `${cs?.uriModule || ''}`.endsWith(`/${moduleId}`)) ??
          (moduleId === '900000000000207008' ? items.find((cs: any) => cs?.branchPath === 'MAIN') : undefined);
        if (!codeSystem?.branchPath) {
          return 'MAIN';
        }
        if (version) {
          return `${codeSystem.branchPath}/${version.slice(0, 4)}-${version.slice(4, 6)}-${version.slice(6, 8)}`;
        }
        return codeSystem.latestVersion?.branchPath || codeSystem.branchPath;
      }),
      catchError(() => of('MAIN'))
    );
  }

  private domainAttributesCache = new Map<string, any[]>();
  private domainAttributesInFlight = new Map<string, Observable<any[]>>();

  /**
   * MRCM attributes allowed for the domain(s) of the given parent concepts, on the
   * active edition branch. Items keep Snowstorm's shape (`conceptId`, `fsn`, `pt`,
   * `attributeRange`). Errors propagate so callers can fall back to a free picker.
   */
  getDomainAttributes(parentIds: string[]): Observable<any[]> {
    const ids = Array.from(new Set((parentIds || []).filter((id) => /^\d+$/.test(id)))).sort();
    if (!ids.length) {
      return of([]);
    }
    const lang = this.getComputedLanguageContext();
    const cacheKey = `${this.snowstormFhirBase}|${this.fhirUrlParam}|${lang}|${ids.join(',')}`;
    const cached = this.domainAttributesCache.get(cacheKey);
    if (cached) {
      return of(cached);
    }
    const inFlight = this.domainAttributesInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const base = this.getSnowstormNativeBase();
    const headers = new HttpHeaders({ 'Accept-Language': lang });
    const request$ = this.getActiveSnowstormBranch().pipe(
      concatMap((branch) =>
        this.http.get<any>(
          `${base}/mrcm/${encodeURIComponent(branch)}/domain-attributes` +
          `?proximalPrimitiveModeling=false&parentIds=${ids.map(encodeURIComponent).join(',')}`,
          { headers }
        )
      ),
      map((res: any) => (res?.items ?? []) as any[]),
      tap((items) => this.domainAttributesCache.set(cacheKey, items)),
      finalize(() => this.domainAttributesInFlight.delete(cacheKey)),
      shareReplay(1)
    );
    this.domainAttributesInFlight.set(cacheKey, request$);
    return request$;
  }

  private attributeValuesCache = new Map<string, { code: string; display: string }[]>();
  private attributeValuesInFlight = new Map<string, Observable<{ code: string; display: string }[]>>();

  /**
   * Values of `attributeId` on concept `conceptId` (ECL dot notation, `concept.attribute`).
   * Cached per edition and language; a failed request returns [] and is not cached.
   */
  getAttributeValues(conceptId: string, attributeId: string): Observable<{ code: string; display: string }[]> {
    if (!conceptId || !attributeId) {
      return of([]);
    }
    const cacheKey = `${this.fhirUrlParam}|${this.getComputedLanguageContext()}|${conceptId}|${attributeId}`;
    const cached = this.attributeValuesCache.get(cacheKey);
    if (cached) {
      return of(cached);
    }
    const inFlight = this.attributeValuesInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }
    const request$ = this.expandValueSet(`(${conceptId}).${attributeId}`, '', 0, 20).pipe(
      map((res: any) => {
        const contains = (res?.expansion?.contains ?? []) as any[];
        const values = contains.map((c) => ({ code: `${c.code}`, display: c.display }));
        if (res?.expansion) {
          this.attributeValuesCache.set(cacheKey, values);
        }
        return values;
      }),
      finalize(() => this.attributeValuesInFlight.delete(cacheKey)),
      shareReplay(1)
    );
    this.attributeValuesInFlight.set(cacheKey, request$);
    return request$;
  }

  private lateralizableCache = new Map<string, boolean>();
  private lateralizableInFlight = new Map<string, Observable<boolean>>();

  /**
   * Whether a body structure is a member of the Lateralizable body structure reference set
   * (723264001), i.e. it accepts a laterality qualifier. Membership-only check (count 1),
   * cached per edition; a failed request returns false and is not cached.
   */
  isLateralizableBodyStructure(conceptId: string): Observable<boolean> {
    if (!conceptId) {
      return of(false);
    }
    const cacheKey = `${this.fhirUrlParam}|${conceptId}`;
    const cached = this.lateralizableCache.get(cacheKey);
    if (cached !== undefined) {
      return of(cached);
    }
    const inFlight = this.lateralizableInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }
    const request$ = this.expandValueSet(
      `${conceptId} AND ^ 723264001 |Lateralizable body structure reference set|`, '', 0, 1
    ).pipe(
      map((res: any) => {
        const expansion = res?.expansion;
        const lateralizable = ((expansion?.total ?? expansion?.contains?.length ?? 0) as number) > 0;
        if (expansion) {
          this.lateralizableCache.set(cacheKey, lateralizable);
        }
        return lateralizable;
      }),
      finalize(() => this.lateralizableInFlight.delete(cacheKey)),
      shareReplay(1)
    );
    this.lateralizableInFlight.set(cacheKey, request$);
    return request$;
  }

  addPostcoordinatedExpression(expression: string) {
    let requestUrl = `${this.snowstormFhirBase}/CodeSystem/sct_11000003104_EXP`;
    const httpOptions = {
      headers: new HttpHeaders({
        'Content-Type':  'application/fhir+json',
        'Accept-Language': this.lang
      })
    };
    return this.http.patch<any>(requestUrl, {resourceType: "CodeSystem", concept: [ { code: expression} ] }, httpOptions)
    .pipe(
      catchError(this.handleError<any>('addPostcoordinatedExpression', {}))
    );
  }

  runEclLegacy(ecl: string, silent = false, fhirBase?: string) {
    // https://browser.ihtsdotools.org/snowstorm/snomed-ct/MAIN/SNOMEDCT-ES/2022-10-31/concepts?offset=0&limit=100&termActive=true&ecl=^[*]%20447562003%20|ICD-10%20complex%20map%20reference%20set|%20{{%20M%20referencedComponentId%20=%20%22195967001%22%20}}
    const snowstormBase = (fhirBase || this.snowstormFhirBase).replace('/fhir', '/snowstorm/snomed-ct');
    let requestUrl = `${snowstormBase}/MAIN/concepts?offset=0&limit=100&termActive=true&ecl=${encodeURIComponent(ecl)}`
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    const request = this.http.get<any>(requestUrl, { headers });
    // When silent, let errors propagate so the caller can handle them without a snackbar.
    return silent ? request : request.pipe(catchError(this.handleError<any>('expandValueSet', {})));
  }

  getIcd10MapTargets(code: string, silent = false, fhirBase?: string) {
    let requestUrl = `${fhirBase || this.snowstormFhirBase}/ConceptMap/$translate?code=${code}&system=http://snomed.info/sct&targetSystem=http://hl7.org/fhir/sid/icd-10`
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    const request = this.http.get<any>(requestUrl, { headers });
    // When silent, let errors propagate so the caller can handle them without a snackbar.
    return silent ? request : request.pipe(catchError(this.handleError<any>('translate', {})));
  }

  getSimpleMapTargets(code: string, targetSystem: string, fhirBase?: string) {
    let requestUrl = `${fhirBase || this.snowstormFhirBase}/ConceptMap/$translate?code=${code}&system=http://snomed.info/sct&targetsystem=${targetSystem}`;
    const headers = new HttpHeaders({ 'Accept-Language': this.lang });
    // Let errors propagate so SimpleMapComponent shows "No suitable map found"
    // instead of a global error snackbar (e.g. servers without ICD-O support).
    return this.http.get<any>(requestUrl, { headers });
  }

  private mapServer$?: Observable<string>;
  private failedMapServers = new Set<string>();

  /** Marks the current map server as failing so the next resolution skips it. */
  reportMapServerFailure(base: string) {
    this.failedMapServers.add(base);
    this.mapServer$ = undefined;
  }

  /**
   * Picks the first server (in the given order) whose FHIR ConceptMap/$translate to ICD-10
   * answers with at least one match for a known concept. The result is cached for the
   * lifetime of the app; when no candidate answers, falls back to the globally selected
   * server. Probes run one at a time to respect terminology server rate limits.
   */
  resolveMapServer(candidates: string[]): Observable<string> {
    if (this.mapServer$) return this.mapServer$;
    let usable = candidates.filter((c) => !this.failedMapServers.has(c));
    if (usable.length === 0) {
      this.failedMapServers.clear();
      usable = candidates;
    }
    const probeCode = '195967001'; // Asthma, mapped in every edition that ships an ICD-10 map
    const probe = (index: number): Observable<string> => {
      if (index >= usable.length) return of(this.snowstormFhirBase);
      const base = usable[index];
      return this.getIcd10MapTargets(probeCode, true, base).pipe(
        timeout(5000),
        map((response) =>
          !!response?.parameter?.some(
            (p: any) =>
              p.name === 'match' &&
              p.part?.some((part: any) => part.name === 'concept' && part.valueCoding?.system === 'http://hl7.org/fhir/sid/icd-10'),
          ),
        ),
        catchError(() => of(false)),
        concatMap((works) => (works ? of(base) : probe(index + 1))),
      );
    };
    this.mapServer$ = probe(0).pipe(shareReplay(1));
    return this.mapServer$;
  }

  getMedraMapTargets(code: string) {
    // Use native Snowstorm API for MedDRA mappings from SNOMED CT derivatives
    // Reference set 816210007 contains MedDRA mappings
    const baseUrl = 'https://browser.ihtsdotools.org/snowstorm/snomed-ct/MAIN/SNOMEDCT-DERIVATIVES/2025-01-01/members';
    let requestUrl = `${baseUrl}?referencedComponentId=${code}&referenceSet=816210007&active=true&limit=100`;
    
    const headers = new HttpHeaders({
      'Accept': 'application/json'
    });
    
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        map(response => this.transformMedraResponse(response)),
        catchError(this.handleError<any>('medra-mappings', { items: [] }))
      );
  }

  private transformMedraResponse(response: any): any {
    // Transform Snowstorm API response to match expected format
    
    if (!response || !response.items || !Array.isArray(response.items)) {
      return { parameter: [] };
    }

    const parameters = response.items
      .filter((item: any) => {
        const hasMapping = item.additionalFields?.mapTarget;
        return hasMapping;
      })
      .map((item: any) => {
        const transformed = {
          name: 'concept',
          valueCoding: {
            code: item.additionalFields.mapTarget,
            display: item.referencedComponent?.pt?.term || item.referencedComponent?.fsn?.term || 'Unknown MedDRA term',
            system: 'http://www.meddra.org'
          }
        };
        return transformed;
      });

    return { parameter: parameters };
  }

  lookupOtherCodeSystems(system: string, code: string) {
    // {{url}}/CodeSystem/$lookup?system=http://hl7.org/fhir/sid/icd-10&code=A01.0
    let requestUrl = `${this.snowstormFhirBase}/CodeSystem/$lookup?system=${system}&code=${code}`
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(this.handleError<any>('lookup', {}))
      );
  }

  lookupConceptFromServer(fhirBase: string, system: string, code: string, version?: string, properties?: string[]): Observable<any> {
    if (!fhirBase) fhirBase = this.snowstormFhirBase;
    if (!system) system = 'http://snomed.info/sct';
    
    let requestUrl = `${fhirBase}/CodeSystem/$lookup?system=${encodeURIComponent(system)}&code=${encodeURIComponent(code)}`;
    
    if (version && version !== 'http://snomed.info/sct') {
      requestUrl += `&version=${encodeURIComponent(version)}`;
    }
    
    // For SNOMED CT, always add normalForm property
    if (system === 'http://snomed.info/sct') {
      requestUrl += `&property=normalForm`;
    }
    
    // Add additional properties if specified
    if (properties && properties.length > 0) {
      properties.forEach(property => {
        requestUrl += `&property=${encodeURIComponent(property)}`;
      });
    }
    
    // For LOINC SNOMED server, use simpler language parameter (just 'en' instead of language refset)
    const isLoincSnomedServer = fhirBase.includes('loincsnomed');
    const languageParam = isLoincSnomedServer ? 'en' : this.getComputedLanguageContext();
    
    const headers = new HttpHeaders({
      'Accept-Language': languageParam,
      'Accept': 'application/fhir+json'
    });
    
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(this.handleError<any>('lookupConceptFromServer', {}))
      );
  }

  validateCode(code: string, display?: string, version?: string, fhirBase?: string): Observable<ValidateCodeResult> {
    if (!fhirBase) fhirBase = this.snowstormFhirBase;
    if (!version) version = this.fhirUrlParam;

    const parameter: Array<{ name: string; valueUri?: string; valueString?: string; valueCode?: string }> = [
      { name: 'url', valueUri: 'http://snomed.info/sct' },
      { name: 'version', valueString: version },
      { name: 'code', valueCode: code },
    ];

    const trimmedDisplay = display?.trim();
    if (trimmedDisplay) {
      parameter.push({ name: 'display', valueString: trimmedDisplay });
    }

    const body = {
      resourceType: 'Parameters',
      parameter,
    };

    const requestUrl = `${fhirBase}/CodeSystem/$validate-code`;
    const httpOptions = {
      headers: new HttpHeaders({
        'Content-Type': 'application/fhir+json',
        'Accept': 'application/fhir+json',
        'Accept-Language': this.getComputedLanguageContext(),
      }),
    };

    return this.http.post<any>(requestUrl, body, httpOptions).pipe(
      map((response) => this.parseValidateCodeResponse(response)),
      catchError((error) => of({
        result: false,
        message: error?.error?.issue?.[0]?.details?.text || error?.message || 'Validation request failed',
        requestError: true,
      }))
    );
  }

  private parseValidateCodeResponse(response: any): ValidateCodeResult {
    const params = response?.parameter ?? [];
    const getParam = (name: string) => params.find((param: any) => param.name === name);

    const resultParam = getParam('result');
    const messageParam = getParam('message');
    const displayParam = getParam('display');
    const inactiveParam = getParam('inactive');

    return {
      result: resultParam?.valueBoolean === true,
      inactive: inactiveParam ? inactiveParam.valueBoolean === true : undefined,
      message: messageParam?.valueString,
      display: displayParam?.valueString,
    };
  }

  translateInactiveSnomedReplacements(code: string, fhirBase?: string): Observable<SnomedReplacementConcept[]> {
    if (!fhirBase) fhirBase = this.snowstormFhirBase;

    const requestUrl = `${fhirBase}/ConceptMap/$translate?code=${encodeURIComponent(code)}&system=http://snomed.info/sct&targetsystem=http://snomed.info/sct`;
    const headers = new HttpHeaders({
      'Accept': 'application/fhir+json',
      'Accept-Language': this.getComputedLanguageContext(),
    });

    return this.http.get<any>(requestUrl, { headers }).pipe(
      map((response) => this.parseInactiveReplacementTranslateResponse(response)),
      catchError(() => of([]))
    );
  }

  private parseInactiveReplacementTranslateResponse(response: any): SnomedReplacementConcept[] {
    const params: any[] = response?.parameter ?? [];
    const resultParam = params.find((param) => param.name === 'result');
    if (resultParam?.valueBoolean !== true) {
      return [];
    }

    const seenCodes = new Set<string>();
    const replacements: SnomedReplacementConcept[] = [];

    for (const param of params) {
      if (param.name !== 'match') {
        continue;
      }

      const conceptPart = (param.part ?? []).find((part: any) => part.name === 'concept');
      const coding = conceptPart?.valueCoding;
      const replacementCode = coding?.code;
      if (!replacementCode || seenCodes.has(replacementCode)) {
        continue;
      }

      seenCodes.add(replacementCode);
      replacements.push({
        code: replacementCode,
        display: coding?.display ?? '',
      });
    }

    return replacements;
  }

  getNormalForm(concept: any): string {
    if (!concept?.parameter) return '';
    for (const param of concept.parameter) {
      if (param.name !== 'property' || !param.part) continue;
      // The property code arrives as valueString (Snowstorm) or valueCode (Ontoserver).
      const isNormalForm = param.part.some((p: any) =>
        p.name === 'code' && (p.valueString === 'normalForm' || p.valueCode === 'normalForm'));
      if (!isNormalForm) continue;
      // The value sub-part is named 'value' (FHIR-standard, e.g. Ontoserver) or
      // 'valueString' (Snowstorm); read whichever string value is present.
      for (const p of param.part) {
        if (p.name === 'value' || p.name === 'valueString') {
          if (typeof p.valueString === 'string') return p.valueString;
          if (typeof p.valueCode === 'string') return p.valueCode;
        }
      }
    }
    return '';
  }

  parseNormmalForm(input: string): NormalForm {
    const groups: Relationship[][] = [];
    if (!input) return { groups };

    // Strip a leading definition operator (=== , << , < , etc.), which servers
    // such as Ontoserver emit but Snowstorm does not.
    let expr = input.trim().replace(/^(===|==|<<<|<<|<|>>>|>>|>)\s*/, '');

    // Everything after the top-level ':' is the focus concept's refinement.
    const colonIdx = this.indexOfTopLevel(expr, ':');
    if (colonIdx === -1) return { groups };
    const refinement = expr.slice(colonIdx + 1).trim();

    for (const block of this.extractAttributeGroups(refinement)) {
      const group: Relationship[] = [];
      for (const attr of this.splitTopLevel(block, ',')) {
        const rel = this.parseAttribute(attr);
        if (rel) group.push(rel);
      }
      if (group.length) groups.push(group);
    }

    return { groups };
  }

  /**
   * Split a refinement into attribute-group blocks: each top-level `{ ... }`
   * plus any ungrouped attributes (treated as a single group). Brace matching is
   * depth- and pipe-aware so nested compound values do not confuse it.
   */
  private extractAttributeGroups(refinement: string): string[] {
    const groups: string[] = [];
    let ungrouped = '';
    let inPipe = false;
    let i = 0;
    while (i < refinement.length) {
      const ch = refinement[i];
      if (ch === '|') { inPipe = !inPipe; ungrouped += ch; i++; continue; }
      if (!inPipe && ch === '{') {
        let depth = 0, j = i, pipe = false;
        for (; j < refinement.length; j++) {
          const c = refinement[j];
          if (c === '|') { pipe = !pipe; continue; }
          if (pipe) continue;
          if (c === '{') depth++;
          else if (c === '}') { depth--; if (depth === 0) break; }
        }
        groups.push(refinement.slice(i + 1, j));
        i = j + 1;
      } else {
        ungrouped += ch;
        i++;
      }
    }
    if (ungrouped.replace(/[,\s]/g, '')) groups.unshift(ungrouped);
    return groups;
  }

  /** Parse a single `type|term| = value` attribute into a Relationship. */
  private parseAttribute(attr: string): Relationship | null {
    const eqIdx = this.indexOfTopLevel(attr, '=');
    if (eqIdx === -1) return null;
    const type = this.parseConceptReference(attr.slice(0, eqIdx));
    if (!type) return null;
    let valuePart = attr.slice(eqIdx + 1).trim();
    // A compound value (e.g. an expanded definition in long normal form) — take
    // its focus concept as the target.
    if (valuePart.startsWith('(')) {
      valuePart = this.focusConceptOfCompound(valuePart);
    }
    const target = this.parseConceptReference(valuePart);
    if (!target) return null;
    return {
      type: { code: type.code, display: type.display.replace(/\(.*\)/, '').trim() },
      target: { code: target.code, display: target.display },
    };
  }

  /** Extract the first `code|term|` reference from a string. */
  private parseConceptReference(s: string): { code: string; display: string } | null {
    const withTerm = s.trim().match(/^(\d+)\s*\|([^|]*)\|/);
    if (withTerm) return { code: withTerm[1], display: withTerm[2].trim() };
    const codeOnly = s.trim().match(/^(\d+)/);
    return codeOnly ? { code: codeOnly[1], display: '' } : null;
  }

  /** Given a compound expression `(A|..| + B|..| : { ... })`, return its first focus concept. */
  private focusConceptOfCompound(s: string): string {
    const inner = s.trim().replace(/^\(/, '');
    let depth = 0, inPipe = false, out = '';
    for (const ch of inner) {
      if (ch === '|') { inPipe = !inPipe; out += ch; continue; }
      if (!inPipe) {
        if (ch === '(' || ch === '{') depth++;
        else if (ch === ')' || ch === '}') { if (depth === 0) break; depth--; }
        else if ((ch === '+' || ch === ':') && depth === 0) break;
      }
      out += ch;
    }
    return out.trim();
  }

  /** Index of the first `target` char at brace/paren depth 0 and outside a `|term|`. */
  private indexOfTopLevel(s: string, target: string): number {
    let depth = 0, inPipe = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '|') { inPipe = !inPipe; continue; }
      if (inPipe) continue;
      if (c === '(' || c === '{') depth++;
      else if (c === ')' || c === '}') depth--;
      else if (c === target && depth === 0) return i;
    }
    return -1;
  }

  /** Split `s` on `sep` at brace/paren depth 0 and outside a `|term|`. */
  private splitTopLevel(s: string, sep: string): string[] {
    const parts: string[] = [];
    let depth = 0, inPipe = false, cur = '';
    for (const ch of s) {
      if (ch === '|') { inPipe = !inPipe; cur += ch; continue; }
      if (!inPipe) {
        if (ch === '(' || ch === '{') depth++;
        else if (ch === ')' || ch === '}') depth--;
        else if (ch === sep && depth === 0) { parts.push(cur); cur = ''; continue; }
      }
      cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    return parts;
  }

  getMemberships(conceptId: string) {
    // https://browser.ihtsdotools.org/snowstorm/snomed-ct/MAIN/SNOMEDCT-DERIVATIVES/2024-07-01/members?referencedComponentId=195967001&active=true
    let requestUrl = `https://browser.ihtsdotools.org/snowstorm/snomed-ct/MAIN/SNOMEDCT-DERIVATIVES/2025-01-01/members?referencedComponentId=${conceptId}&active=true`;
    const headers = new HttpHeaders({
      'Accept-Language': this.lang
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(this.handleError<any>('getMemberships', {}))
      );
    }

  getNativeCodeSystems() {
    // Use the configured FHIR server URL and replace /fhir with /snowstorm/snomed-ct
    const snowstormBase = this.snowstormFhirBase.replace('/fhir', '/snowstorm/snomed-ct');
    let requestUrl = `${snowstormBase}/codesystems`;
    const headers = new HttpHeaders({
      'Accept': 'application/json',
      'Accept-Language': this.lang
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(this.handleError<any>('getNativeCodeSystems', {}))
      );
  }

  getFhirCodeSystems() {
    // Use the configured FHIR server URL to get CodeSystems
    let requestUrl = `${this.snowstormFhirBase}/CodeSystem`;
    const headers = new HttpHeaders({
      'Accept': 'application/fhir+json',
      'Accept-Language': this.lang
    });
    return this.http.get<any>(requestUrl, { headers })
      .pipe(
        catchError(this.handleError<any>('getFhirCodeSystems', {}))
      );
  }

  /**
   * Creates a FHIR ValueSet Parameters resource from a list of codes
   * @param codes Array of objects containing code and optional display
   * @param system Optional coding system (defaults to SNOMED CT)
   * @returns FHIR Parameters resource containing a ValueSet
   */
  getValueSetFromCodes(codes: CodeDisplay[], system: string = 'http://snomed.info/sct'): any {
    let valueset: { resourceType: string; parameter: any[] } = {
      resourceType: 'Parameters',
      parameter: []
    };

    // Filter out invalid codes
    const validCodes = codes.filter(code => 
      code.code && 
      code.code !== 'undefined' && 
      code.code !== 'null' && 
      code.code !== '' &&
      (!code.display || (
        code.display !== 'undefined' && 
        code.display !== 'null' && 
        code.display !== ''
      ))
    );

    // Initialize the ValueSet structure
    let valueSetResource = {
      resourceType: 'ValueSet',
      status: 'draft',
      experimental: true,
      compose: {
        include: [
          {
            system: system,
            version: this.fhirUrlParam,
            concept: validCodes.map(code => ({
              code: code.code,
              ...(code.display && { display: code.display })
            }))
          }
        ]
      }
    };

    // Add the ValueSet resource to the parameters
    valueset.parameter.push({
      name: 'valueSet',
      resource: valueSetResource
    });

    return valueset;
  }

  postValueSetToFhirServer(valueSet: any, fhirServerUrl: string): Observable<any> {
    const headers = new HttpHeaders({
      'Content-Type': 'application/fhir+json',
      'Accept': 'application/fhir+json'
    });

    // Ensure the URL ends with /ValueSet
    const url = fhirServerUrl.endsWith('/ValueSet') ? 
      fhirServerUrl : 
      `${fhirServerUrl}${fhirServerUrl.endsWith('/') ? '' : '/'}ValueSet`;

    return this.http.post<any>(url, valueSet, { headers }).pipe(
      catchError(this.handleError<any>('postValueSetToFhirServer', {}))
    );
  }

  setEditionsDetails(editionsDetails: any[]) {
    this.editionsDetails$.next(editionsDetails);
  }

  setLanguages(languages: string[]) {
    this.languages$.next(languages);
  }

  setFilteredLanguageMetadata(metadata: any) {
    this.filteredLanguageMetadata$.next(metadata);
    this.contexts$.next(metadata?.contexts || []);
  }

  /**
   * Extract the base edition URI from a fhirUrl (removing /version/YYYYMMDD)
   * e.g. "http://snomed.info/sct/11000221109/version/20251120" -> "http://snomed.info/sct/11000221109"
   */
  private extractEditionUri(fhirUrl: string): string {
    if (!fhirUrl || typeof fhirUrl !== 'string') return '';
    if (fhirUrl.includes('/version/')) {
      const parts = fhirUrl.split('/version/');
      return parts[0];
    }
    return fhirUrl;
  }

  /**
   * Compute the appropriate language context for a specific edition URI.
   * Returns the first available languageDialects from the edition's contexts,
   * or falls back to the global computed language context if not found.
   * Always prepends "en," to ensure English fallback.
   */
  computedLanguageContextForUri(fhirUrl: string): string {
    const editionUri = this.extractEditionUri(fhirUrl);
    let langContext: string;
    if (!editionUri || !this.languageMetadata?.editions?.length) {
      langContext = this.getComputedLanguageContext();
    } else {
      const edition = this.languageMetadata.editions.find(
        (e: any) => e.moduleUri === editionUri
      );
      if (edition?.contexts?.length > 0) {
        langContext = edition.contexts[0].languageDialects || this.getComputedLanguageContext();
      } else {
        langContext = this.getComputedLanguageContext();
      }
    }
    // Prepend "en," if not already starting with "en"
    if (!langContext.startsWith('en')) {
      return 'en,' + langContext;
    }
    return langContext;
  }

  getContextsForEdition(fhirUrl: string): any[] {
    const editionUri = this.extractEditionUri(fhirUrl);
    const edition = this.languageMetadata?.editions?.find(
      (e: any) => e.moduleUri === editionUri
    );

    const contexts = Array.isArray(edition?.contexts) ? [...edition.contexts] : [];
    const hasUsEnglish = contexts.some((context: any) => context?.languageDialects === 'en-X-900000000000509007');
    if (!hasUsEnglish) {
      contexts.push({ name: 'US English', languageDialects: 'en-X-900000000000509007' });
    }

    return contexts;
  }

  /**
   * Get all ancestors of a SNOMED CT concept using ECL
   * @param conceptId The SNOMED CT concept ID
   * @returns Observable with ancestors expansion
   */
  getAncestors(conceptId: string): Observable<any> {
    const ecl = `> ${conceptId}`;  // ECL to get all ancestors
    return this.expandValueSet(ecl, '', 0, 1000);
  }
}

import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable, map, shareReplay } from 'rxjs';
import { OptTemplate } from './opt-model';
import { parseOpt } from './opt-parser';

export const OPT_TEMPLATES_PATH = 'assets/openehr/templates';

/** Loads and parses the operational templates shipped with the app. Each file is fetched once. */
@Injectable({ providedIn: 'root' })
export class OptTemplateService {
  private readonly cache = new Map<string, Observable<OptTemplate>>();

  constructor(private readonly http: HttpClient) {}

  /** @param file file name inside `assets/openehr/templates`, e.g. `physical-examination.opt`. */
  load(file: string): Observable<OptTemplate> {
    let template$ = this.cache.get(file);
    if (!template$) {
      // With shareReplay, a failed request is not replayed: the next subscriber retries it.
      template$ = this.http.get(`${OPT_TEMPLATES_PATH}/${encodeURIComponent(file)}`, { responseType: 'text' }).pipe(map(parseOpt), shareReplay(1));
      this.cache.set(file, template$);
    }
    return template$;
  }
}

import { Component } from '@angular/core';
import { ComponentFixture, TestBed, discardPeriodicTasks, fakeAsync, flush, tick } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import { delay } from 'rxjs/operators';

import { TerminologyService } from '../../services/terminology.service';
import { AutocompleteBindingComponent } from './autocomplete-binding.component';

const ASTHMA = { code: '195967001', display: 'Asthma' };
const EMPTY = { code: '', display: '' };

@Component({
  standalone: false,
  template: `
    @if (useForm) {
      <form (submit)="submits = submits + 1; $event.preventDefault()">
        <app-autocomplete-binding [binding]="binding" [formControl]="control" [allowWildcard]="allowWildcard"
          (selectionChange)="selections.push($event)" (cleared)="clears = clears + 1"></app-autocomplete-binding>
      </form>
    } @else {
      <app-autocomplete-binding [binding]="binding" [term]="term" [debounceMs]="debounceMs"
        [minSearchLength]="minSearchLength" [maxResults]="maxResults"
        (selectionChange)="onTermSelection($event)"></app-autocomplete-binding>
    }`
})
class HostComponent {
  useForm = true;
  binding = { ecl: '<< 404684003', title: 'Finding' };
  control = new FormControl<any>(null, Validators.required);
  allowWildcard = false;
  selections: any[] = [];
  clears = 0;
  submits = 0;
  term: any = null;
  /** How the parent turns a selection into the next [term]. */
  toTerm: (concept: any) => any = (concept) => concept;
  debounceMs = 300;
  minSearchLength = 3;
  maxResults = 50;

  onTermSelection(concept: any): void {
    this.selections.push(concept);
    this.term = this.toTerm(concept);
  }
}

describe('AutocompleteBindingComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let expand: jasmine.Spy;

  beforeEach(() => {
    expand = jasmine.createSpy('expandBindingAnswerValueSet')
      .and.callFake(() => of({ expansion: { contains: [ASTHMA] } }).pipe(delay(50)));
    TestBed.configureTestingModule({
      declarations: [HostComponent, AutocompleteBindingComponent],
      imports: [
        ReactiveFormsModule, NoopAnimationsModule, MatAutocompleteModule, MatButtonModule, MatFormFieldModule,
        MatIconModule, MatInputModule, MatProgressSpinnerModule
      ],
      providers: [{ provide: TerminologyService, useValue: { expandBindingAnswerValueSet: expand } }]
    });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
  });

  const component = (): AutocompleteBindingComponent =>
    fixture.debugElement.query(By.directive(AutocompleteBindingComponent)).componentInstance;
  const input = (): HTMLInputElement => fixture.nativeElement.querySelector('input');
  const clearButton = (): HTMLButtonElement => fixture.nativeElement.querySelector('button');
  const errorText = (): string | undefined => fixture.nativeElement.querySelector('mat-error')?.textContent.trim();
  const options = (): HTMLElement[] => Array.from(document.querySelectorAll('mat-option'));
  const optionTexts = () => options().map((o) => o.textContent!.trim());

  function settle(ms = 0): void {
    fixture.detectChanges();
    tick(ms);
    fixture.detectChanges();
  }

  function type(text: string): void {
    input().dispatchEvent(new Event('focusin'));
    input().dispatchEvent(new Event('focus'));
    input().value = text;
    input().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function leave(): void {
    input().dispatchEvent(new Event('blur'));
    document.body.click(); // closes the panel
    settle();
  }

  function selectAsthma(): void {
    type('asth');
    settle(400);
    options()[0].click();
    settle(400);
  }

  function run(body: () => void): () => void {
    return fakeAsync(() => {
      settle(200);
      body();
      flush();
      discardPeriodicTasks();
    });
  }

  it('gives the form and the parent the selected code and display', run(() => {
    selectAsthma();

    expect(host.control.value).toEqual(ASTHMA);
    expect(host.selections).toEqual([ASTHMA]);
    expect(input().value).toBe('Asthma');
  }));

  it('does not search again after a selection', run(() => {
    selectAsthma();
    settle(1000);

    expect(expand.calls.allArgs().map((args) => args[1])).toEqual(['asth']);
    expect(options().length).toBe(0);
  }));

  it('clears the selection once when the text is edited afterwards', run(() => {
    selectAsthma();
    type('asthm');
    type('asth');
    settle(400);

    expect(host.control.value).toBeNull();
    expect(host.control.invalid).toBeTrue();
    expect(host.selections).toEqual([ASTHMA, EMPTY]);
    expect(host.clears).toBe(0);
    expect(input().value).toBe('asth');
  }));

  it('clears a value that was set by the form when its text is edited', run(() => {
    host.control.setValue(ASTHMA);
    settle();
    expect(input().value).toBe('Asthma');
    expect(expand).not.toHaveBeenCalled();

    type('Asthm');
    expect(host.control.value).toBeNull();
  }));

  it('does not flag a required field while the user is still typing', run(() => {
    selectAsthma();
    leave();
    type('asthm');
    settle();

    expect(errorText()).toBeUndefined();
  }));

  it('clears the form value with the clear button and keeps emitting an empty concept', run(() => {
    selectAsthma();
    const focus = spyOn(input(), 'focus').and.callThrough();
    clearButton().click();
    settle();

    expect(host.control.value).toBeNull();
    expect(host.selections).toEqual([ASTHMA, EMPTY]);
    expect(host.clears).toBe(1);
    expect(input().value).toBe('');
    expect(focus).toHaveBeenCalled();
    expect(host.submits).toBe(0);
  }));

  it('flags text left without a selection, and recovers after selecting', run(() => {
    type('asth');
    settle(400);
    expect(errorText()).toBeUndefined();
    leave();

    expect(errorText()).toBe('Select a concept from the list');
    expect(input().value).toBe('asth');
    expect(host.control.value).toBeNull();

    selectAsthma();
    leave();
    expect(errorText()).toBeUndefined();
  }));

  it('flags unselected text in an optional field too', run(() => {
    host.control.clearValidators();
    host.control.updateValueAndValidity();
    type('foo');
    settle(400);
    leave();

    expect(errorText()).toBe('Select a concept from the list');
  }));

  it('waits for the panel to close before flagging, so clicking an option still selects it', run(() => {
    type('asth');
    settle(400);
    input().dispatchEvent(new Event('blur'));
    settle();
    expect(errorText()).toBeUndefined();

    options()[0].click();
    settle();
    expect(errorText()).toBeUndefined();
    expect(host.control.value).toEqual(ASTHMA);
  }));

  it('accepts the wildcard only when allowed', run(() => {
    host.allowWildcard = true;
    fixture.changeDetectorRef.markForCheck();
    settle();
    type('*');
    leave();
    expect(errorText()).toBeUndefined();
    expect(host.control.value).toEqual({ code: '*', display: '*' });

    host.allowWildcard = false;
    fixture.changeDetectorRef.markForCheck();
    settle();
    type('*');
    leave();
    expect(errorText()).toBe('Select a concept from the list');
    expect(host.control.value).toBeNull();
  }));

  it('shows different messages for a server error and for no results', run(() => {
    spyOn(console, 'error');
    expand.and.returnValue(throwError(() => new Error('503')));
    type('asth');
    settle(400);
    expect(optionTexts()).toEqual(['The search failed. Please try again later.']);

    expand.and.returnValue(of({ expansion: { total: 0 } }));
    type('asthx');
    settle(400);
    expect(optionTexts()).toEqual(['No results. Try another term.']);
    expect(options()[0].getAttribute('aria-disabled')).toBe('true');
  }));

  it('drops old results and shows the spinner on the first keystroke', run(() => {
    type('asth');
    settle(400);
    expect(optionTexts()).toEqual(['Asthma']);

    type('diab');
    expect(document.querySelector('mat-option mat-spinner')?.getAttribute('aria-label')).toBe('Searching');
    expect(optionTexts()).not.toContain('Asthma');
  }));

  it('does not leave the spinner on when a keystroke is undone within the debounce', run(() => {
    type('asth');
    settle(400);
    type('asthm');
    tick(100);
    type('asth');
    settle(400);

    expect(component().searchState).toBe('idle');
    expect(optionTexts()).toEqual(['Asthma']);
  }));

  describe('with [term]', () => {
    beforeEach(() => (host.useForm = false));

    // Parents store the selection in different ways and pass it back through [term].
    const parents: Array<[string, (c: any) => any]> = [
      ['the concept object', (c) => c],
      ['null when empty', (c) => (c.code ? c : null)],
      ['the display', (c) => c.display]
    ];
    parents.forEach(([name, toTerm]) => {
      it(`keeps the typed text when the parent echoes ${name}`, run(() => {
        host.toTerm = toTerm;
        selectAsthma();
        type('diab');
        settle(400);

        expect(input().value).toBe('diab');
        expect(host.selections).toEqual([ASTHMA, EMPTY]);
      }));

      it(`leaves a selected field valid and an emptied one blank when the parent echoes ${name}`, run(() => {
        host.toTerm = toTerm;
        selectAsthma();
        leave();
        expect(errorText()).toBeUndefined();

        clearButton().click();
        settle();
        settle();
        expect(input().value).toBe('');
      }));
    });

    it('does not search for a [term] set by the parent', run(() => {
      host.toTerm = (c) => `${c.display} - SCTID: ${c.code}`;
      selectAsthma();

      expect(input().value).toBe('Asthma - SCTID: 195967001');
      expect(expand).toHaveBeenCalledTimes(1);
    }));

    it('honours the debounce, minimum length and result count inputs', run(() => {
      host.debounceMs = 100;
      host.minSearchLength = 2;
      host.maxResults = 20;
      fixture.changeDetectorRef.markForCheck();
      settle();
      type('a');
      settle(400);
      expect(expand).not.toHaveBeenCalled();

      type('as');
      tick(99);
      expect(expand).not.toHaveBeenCalled();
      tick(1);
      expect(expand.calls.mostRecent().args[3]).toBe(20);
    }));
  });
});

import { Component, ElementRef, EventEmitter, Input, OnChanges, OnInit, Output, SimpleChanges, ViewChild, forwardRef, Optional, Host, DoCheck, Injector, AfterViewInit, ChangeDetectorRef } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR, UntypedFormControl, NgControl } from '@angular/forms';
import {distinctUntilChanged, map, switchMap, tap, catchError} from 'rxjs/operators';
import {concat, Observable, of, Subject, timer} from 'rxjs';
import { ErrorStateMatcher } from '@angular/material/core';
import { TerminologyService } from '../../services/terminology.service';
import { MatFormFieldAppearance, MatFormFieldControl } from '@angular/material/form-field';

/** What the last search of the current text produced. */
type SearchState = 'idle' | 'loading' | 'empty' | 'error';

@Component({
    selector: 'app-autocomplete-binding',
    templateUrl: './autocomplete-binding.component.html',
    styleUrls: ['./autocomplete-binding.component.css'],
    providers: [
        {
            provide: NG_VALUE_ACCESSOR,
            useExisting: forwardRef(() => AutocompleteBindingComponent),
            multi: true
        },
        {
            provide: MatFormFieldControl,
            useExisting: AutocompleteBindingComponent
        }
    ],
    standalone: false
})
export class AutocompleteBindingComponent implements OnInit, OnChanges, AfterViewInit, ControlValueAccessor, DoCheck  {
  @Input() binding: any;
  @Input() term: any = "";
  @Input() readonly: boolean = false;
  @Input() terminologyServer?: string; // Optional: FHIR base URL for terminology server
  @Input() editionUri?: string; // Optional: Edition URI (e.g., 'http://snomed.info/sct/11000221109/version/20211130')
  @Input() appearance: MatFormFieldAppearance = 'fill';
  @Input() compact = false;
  @Input() allowWildcard = false;
  /** Milliseconds without typing before a search is sent. */
  @Input() debounceMs = 300;
  /** Minimum number of characters needed to search. */
  @Input() minSearchLength = 3;
  /** Maximum number of concepts requested per search. */
  @Input() maxResults = 50;
  /** Emits the selected concept, or `{ code: '', display: '' }` when the selection is cleared or its text edited. */
  @Output() selectionChange = new EventEmitter<any>();
  @Output() cleared = new EventEmitter<any>();
  @ViewChild('inputElement') inputElement!: ElementRef<HTMLInputElement>;
  
  formControl = new UntypedFormControl();
  autoFilter: Observable<any> | undefined;
  searchState: SearchState = 'idle';
  selectedConcept: any = {};

  static nextId = 0;
  stateChanges = new Subject<void>();
  focused = false;
  errorState = false;
  controlType = 'app-autocomplete-binding';
  id = `app-autocomplete-binding-${AutocompleteBindingComponent.nextId++}`;
  describedBy = '';
  /** Text typed by the user that does not correspond to a selected concept. */
  hasUnresolvedText = false;
  /** Unresolved text left behind when the user moved out of the field. */
  invalidText = false;
  /** True when the parent holds a value for the text shown, so editing it must clear that value. */
  private hasCommittedValue = false;
  /** True from the first user edit until the field is left, set or selected. Validation waits meanwhile. */
  private editing = false;
  /** User-typed terms; null cancels any pending search and empties the list. */
  private readonly searchTerms = new Subject<string | null>();
  readonly errorStateMatcher: ErrorStateMatcher = {
    isErrorState: (control, form) =>
      this.invalidText ||
      (!this.editing && !!(control?.invalid && (control.touched || form?.submitted)))
  };
  private ngControl: NgControl | null = null;
  private hasAttemptedNgControlInjection = false;

  constructor(
    private terminologyService: TerminologyService,
    private injector: Injector,
    private cdr: ChangeDetectorRef
  ) {
  }

  private onChange: (value: any) => void = () => {};

  private onTouched: () => void = () => {};

  get empty() {
    return !this.formControl.value;
  }

  setDescribedByIds(ids: string[]): void {
    this.describedBy = ids.join(' ');
  }

  onContainerClick(event: MouseEvent): void {
    // Handle the action when the container is clicked
  }
  
  writeValue(value: any): void {
    this.setProgrammatically(value);
    if (!value) {
      // Programmatic clear/reset (e.g. form.reset()): a freshly emptied field
      // should return to a pristine, untouched state so no validation error is shown.
      this.formControl.markAsPristine({ onlySelf: true });
      this.formControl.markAsUntouched({ onlySelf: true });
    }
  }

  /** Shows a value set from code. Unlike typing, this neither searches nor clears the selection. */
  private setProgrammatically(value: any): void {
    const isConcept = !!value && typeof value === 'object';
    const text = isConcept ? value.display || value.code || '' : value;
    this.formControl.setValue(text, { emitEvent: false });
    this.selectedConcept = isConcept ? value : {};
    this.hasCommittedValue = !!text;
    this.resetEditing();
  }

  private resetEditing(): void {
    this.editing = false;
    this.hasUnresolvedText = false;
    this.invalidText = false;
    this.searchTerms.next(null);
  }

  registerOnChange(fn: (value: any) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }



  ngOnInit(): void {
      // Disable form control if readonly
      if (this.readonly) {
        this.formControl.disable();
      }
      
      this.setupAutoFilter();
  }

  ngAfterViewInit(): void {
    // Only attempt to get NgControl once to avoid multiple injection attempts
    if (this.hasAttemptedNgControlInjection) {
      return;
    }
    this.hasAttemptedNgControlInjection = true;
    
    // Get NgControl after view init to avoid circular dependency
    // Use a delay to ensure FormControlName directive is initialized
    setTimeout(() => {
      try {
        // Try to get NgControl - if it causes circular dependency, the error will be caught
        const ngControl = this.injector.get(NgControl, null);
        if (ngControl && ngControl.control) {
          this.ngControl = ngControl;
          const parentControl = ngControl.control;
          
          // Sync validators from parent to internal control so Material detects errors natively
          if (parentControl.validator) {
            this.formControl.setValidators(parentControl.validator);
            this.formControl.updateValueAndValidity({ emitEvent: false });
          }
          if (parentControl.asyncValidator) {
            this.formControl.setAsyncValidators(parentControl.asyncValidator);
          }
          
          // Sync validation state when parent control status changes
          parentControl.statusChanges.subscribe(() => {
            this.syncValidationState();
          });
          
          this.updateErrorState();
        }
      } catch (e: any) {
        // If there's any error (including circular dependency), just continue without error state
        // This is safe because the component will still work, just without automatic error display
        this.ngControl = null;
      }
    }, 100);
  }

  private syncValidationState(): void {
    if (this.ngControl && this.ngControl.control) {
      const parentControl = this.ngControl.control;
      
      // Sync errors from parent to internal control so Material shows error natively
      if (parentControl.invalid && (parentControl.dirty || parentControl.touched)) {
        this.formControl.setErrors(parentControl.errors, { emitEvent: false });
        if (parentControl.touched) {
          this.formControl.markAsTouched({ onlySelf: true });
        }
        if (parentControl.dirty) {
          this.formControl.markAsDirty({ onlySelf: true });
        }
      } else if (parentControl.valid) {
        this.formControl.setErrors(null, { emitEvent: false });
      }
      
      this.updateErrorState();
    }
  }

  ngDoCheck(): void {
    // Update error state on every change detection cycle
    // Also try to get ngControl if not already set
    if (!this.ngControl && !this.hasAttemptedNgControlInjection) {
      try {
        this.ngControl = this.injector.get(NgControl, null);
        if (this.ngControl && this.ngControl.control) {
          // Sync validators when we first get the control
          const parentControl = this.ngControl.control;
          if (parentControl.validator) {
            this.formControl.setValidators(parentControl.validator);
            this.formControl.updateValueAndValidity({ emitEvent: false });
          }
        }
      } catch (e) {
        // Ignore
      }
    }
    
    // Sync validation state with parent on every check
    if (this.ngControl && this.ngControl.control) {
      this.syncValidationState();
    }
    
    // Always update error state
    const oldState = this.errorState;
    this.updateErrorState();
    if (oldState !== this.errorState) {
      this.stateChanges.next();
    }
  }

  private updateErrorState(): void {
    // Get error state from NgControl (parent FormControl)
    if (this.ngControl && this.ngControl.control) {
      const control = this.ngControl.control;
      this.errorState = !!(control.invalid && (control.dirty || control.touched));
    } else {
      this.errorState = false;
    }
  }

  get showError(): boolean {
    return this.invalidText || (this.errorState && !this.editing);
  }

  hasRequiredError(): boolean {
    return !!(this.ngControl?.control?.hasError('required'));
  }


  private setupAutoFilter(): void {
    this.searchState = 'idle';
    this.autoFilter = this.searchTerms.pipe(
      distinctUntilChanged(),
      switchMap((term) => {
        if (this.readonly || (term ?? '').trim().length < this.minSearchLength) {
          this.searchState = 'idle';
          return of([]);
        }
        this.searchState = 'loading';
        // The debounce lives inside the switchMap so old results go away on the first keystroke.
        return concat(
          of([]),
          timer(this.debounceMs).pipe(
            switchMap(() => this.getExpansionObservable(term!)),
            map(r => r?.expansion?.contains ?? []),
            tap(concepts => (this.searchState = concepts.length ? 'idle' : 'empty')),
            catchError(err => {
              console.error('Error expanding value set:', err);
              this.searchState = 'error';
              return of([]);
            })
          )
        );
      })
    );
  }

  private getExpansionObservable(term: string): Observable<any> {
    const useDefaults = !this.terminologyServer && !this.editionUri;
    return this.terminologyService.expandBindingAnswerValueSet(
      this.binding,
      term,
      0,
      this.maxResults,
      useDefaults ? undefined : this.terminologyServer || '',
      useDefaults ? undefined : this.editionUri || '',
      false,
      true // errors reach this component, which shows them in the field
    );
  }

  /** Text announced to assistive technology while the list is open. */
  get searchStatusMessage(): string {
    switch (this.searchState) {
      case 'loading': return 'Searching';
      case 'empty': return 'No results. Try another term.';
      case 'error': return 'The search failed. Please try again later.';
      default: return '';
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['readonly']) {
      if (this.readonly) {
        this.formControl.disable();
      } else {
        this.formControl.enable();
      }
    }
    if (changes['term']) {
        this.term = changes['term'].currentValue;

        // Editing a selected term emits an empty concept, and many parents feed it straight
        // back through [term]. That echo must not wipe what the user is typing.
        const isEmpty = !this.term || (typeof this.term === 'object' && !this.term.code && !this.term.display);
        if (!(isEmpty && this.hasUnresolvedText)) {
          this.setProgrammatically(this.term);
        }
    }
    // Re-setup autoFilter if terminologyServer or editionUri changes
    if (changes['terminologyServer'] || changes['editionUri']) {
      this.setupAutoFilter();
    }
  }

  onTermChange() {
    this.setProgrammatically(this.term);
  }

  optionSelected(value: any) {
    this.selectedConcept = value;
    this.hasCommittedValue = true;
    this.selectionChange.emit(value);
    this.onChange(value);
  }

  /** Runs only for text typed (or pasted) by the user, never for values set from code. */
  onUserInput(text: string): void {
    this.editing = true;
    this.invalidText = false;
    this.hasUnresolvedText = !!text.trim();
    this.searchTerms.next(text);
    if (this.hasCommittedValue) {
      // The text no longer matches the selected concept, so its code must not be kept.
      this.emitEmptySelection();
    }
  }

  clearInput() {
    this.formControl.reset();
    this.resetEditing();
    this.editing = true; // Do not flag a required field before the user leaves it.
    this.emitEmptySelection();
    this.cleared.emit(null);
    this.focus(); // The clear button is about to disappear; keep keyboard focus in the field.
  }

  private emitEmptySelection(): void {
    this.hasCommittedValue = false;
    this.selectedConcept = { code: '', display: '' };
    this.selectionChange.emit(this.selectedConcept);
    this.onChange(null); // null, so Validators.required detects the empty value
  }

  change(event: any) {
    const item = event?.option?.value;
    if (item) {
      const concept = { code: item.code, display: item.display };
      this.formControl.setValue(item.display, { emitEvent: false });
      this.resetEditing();
      this.optionSelected(concept);
      this.updateErrorState();
    }
  }

  onPanelClosed(): void {
    if (!this.focused) {
      this.flagUnresolvedText();
    }
  }

  private flagUnresolvedText(): void {
    this.editing = false;
    this.invalidText = this.hasUnresolvedText;
  }

  onBlur(panelOpen = false): void {
    this.focused = false;
    this.onTouched();

    const rawValue = (this.formControl.value ?? '').toString().trim();
    if (this.allowWildcard && rawValue === '*') {
      this.resetEditing();
      this.optionSelected({ code: '*', display: '*' });
    }
    // Clicking an option blurs the input first; with the panel open, wait until it closes.
    if (!panelOpen) {
      this.flagUnresolvedText();
    }
    
    // Sync validation state with parent control when blurring
    if (this.ngControl && this.ngControl.control) {
      const parentControl = this.ngControl.control;
      // If parent is invalid, sync errors to internal control
      if (parentControl.invalid) {
        this.formControl.setErrors(parentControl.errors);
        this.formControl.markAsTouched();
      }
    }
    
    // Force update error state after blur
    setTimeout(() => {
      this.updateErrorState();
      this.stateChanges.next();
    }, 0);
  }

  onFocus(): void {
    this.focused = true;
    this.stateChanges.next();
  }

  focus(): void {
    if (this.inputElement?.nativeElement) {
      this.inputElement.nativeElement.focus();
    }
  }

}

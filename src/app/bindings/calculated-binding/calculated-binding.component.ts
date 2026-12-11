import { Component, Input } from '@angular/core';

/**
 * Read-only field whose value is computed from other fields (SDC calculatedExpression).
 * The bindings viewer evaluates the expression and passes the result in `value`.
 */
@Component({
  selector: 'app-calculated-binding',
  templateUrl: './calculated-binding.component.html',
  styleUrls: ['./calculated-binding.component.css'],
  standalone: false
})
export class CalculatedBindingComponent {
  @Input() binding: any;
  /** Calculated value, or null while an input is missing. */
  @Input() value: number | null = null;
  /** Message to show when the expression cannot be parsed. */
  @Input() error: string | null = null;
}

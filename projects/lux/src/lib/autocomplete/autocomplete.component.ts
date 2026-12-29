import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  forwardRef,
  inject,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  signal,
  SimpleChanges,
  ViewChild
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import {
  AbstractControl,
  ControlValueAccessor,
  FormsModule,
  NG_VALIDATORS,
  NG_VALUE_ACCESSOR,
  ValidationErrors,
  Validator
} from '@angular/forms';
import { EMPTY, Observable, of, Subject, Subscription, timer } from 'rxjs';
import {
  catchError,
  debounceTime,
  first,
  map,
  switchMap,
  takeUntil
} from 'rxjs/operators';
import {
  DataSource,
  DataSourceItem,
  DecoratedDataSource,
  DecoratedDataSourceItem
} from '../datasource';
import { hasValue, isInitialAndEmpty } from '../helperFns';

export const LOST_FOCUS_TIME_WINDOW_MS = 200; // ms
@Component({
  selector: 'lux-autocomplete',
  templateUrl: './autocomplete.component.html',
  styleUrls: ['./autocomplete.component.scss'],
  imports: [FormsModule],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      multi: true,
      useExisting: forwardRef(() => AutocompleteComponent)
    },
    {
      provide: NG_VALIDATORS,
      multi: true,
      useExisting: forwardRef(() => AutocompleteComponent)
    }
  ]
})
export class AutocompleteComponent
  implements
    ControlValueAccessor,
    Validator,
    OnChanges,
    OnInit,
    AfterViewInit,
    OnDestroy
{
  private cd = inject(ChangeDetectorRef);
  private document = inject(DOCUMENT);
  private appendToContainer: HTMLElement | null = null;

  static idCounter = 0;

  @ViewChild('i0', { static: true }) i0!: ElementRef;
  @ViewChild('completeDiv', { static: true }) completeDiv!: ElementRef;

  private _dataSource!: DataSource<any, string>;
  private _disabled: boolean | null = null;
  private readonly cancelCompletion = new Subject<void>();
  private labelLookup?: Subscription;
  private selectedLabel?: string;
  private searchText: string | null = null;
  private _placeholder!: string;
  private _value: any;
  private lostFocusHandled = true;
  private t0 = 0;

  // Signals, not plain fields: every one of these is written from inside an
  // async callback (RxJS subscribe, setTimeout) - a plain field mutated there
  // has no way to tell a zoneless host to repaint (no zone.js patching the
  // callback, and no markForCheck() called at the moment the value actually
  // changes). Signals notify the view directly, without either.
  showSpinner = signal(false);
  touched = false;
  completionList = signal<DecoratedDataSource>([]);
  showCompletion = signal(false);
  focusItem = signal<DataSourceItem<any, string> | null>(null);

  @Output() valueChange = new EventEmitter<any>();
  @Output() dataSourceChange = new EventEmitter<DataSource<any, string>>();

  @Input() public inputId!: string;
  @Input()
  get disabled(): boolean | null {
    return this._disabled;
  }
  set disabled(disabled: boolean | null) {
    if (this._disabled === disabled) {
      return;
    }
    this._disabled = disabled;
    if (disabled) {
      this.searchText = null;
      // Cancel user actions, but allow the current value's label to resolve.
      this.cancelCompletion.next();
      this.lostFocusHandled = true;
      this.showCompletion.set(false);
      this.focusItem.set(null);
      this.completionList.set([]);
    }
    this.cd.markForCheck();
  }
  @Input() public readonly: boolean | null = null;
  // A draft (including an empty string) takes precedence while editing.
  // Late lookups can still update the selection behind it.
  @Input()
  get label(): string {
    return (
      this.searchText ??
      this.selectedLabel ??
      (this.canAddNewValues && hasValue(this.value) ? String(this.value) : '')
    );
  }
  set label(text: string) {
    this.searchText = text;
  }
  /** If canAddNewValues, user can type items not present in the data-source. */
  @Input() canAddNewValues = false;
  /** After cleaning the selection should the completion list remain open or closed:
   *  false: (default) close on filters, to clean a filter and select all.
   *  true: keep open (when the action most likely is to pick another one).
   */
  @Input() keepOpenAfterDelete = false;
  /** Append dropdown to body or custom selector. Uses position absolute. */
  @Input() appendTo?: string;

  @Input()
  get value(): any {
    return this._value;
  }
  set value(v: any) {
    const initialAndEmpty = isInitialAndEmpty(this._value, v);
    this.searchText = null;
    if (this._value !== v) {
      this.labelLookup?.unsubscribe();
      this.selectedLabel = undefined;
    }
    this._value = v;
    this.onChange(v);
    this.completeLabel();
    if (!initialAndEmpty) {
      this.valueChange.emit(v);
    }
  }
  @Input()
  get dataSource(): DataSource<any, string> {
    return this._dataSource;
  }
  set dataSource(v: DataSource<any, string>) {
    this._dataSource = v;
    if (v && hasValue(this.value)) {
      this.completeLabel();
    }
    this.dataSourceChange.emit(v);
  }
  @Input() required = false;

  @Input()
  set placeholder(v: string) {
    this._placeholder = v;
  }
  get placeholder(): string {
    return this._placeholder ? this._placeholder : '';
  }

  @Input() resolveLabelsFunction?: (
    instance: any,
    keys: any[]
  ) => Observable<DataSource<any, string>> = undefined;
  @Input() populateFunction?: (
    instance: any,
    search: string
  ) => Observable<DataSource<any, string>> = undefined;
  @Input() instance: any;

  // ControlValueAccessor Interface
  onChange = (value: any): void => {};
  onTouched = (): void => {};

  writeValue(value: any): void {
    this.value = value;
    // `label` is not a signal, and a form write changes no input of this view.
    this.cd.markForCheck();
  }

  registerOnChange(onChange: any): void {
    this.onChange = onChange;
  }
  registerOnTouched(onTouched: any): void {
    this.onTouched = onTouched;
  }
  markAsTouched(): void {
    if (!this.touched && !this.disabled) {
      this.onTouched();
      this.touched = true;
    }
  }

  setDisabledState(disabled: boolean): void {
    this.disabled = disabled;
  }
  // End ControlValueAccessor Interface

  // Validator interface
  registerOnValidatorChange(): void {}

  validate(control: AbstractControl): ValidationErrors | null {
    const value = control.value;
    if (
      this.required &&
      (value === '' || value === null || value === undefined)
    ) {
      return { required: { value, reason: 'Required field.' } };
    }
    return null;
  }
  // End of Validator interface

  clear(): void {
    if (this.disabled) {
      return;
    }
    this.value = null;
    this.toggleCompletion(this.keepOpenAfterDelete, '');
  }

  private completeLabel(): void {
    const key = this.value;
    if (!hasValue(key)) {
      return;
    }
    if (this.dataSource) {
      const label = findLabelForId(this.dataSource, key);
      // A partial list may not contain the key. Keep its lookup in that case.
      if (label !== null) {
        this.labelLookup?.unsubscribe();
        this.selectedLabel = label;
      }
    } else if (this.instance && this.resolveLabelsFunction) {
      this.labelLookup?.unsubscribe();
      this.labelLookup = this.resolveLabelsFunction(this.instance, [key])
        .pipe(
          debounceTime(1),
          first(),
          catchError(() => EMPTY)
        )
        .subscribe((data) => {
          this.selectedLabel = findLabelForId(data, key) ?? this.selectedLabel;
          // Unlike signals, this ngModel binding needs a zoneless repaint.
          this.cd.markForCheck();
        });
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    // A host-provided label is a selection, unlike edits from [(ngModel)].
    if (changes['label']) {
      this.selectedLabel = changes['label'].currentValue;
      this.searchText = null;
    }
  }

  ngOnInit(): void {
    this.inputId = this.inputId
      ? this.inputId
      : `autocompletelist${AutocompleteComponent.idCounter++}`;
    this.completeLabel();
  }
  ngAfterViewInit(): void {
    this.setSameWidth();
    this.handleAppendTo();
  }

  ngOnDestroy(): void {
    this.cancelCompletion.next();
    this.labelLookup?.unsubscribe();
    this.removeDropdownFromContainer();
  }

  private handleAppendTo(): void {
    if (!this.appendTo) {
      return;
    }

    const container =
      this.appendTo === 'body'
        ? this.document.body
        : this.document.querySelector(this.appendTo);

    if (container) {
      this.appendToContainer = container as HTMLElement;
      this.appendToContainer.appendChild(this.completeDiv.nativeElement);
    }
  }

  private removeDropdownFromContainer(): void {
    if (this.appendToContainer && this.completeDiv) {
      const dropdown = this.completeDiv.nativeElement;
      if (dropdown.parentElement === this.appendToContainer) {
        this.appendToContainer.removeChild(dropdown);
      }
    }
  }

  private updateDropdownPosition(): void {
    if (!this.appendTo || !this.appendToContainer) {
      return;
    }

    const inputRect = this.i0.nativeElement.getBoundingClientRect();
    const dropdown = this.completeDiv.nativeElement;

    let top: number;
    let left: number;

    if (this.appendToContainer === this.document.body) {
      // For body, use viewport coordinates + scroll
      top = inputRect.bottom + window.scrollY;
      left = inputRect.left + window.scrollX;
    } else {
      // For custom containers, calculate relative position
      const containerRect = this.appendToContainer.getBoundingClientRect();
      top =
        inputRect.bottom - containerRect.top + this.appendToContainer.scrollTop;
      left =
        inputRect.left - containerRect.left + this.appendToContainer.scrollLeft;
    }

    dropdown.style.top = `${top}px`;
    dropdown.style.left = `${left}px`;
    dropdown.style.width = `${inputRect.width}px`;
  }
  onInputResized(): void {
    this.setSameWidth();
  }
  private setSameWidth(): void {
    if (this.appendTo) {
      this.updateDropdownPosition();
    } else {
      const width = this.i0.nativeElement.getBoundingClientRect().width;
      this.completeDiv.nativeElement.style.width = `${width}px`;
    }
  }

  onKeydown(event: KeyboardEvent, label: string): void {
    switch (event.key) {
      case 'Tab':
        if (label) {
          this.pickSelectionOrFirstMatch(label);
        }
        this.showCompletion.set(false);
        break;
    }
    this.markAsTouched();
  }
  onKeypress(event: KeyboardEvent, label: string): void {
    switch (event.key) {
      case 'Intro':
      case 'Enter':
        this.pickSelectionOrFirstMatch(label);
        event.preventDefault();
        break;
    }
    this.markAsTouched();
  }
  onKeyup(event: KeyboardEvent, label: string): void {
    switch (event.key) {
      case 'PageDown':
        this.focusOnNext(5);
        event.preventDefault();
        break;
      case 'ArrowDown':
        this.focusOnNext(1);
        event.preventDefault();
        break;
      case 'PageUp':
        this.focusOnPrevious(5);
        event.preventDefault();
        break;
      case 'ArrowUp':
        this.focusOnPrevious(1);
        event.preventDefault();
        break;
      case 'Escape':
        this.complete(null);
        event.preventDefault();
        break;
      case 'Intro':
      case 'Enter':
        event.preventDefault();
        break;
      default:
        this.showCompletionList(label);
      // event.preventDefault();
    }
    this.markAsTouched();
  }
  private focusOnNext(offset: number): void {
    const list = this.completionList() || [];
    const currentFocus = this.focusItem();
    const index = list.findIndex(
      (it) => currentFocus && it.key === currentFocus.key
    );
    const indexNext =
      index !== -1 && list.length > index + offset
        ? index + offset
        : list.length - 1;
    this.focusItem.set(list[indexNext]);
    this.ensureItemVisible(index);
  }
  private focusOnPrevious(offset: number): void {
    const list = this.completionList() || [];
    const currentFocus = this.focusItem();
    const index = list.findIndex(
      (it) => currentFocus && it.key === currentFocus.key
    );
    const indexPrevious = index !== -1 && index > offset ? index - offset : 0;
    this.focusItem.set(list[indexPrevious]);
    this.ensureItemVisible(index);
  }
  onLostFocus(label: string): void {
    if (this.disabled) {
      return;
    }
    this.lostFocusHandled = false;
    this.t0 = performance.now();
    // console.log('Init LostFocus');
    setTimeout(() => {
      // needs to postpone actions some milliseconds to verify if
      // lost focus was followed by a list selection -> then cancel
      // if not -> make side effect
      if (!this.lostFocusHandled) {
        // console.log(
        //   'Lost focus 2',
        //   this.lostFocusHandled,
        //   'SIDE EFFECT',
        //   performance.now() - this.t0,
        //   'label:',
        //   label
        // );
        if (label && this.label !== label) {
          this.pickSelectionOrFirstMatch(label);
        } else {
          this.lostFocusHandled = true;
        }
        this.toggleCompletion(false, label);
      } else {
        // do nothing (list selection took place)
        // console.log(
        //   'onlost focus 2',
        //   this.lostFocusHandled,
        //   'nothing',
        //   performance.now() - this.t0
        // );
      }
    }, LOST_FOCUS_TIME_WINDOW_MS);
  }
  complete(item: DataSourceItem<Record<string, unknown>, string> | null): void {
    if (this.disabled) {
      return;
    }
    if (!this.lostFocusHandled) {
      this.lostFocusHandled = true; // prevent a previous lostFocus to trigger a side effect
      const ellapsed = performance.now() - this.t0;
      if (ellapsed > LOST_FOCUS_TIME_WINDOW_MS) {
        console.warn(
          'complete. lostfocus->click timeout of ',
          LOST_FOCUS_TIME_WINDOW_MS,
          'ms exceed: ',
          performance.now() - this.t0,
          ' ms'
        );
      }
      // console.log(
      //   'complete. set to true. CANCELED side effect',
      //   performance.now() - this.t0
      // );
    }
    if (item !== null) {
      this.value = item.key;
      this.selectedLabel = item.label;
    } else {
      this.value = null;
    }
    this.toggleCompletion(false, null);
    this.markAsTouched();
  }
  toggleCompletion(show: boolean, label: string | null): void {
    // No trailing markForCheck(): every branch below either sets a signal
    // (self-notifying) or is reached from a template event binding, which
    // Angular schedules a check for on its own regardless of zone.js.
    if (show && !this.disabled) {
      this.i0.nativeElement.focus();
      if (this.appendTo) {
        this.updateDropdownPosition();
      }
      this.showCompletionList(label ?? '');
    } else {
      this.showCompletion.set(false);
      if (!this.disabled && this.canAddNewValues) {
        this.syncCustomValue(this.label);
        return;
      }
    }
  }

  get selectedOption(): string | null {
    const currentFocus = this.focusItem();
    const index = this.completionList().findIndex(
      (i) => i.key === currentFocus?.key
    );
    if (index === -1 || !currentFocus) {
      return null;
    }
    return `${this.inputId}_${index}`;
  }

  private ensureItemVisible(index: number): void {
    const target = this.completeDiv.nativeElement.querySelectorAll('li')[index];
    if (target) {
      target.scrollIntoView({ block: 'center' });
    }
  }
  private syncCustomValue(text: string): void {
    this.value = text;
    this.selectedLabel = text;
  }
  /** Pick selection based on text filtering (ingnores drowdown state) */
  private pickSelectionOrFirstMatch(text: string): void {
    if (this.disabled) {
      return;
    }
    if (this.canAddNewValues) {
      this.syncCustomValue(text);
      return;
    }
    const currentFocus = this.focusItem();
    const focusIndex = this.completionList().findIndex(
      (it) => currentFocus && it.key === currentFocus.key
    );
    if (this.showCompletion() && focusIndex > 0 && currentFocus?.label) {
      if (text === currentFocus.label && currentFocus.key === this.value) {
        // do nothing if value does not change & close dropdow
        this.showCompletion.set(false);
        return;
      }
      // complete selected using selected item on drowdown
      this.complete(currentFocus);
      return;
    }
    const source = (text || '').trim();
    if (!source) {
      this.showCompletion.set(false);
      // select null value
      if (this.value !== null) {
        this.value = null;
      }
      return;
    }
    this.completionList.set([]);
    this.computeCompletionList(source)
      .pipe(takeUntil(this.cancelCompletion))
      .subscribe((suggestions) => this.complete(suggestions[0] ?? null));
  }
  public showCompletionList(text: string): void {
    if (this.disabled) {
      return;
    }
    this.setSameWidth();
    const useSpinner = this.hasExternalDataSource();
    this.spinnerVisibility(useSpinner, true);
    timer(1) // allow the spinner to be shown
      .pipe(
        switchMap(() => this.computeCompletionList(text)),
        takeUntil(this.cancelCompletion)
      )
      .subscribe({
        next: (cl) => {
          this.completionList.set(cl);
          this.focusItem.set(selectElement(cl, text));
          this.showCompletion.set(true);
          this.spinnerVisibility(useSpinner, false);
        },
        error: () => {
          this.spinnerVisibility(useSpinner, false);
        },
        complete: () => {
          this.spinnerVisibility(useSpinner, false);
        }
      });
  }

  private spinnerVisibility(useSpinner: boolean, value: boolean): void {
    if (useSpinner) {
      this.showSpinner.set(value);
    }
  }
  private hasExternalDataSource(): boolean {
    return !this.dataSource && !!this.instance && !!this.populateFunction;
  }
  private computeCompletionList(text: string): Observable<DecoratedDataSource> {
    const searchText = (text || '').toLowerCase();
    if (this.dataSource) {
      const ds = (this.dataSource || [])
        .filter((it) => ignoreAccentsInclude(it.label, searchText))
        .sort((a, b) => a.label.localeCompare(b.label));
      return of(decorateDataSource(ds, searchText));
    } else if (this.instance && this.populateFunction) {
      return this.populateFunction(this.instance, searchText).pipe(
        debounceTime(1),
        first(),
        map((ds) => {
          const dsFiltered = ds
            .filter((it) => ignoreAccentsInclude(it.label, searchText))
            .sort((a, b) => a.label.localeCompare(b.label));
          return decorateDataSource(dsFiltered, searchText);
        })
      );
    } else {
      return of([]);
    }
  }
}

/** Returns true if text includes substring. No accents considered. Ignorecase */
const ignoreAccentsInclude = (text: string, substring: string): boolean => {
  text = normalizedString(text).toLowerCase();
  substring = normalizedString(substring).toLowerCase();
  return text.includes(substring);
};

/** Returns a normalized string with no accents: used for comparison */
const normalizedString = (a: string): string =>
  (a || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const decorateDataSource = (
  dataSource: DataSource<any, string>,
  subString: string
): DecoratedDataSource => dataSource.map((it) => decorateItem(it, subString));

const decorateItem = (
  item: DataSourceItem<any, string>,
  tx: string
): DecoratedDataSourceItem => {
  const index = normalizedString(item.label)
    .toLowerCase()
    .indexOf(normalizedString(tx).toLowerCase());
  const labelPrefix = index === -1 ? item.label : item.label.substr(0, index);
  const labelMatch = index === -1 ? '' : item.label.substr(index, tx.length);
  const labelPostfix = index === -1 ? '' : item.label.substr(index + tx.length);
  const newItem: DecoratedDataSourceItem = {
    ...item,
    labelPrefix,
    labelMatch,
    labelPostfix
  };
  return newItem;
};

const findLabelForId = (
  data: DataSource<any, string>,
  id: any
): string | null => {
  const found = data.find((it) => it.key === id);
  return found ? found.label : null;
};

export const selectElement = (
  completionList: DecoratedDataSource,
  label: string
): DataSourceItem<any, string> | null => {
  label = (label || '').toLowerCase();
  if (!completionList || completionList.length === 0) {
    return null;
  }
  if (completionList.length === 1) {
    return completionList[0];
  }
  const found = completionList.find((it) => it.label.toLowerCase() === label);
  return found || completionList[0];
};

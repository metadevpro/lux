import { fakeAsync, flush, tick } from '@angular/core/testing';
import { createComponentFactory, Spectator } from '@ngneat/spectator';
import { Observable, of, throwError } from 'rxjs';
import { delay } from 'rxjs/operators';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Component } from '@angular/core';
import { DataSource } from '../datasource';
import { AutocompleteComponent, selectElement } from './autocomplete.component';

describe('AutoCompleteComponent', () => {
  let spectator: Spectator<AutocompleteComponent>;
  let component: AutocompleteComponent;
  const createComponent = createComponentFactory({
    component: AutocompleteComponent
  });

  beforeEach(() => {
    spectator = createComponent();
    component = spectator.component;
  });

  describe('selectElement()', () => {
    it('should return null if empty', () => {
      expect(selectElement([], 'abc')).toEqual(null);
    });
    it('should return first item if only one is present', () => {
      const list = [
        {
          key: 'a',
          label: 'A',
          labelMatch: '',
          labelPostfix: '',
          labelPrefix: ''
        }
      ];
      expect(selectElement(list, 'abc')).toBe(list[0]);
    });
    it('should return the one matching if found', () => {
      const list = [
        {
          key: 'a',
          label: 'A',
          labelMatch: '',
          labelPostfix: '',
          labelPrefix: ''
        },
        {
          key: 'b',
          label: 'abc',
          labelMatch: '',
          labelPostfix: '',
          labelPrefix: ''
        }
      ];
      expect(selectElement(list, 'abc')).toBe(list[1]);
    });
    it('should return the first one if not found', () => {
      const list = [
        {
          key: 'a',
          label: 'A',
          labelMatch: '',
          labelPostfix: '',
          labelPrefix: ''
        },
        {
          key: 'b',
          label: 'abc',
          labelMatch: '',
          labelPostfix: '',
          labelPrefix: ''
        }
      ];
      expect(selectElement(list, 'xyz')).toBe(list[0]);
    });
  });

  describe('late label updates', () => {
    beforeEach(() => {
      component.instance = {};
      component.resolveLabelsFunction = (): Observable<
        DataSource<string, string>
      > => of([{ key: 'a', label: 'Alpha' }]).pipe(delay(5));
    });

    const cases = [
      { source: [{ key: 'a', label: 'Updated' }], expected: 'Updated' },
      { source: [], expected: 'Alpha' }
    ];
    it.each(cases)(
      'shows $expected on an enabled input when a source arrives during a lookup',
      fakeAsync(({ source, expected }: (typeof cases)[number]) => {
        component.writeValue('a');
        spectator.setInput('dataSource', source);
        tick(5);
        spectator.detectChanges();
        tick();

        const input: HTMLInputElement = spectator.query('input')!;
        expect(input.value).toBe(expected);
      })
    );

    it.each(['al', ''])(
      'keeps the draft %p through lookup and source updates until disabled',
      fakeAsync((draft: string) => {
        component.writeValue('a');
        const input: HTMLInputElement = spectator.query('input')!;
        spectator.typeInElement(draft, input);
        tick(5);
        spectator.detectChanges();
        tick();
        expect(input.value).toBe(draft);

        spectator.setInput('dataSource', [
          { key: 'a', label: 'Alpha updated' }
        ]);
        tick();
        expect(input.value).toBe(draft);
        spectator.setInput('disabled', true);
        tick();
        expect(input.value).toBe('Alpha updated');
      })
    );

    it('ignores a stale lookup after switching away from a key and back', fakeAsync(() => {
      component.writeValue('a');
      component.writeValue('b');
      component.resolveLabelsFunction = (): Observable<
        DataSource<string, string>
      > => of([{ key: 'a', label: 'Updated' }]);
      component.writeValue('a');
      tick(5);
      expect(component.label).toBe('Updated');
    }));
  });

  describe('disabled state', () => {
    it('keeps the label supplied by the host without a lookup', fakeAsync(() => {
      component.writeValue('a');
      spectator.setInput('label', 'Manual label');
      tick();
      const input: HTMLInputElement = spectator.query('input')!;
      expect(input.value).toBe('Manual label');
      spectator.setInput('disabled', true);
      tick();
      expect(input.value).toBe('Manual label');
    }));

    it.each(['true', 1])(
      'disables the input for a truthy binding %p',
      fakeAsync((disabled: string | number) => {
        spectator.fixture.componentRef.setInput('disabled', disabled);
        spectator.detectChanges();
        tick();

        const input: HTMLInputElement = spectator.query('input')!;
        expect(input.disabled).toBe(true);
        expect(spectator.query('.icon-dropdown, .icon-clear')).toBeNull();
      })
    );

    it.each(['absent', 'failing'])(
      'restores a selection from populateFunction when the resolver is %s',
      fakeAsync((resolver: string) => {
        component.instance = {};
        if (resolver === 'failing') {
          component.resolveLabelsFunction = (): Observable<never> =>
            throwError(() => new Error('Label lookup failed'));
        }
        component.populateFunction = (): Observable<
          DataSource<string, string>
        > => of([{ key: 'a', label: 'Alpha' }]);
        component.showCompletionList('a');
        tick(1);
        spectator.detectChanges();
        spectator.click('.lux-completion-item');
        tick();

        const input: HTMLInputElement = spectator.query('input')!;
        expect(input.value).toBe('Alpha');
        spectator.typeInElement('al', input);
        expect(component.label).toBe('al');
        spectator.setInput('disabled', true);
        tick();
        expect(input.value).toBe('Alpha');
        expect(component.value).toBe('a');

        component.writeValue('b');
        spectator.detectChanges();
        tick();
        expect(input.value).toBe('');
      })
    );

    it('restores the resolved label after a failed suggestion search', fakeAsync(() => {
      component.instance = {};
      component.populateFunction = (): Observable<never> =>
        throwError(() => new Error('Search failed'));
      component.resolveLabelsFunction = (): Observable<
        DataSource<string, string>
      > => of([{ key: 'a', label: 'Alpha' }]);
      component.writeValue('a');
      spectator.detectChanges();
      tick();

      const input: HTMLInputElement = spectator.query('input')!;
      expect(input.value).toBe('Alpha');
      spectator.typeInElement('al', input);
      component.showCompletionList('al');
      tick(1);
      expect(component.showSpinner()).toBe(false);
      expect(component.showCompletion()).toBe(false);
      spectator.setInput('disabled', true);
      tick();
      expect(input.value).toBe('Alpha');
      expect(component.value).toBe('a');
    }));

    it('hides the dropdown even when there is no selection', fakeAsync(() => {
      const empty = createComponent({ props: { disabled: true } });
      tick();
      const input: HTMLInputElement = empty.query('input')!;
      expect(input.disabled).toBe(true);
      expect(empty.query('.icon-dropdown')).toBeNull();
    }));

    it('shows the selection when the data source arrives after the value', fakeAsync(() => {
      spectator.setInput('disabled', true);
      component.writeValue('ES');
      spectator.setInput('dataSource', [{ key: 'ES', label: 'Spain' }]);
      tick();

      const input: HTMLInputElement = spectator.query('input')!;
      expect(input.disabled).toBe(true);
      expect(input.value).toBe('Spain');
      expect(spectator.query('.icon-dropdown, .icon-clear')).toBeNull();

      spectator.setInput('disabled', false);
      tick();
      expect(input.disabled).toBe(false);
      expect(spectator.query('.icon-clear')).not.toBeNull();
    }));

    it('closes the list without changing the selection when disabled by a form', fakeAsync(() => {
      component.dataSource = [{ key: 0, label: 'Zero' }];
      component.value = 0;
      component.label = 'Z';
      component.showCompletionList('Z');
      tick(1);
      expect(component.showCompletion()).toBe(true);

      component.setDisabledState(true);
      spectator.detectChanges();
      tick();

      const input: HTMLInputElement = spectator.query('input')!;
      expect(input.value).toBe('Zero');
      expect(input.getAttribute('aria-expanded')).toBe('false');
      expect(spectator.query('.icon-dropdown, .icon-clear')).toBeNull();
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }));
      expect(component.value).toBe(0);
    }));

    it('allows label resolution but ignores pending suggestions after disabling', fakeAsync(() => {
      component.instance = {};
      component.populateFunction = (): Observable<DataSource<string, string>> =>
        of([{ key: 'a', label: 'Alpha' }]).pipe(delay(5));
      component.resolveLabelsFunction = (
        _,
        [key]
      ): Observable<DataSource<string, string>> =>
        key === 'a'
          ? of([{ key, label: 'Alpha' }]).pipe(delay(5))
          : of([{ key, label: 'Beta' }]).pipe(delay(1));
      component.value = 'a';
      component.showCompletionList('al');
      tick(1);
      expect(component.showSpinner()).toBe(true);

      component.setDisabledState(true);
      component.writeValue('b');
      tick(5);
      spectator.detectChanges();
      tick();

      const input: HTMLInputElement = spectator.query('input')!;
      expect(input.value).toBe('Beta');
      expect(component.showSpinner()).toBe(false);
      expect(component.showCompletion()).toBe(false);
    }));

    it('does not commit a pending blur over a custom value', fakeAsync(() => {
      component.canAddNewValues = true;
      component.dataSource = [];
      component.value = 'Custom';
      component.label = 'Partial edit';
      component.onLostFocus(component.label);
      component.setDisabledState(true);
      spectator.detectChanges();
      flush();

      const input: HTMLInputElement = spectator.query('input')!;
      expect(input.value).toBe('Custom');
      expect(component.value).toBe('Custom');
    }));

    it('cancels a pending keyboard selection even if re-enabled', fakeAsync(() => {
      component.instance = {};
      component.populateFunction = (): Observable<DataSource<string, string>> =>
        of([{ key: 'b', label: 'Beta' }]).pipe(delay(5));
      component.value = 'a';
      component.onKeypress(
        new KeyboardEvent('keypress', { key: 'Enter' }),
        'b'
      );
      component.setDisabledState(true);
      component.setDisabledState(false);
      tick(5);

      expect(component.value).toBe('a');
    }));
  });

  describe('appendTo functionality', () => {
    it('should not append dropdown if appendTo is not set', () => {
      component.appendTo = undefined;
      component.ngAfterViewInit();
      spectator.detectChanges();

      const dropdown = component.completeDiv.nativeElement;
      expect(dropdown.parentElement).not.toBe(document.body);
    });

    it('should append dropdown to body when appendTo="body"', () => {
      component.appendTo = 'body';
      component.ngAfterViewInit();
      spectator.detectChanges();

      const dropdown = component.completeDiv.nativeElement;
      expect(dropdown.parentElement).toBe(document.body);
    });

    it('should apply lux-completion-list-appended class when appendTo is set', () => {
      component.appendTo = 'body';
      spectator.detectChanges();

      const dropdown = component.completeDiv.nativeElement;
      expect(dropdown.classList.contains('lux-completion-list-appended')).toBe(
        true
      );
    });

    it('should not apply lux-completion-list-appended class when appendTo is not set', () => {
      component.appendTo = undefined;
      spectator.detectChanges();

      const dropdown = component.completeDiv.nativeElement;
      expect(dropdown.classList.contains('lux-completion-list-appended')).toBe(
        false
      );
    });

    it('should set dropdown position when appendTo is used', () => {
      component.appendTo = 'body';
      component.ngAfterViewInit();
      component.showCompletion.set(true);
      component.toggleCompletion(true, '');
      spectator.detectChanges();

      const dropdown = component.completeDiv.nativeElement;
      expect(dropdown.style.top).toBeTruthy();
      expect(dropdown.style.left).toBeTruthy();
      expect(dropdown.style.width).toBeTruthy();
    });

    it('should remove dropdown from container on destroy', () => {
      component.appendTo = 'body';
      component.ngAfterViewInit();
      spectator.detectChanges();

      const dropdown = component.completeDiv.nativeElement;
      expect(dropdown.parentElement).toBe(document.body);

      component.ngOnDestroy();
      expect(dropdown.parentElement).not.toBe(document.body);
    });
  });

  // Regression coverage for the zoneless bug: completionList/showCompletion/
  // focusItem/label are all written from inside an async subscribe (setTimeout
  // + RxJS), not synchronously from a template event. Prior to the Signals
  // migration these were plain fields with no markForCheck() call at the point
  // they actually changed, so a zoneless host (no zone.js) never repainted -
  // see docs/reqs (metadev-auth) for the live repro. Asserting the signals'
  // own values after the async round-trip (rather than only asserting the
  // rendered DOM, which this zone.js-backed test harness would repaint
  // regardless) is what actually exercises the fix.
  describe('async state updates (populateFunction / resolveLabelsFunction)', () => {
    it('populates completionList and opens the panel once populateFunction resolves', async () => {
      component.instance = {};
      component.populateFunction = (): Observable<DataSource<any, string>> =>
        of([{ key: 'a', label: 'Alpha' }]).pipe(delay(5));
      spectator.detectChanges();

      component.showCompletionList('al');
      await new Promise((resolve) => setTimeout(resolve, 30));

      expect(component.showCompletion()).toBe(true);
      expect(component.completionList().map((i) => i.key)).toEqual(['a']);
    });

    it('resolves label via resolveLabelsFunction once the value is set', async () => {
      component.instance = {};
      component.resolveLabelsFunction = (): Observable<
        DataSource<any, string>
      > => of([{ key: 'a', label: 'Alpha' }]).pipe(delay(5));

      component.value = 'a';
      await new Promise((resolve) => setTimeout(resolve, 30));

      expect(component.label).toBe('Alpha');
    });
  });
});

@Component({
  imports: [AutocompleteComponent, ReactiveFormsModule],
  template: `<lux-autocomplete
    [formControl]="control"
    [dataSource]="dataSource"
  />`
})
class ReactiveFormHostComponent {
  control = new FormControl<string | null>('a');
  dataSource: DataSource<string, string> = [
    { key: 'a', label: 'Alpha' },
    { key: 'b', label: 'Beta' }
  ];
}

// The form writes the value without changing any input of the autocomplete, so
// nothing but writeValue() itself can schedule the repaint.
describe('AutocompleteComponent in a reactive form', () => {
  const setup = async (): Promise<{
    control: FormControl<string | null>;
    input: HTMLInputElement;
    render: () => Promise<void>;
  }> => {
    const fixture = TestBed.createComponent(ReactiveFormHostComponent);
    const render = async (): Promise<void> => {
      // The inner ngModel writes asynchronously and marks the view dirty again.
      // A second pass settles it, so a leftover mark can't hide a missing one.
      for (let pass = 0; pass < 2; pass++) {
        fixture.detectChanges();
        await fixture.whenStable();
      }
    };
    await render();
    return {
      control: fixture.componentInstance.control,
      input: fixture.nativeElement.querySelector('input'),
      render
    };
  };

  it('repaints the label after setValue()', async () => {
    const { control, input, render } = await setup();
    expect(input.value).toBe('Alpha');

    control.setValue('b');
    await render();
    expect(input.value).toBe('Beta');
  });

  it('clears the label after reset()', async () => {
    const { control, input, render } = await setup();
    expect(input.value).toBe('Alpha');

    control.reset();
    await render();
    expect(input.value).toBe('');
  });

  it('clears unmatched text after reset()', async () => {
    const { control, input, render } = await setup();
    control.setValue(null);
    await render();
    input.value = 'zzz';
    input.dispatchEvent(new Event('input'));
    await render();

    control.reset();
    await render();
    expect(input.value).toBe('');
  });
});

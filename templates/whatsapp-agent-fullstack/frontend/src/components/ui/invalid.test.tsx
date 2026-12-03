import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Checkbox } from './checkbox';
import { DatePicker } from './date-picker';
import { FieldError, errorIdFor } from './field-error';
import { Input } from './input';
import { Select } from './select';
import { Textarea } from './textarea';

const hasInvalidStyles = (element: HTMLElement) =>
  element.className.includes('aria-[invalid=true]:border-destructive') &&
  element.className.includes('aria-[invalid=true]:focus-visible:ring-destructive');

describe('invalid state of the form controls', () => {
  it('ships the red-outline classes on every control and reads aria-invalid', () => {
    render(
      <>
        <Input aria-label='input' aria-invalid />
        <Textarea aria-label='textarea' aria-invalid />
        <Select aria-label='select' aria-invalid>
          <option>uno</option>
        </Select>
        <Checkbox aria-label='checkbox' aria-invalid />
        <DatePicker aria-label='date' value='' onChange={() => {}} invalid />
      </>
    );
    for (const name of ['input', 'textarea', 'select', 'checkbox', 'date']) {
      const control = screen.getByLabelText(name);
      expect(hasInvalidStyles(control)).toBe(true);
      expect(control.getAttribute('aria-invalid')).toBe('true');
    }
  });

  it('keeps the valid look when the field is fine', () => {
    render(<Input aria-label='input' />);
    expect(screen.getByLabelText('input').getAttribute('aria-invalid')).toBeNull();
  });

  it('uses the destructive token, never a hex colour', () => {
    render(<Input aria-label='input' />);
    expect(screen.getByLabelText('input').className).not.toMatch(/#[0-9a-f]{3,6}/i);
  });
});

describe('FieldError', () => {
  it('renders an alert tied to the field id, and nothing without a message', () => {
    const { rerender, container } = render(<FieldError fieldId='x'>Falta el nombre</FieldError>);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Falta el nombre');
    expect(alert.id).toBe(errorIdFor('x'));
    rerender(<FieldError fieldId='x'>{undefined}</FieldError>);
    expect(container.textContent).toBe('');
  });
});

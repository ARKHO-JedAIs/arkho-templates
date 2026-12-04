import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UserFormDialog } from './UserFormDialog';

const setup = () => {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(<UserFormDialog open onOpenChange={() => {}} onSubmit={onSubmit} />);
  return onSubmit;
};

describe('UserFormDialog validation', () => {
  it('flags nothing before the first attempt', () => {
    setup();
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('false');
  });

  it('marks a missing email, focuses it and does not save', async () => {
    const onSubmit = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Crear usuario' }));
    const email = screen.getByLabelText('Email');
    await waitFor(() => expect(email.getAttribute('aria-invalid')).toBe('true'));
    await waitFor(() => expect(document.activeElement).toBe(email));
    expect(screen.getByRole('alert').textContent).toContain('email');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('lets a user hold exactly one role', () => {
    setup();
    const member = screen.getByRole('radio', { name: /Miembro/ }) as HTMLInputElement;
    const admin = screen.getByRole('radio', { name: /Administrador/ }) as HTMLInputElement;
    expect(member.checked).toBe(true);
    fireEvent.click(admin);
    expect(admin.checked).toBe(true);
    expect(member.checked).toBe(false);
  });

  it('saves a valid form', async () => {
    const onSubmit = setup();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.cl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear usuario' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  });
});

import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { FieldError, describedBy, errorIdFor } from '@/components/ui/field-error';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import type { AccessRole, NewRoleInput } from '../types';
import { FormDrawer } from './FormDrawer';

const ID_PATTERN = /^[a-z][a-z0-9-]{1,29}$/;

/** The id the backend wants (a Cognito group name) from a display name: lowercase, hyphens, no accents. */
export function roleIdFrom(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

interface NewRoleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Roles whose permissions a new one can start from. */
  baseRoles: AccessRole[];
  /** `baseRoleId` is the role to copy the permissions from, or null to start with none. */
  onSubmit: (input: NewRoleInput, baseRoleId: string | null) => Promise<void>;
}

const NO_BASE = '';

export function NewRoleDialog({ open, onOpenChange, baseRoles, onSubmit }: NewRoleDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [base, setBase] = useState(NO_BASE);
  const [submitting, setSubmitting] = useState(false);
  // Fields are flagged only once the user has tried to submit.
  const [attempted, setAttempted] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      // Starts from the administrator when there is one: the rest are made by taking away.
      setBase(baseRoles.some(role => role.id === 'admin') ? 'admin' : NO_BASE);
      setSubmitting(false);
      setAttempted(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the drawer opens
  }, [open]);

  const id = roleIdFrom(name);
  const valid = name.trim().length > 0 && ID_PATTERN.test(id);
  const nameError = !name.trim()
    ? 'Escribe un nombre para el rol.'
    : !valid
      ? 'Usa letras o números: el nombre debe dar un identificador de 2 a 30 caracteres.'
      : null;
  // A typed name that gives no valid id is flagged right away; an empty one only after submitting.
  const showNameError = nameError !== null && (attempted || name.trim().length > 0);

  const submit = async () => {
    if (submitting) return;
    setAttempted(true);
    if (!valid) return;
    setSubmitting(true);
    try {
      await onSubmit(
        { id, name: name.trim(), description: description.trim() },
        base === NO_BASE ? null : base
      );
      onOpenChange(false);
    } catch {
      setSubmitting(false);
    }
  };

  return (
    <FormDrawer
      open={open}
      onOpenChange={onOpenChange}
      title='Nuevo rol'
      description='Elige de qué rol parte y luego quita en la tabla lo que no corresponda.'
      submitLabel='Crear rol'
      canSubmit={!submitting}
      onSubmit={() => void submit()}
    >
      <div className='flex flex-col gap-2'>
        <Label htmlFor='role-name'>Nombre</Label>
        <Input
          id='role-name'
          value={name}
          onChange={event => setName(event.target.value)}
          maxLength={60}
          aria-invalid={showNameError}
          aria-describedby={describedBy(showNameError && errorIdFor('role-name'))}
        />
        {showNameError ? (
          <FieldError fieldId='role-name'>{nameError}</FieldError>
        ) : id ? (
          <p className='text-xs text-muted-foreground'>Identificador: {id}</p>
        ) : null}
      </div>
      <div className='flex flex-col gap-2'>
        <Label htmlFor='role-description'>Descripción (opcional)</Label>
        <Input
          id='role-description'
          value={description}
          onChange={event => setDescription(event.target.value)}
          maxLength={200}
        />
      </div>
      <div className='flex flex-col gap-2'>
        <Label htmlFor='role-base'>Basado en</Label>
        <Select id='role-base' value={base} onChange={event => setBase(event.target.value)}>
          {baseRoles.map(role => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
          <option value={NO_BASE}>Sin permisos</option>
        </Select>
        <p className='text-xs text-muted-foreground'>
          Copia sus páginas y acciones, salvo las que tú mismo no tengas.
        </p>
      </div>
    </FormDrawer>
  );
}

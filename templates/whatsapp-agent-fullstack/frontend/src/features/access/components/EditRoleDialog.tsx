import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { AccessRole, RoleDetailsInput } from '../types';
import { FormDrawer } from './FormDrawer';

interface EditRoleDialogProps {
  role: AccessRole | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (role: AccessRole, input: RoleDetailsInput) => Promise<void>;
}

/** Only the name and the description change: the id is the Cognito group and stays. */
export function EditRoleDialog({ role, onOpenChange, onSubmit }: EditRoleDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (role) {
      setName(role.name);
      setDescription(role.description ?? '');
      setSubmitting(false);
    }
  }, [role]);

  const valid = name.trim().length > 0;

  const submit = async () => {
    if (!role || !valid || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(role, { name: name.trim(), description: description.trim() });
      onOpenChange(false);
    } catch {
      setSubmitting(false);
    }
  };

  return (
    <FormDrawer
      open={role !== null}
      onOpenChange={onOpenChange}
      title='Editar el rol'
      description={`Cambia el nombre y la descripción. El identificador (${role?.id ?? ''}) no cambia, y los permisos y los usuarios del rol siguen igual.`}
      submitLabel='Guardar'
      canSubmit={valid && !submitting}
      onSubmit={() => void submit()}
    >
      <div className='flex flex-col gap-2'>
        <Label htmlFor='edit-role-name'>Nombre</Label>
        <Input
          id='edit-role-name'
          value={name}
          onChange={event => setName(event.target.value)}
          maxLength={60}
        />
      </div>
      <div className='flex flex-col gap-2'>
        <Label htmlFor='edit-role-description'>Descripción (opcional)</Label>
        <Input
          id='edit-role-description'
          value={description}
          onChange={event => setDescription(event.target.value)}
          maxLength={200}
        />
      </div>
    </FormDrawer>
  );
}

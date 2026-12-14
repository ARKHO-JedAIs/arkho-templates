import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FieldError, describedBy, errorIdFor } from '@/components/ui/field-error';
import { useFocusFirstInvalid } from '@/lib/focusFirstInvalid';
import { cn } from '@/lib/utils';
import type { ManagedUser, RoleOption, UserRole } from '../types/user.types';

// The groups this app knows about, in a stable display order, each with what it
// actually lets the person do - the dialog is where that gets decided, so it is
// where the explanation belongs. A user holds exactly one.
//
// These values are Cognito group names. The list shown comes from the backend
// (GET /admin/roles, `roleOptions`): only what the signed-in user may assign,
// so an admin never sees `developer`. This is the fallback while it loads or
// when it cannot be read.
const ROLE_OPTIONS: { value: UserRole; label: string; hint: string }[] = [
  {
    value: 'admin',
    label: 'Administrador',
    hint: 'Acceso total, incluida la gestión de usuarios.',
  },
  { value: 'member', label: 'Miembro', hint: 'Acceso estándar a la aplicación.' },
];
const DEFAULT_ROLES: UserRole[] = ['member'];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface UserFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Present when editing an existing user; absent when creating one. */
  user?: ManagedUser | null;
  /** Disallow changing the roles - used when editing the caller's own account. */
  disableRoleChange?: boolean;
  /** The roles the signed-in user may assign (GET /admin/roles). */
  roleOptions?: RoleOption[];
  /** `roles` is omitted when the admin didn't touch them, so editing a name
   * can never rewrite someone's profiles - PATCH treats the field as the full
   * set and revokes whatever it doesn't mention. */
  onSubmit: (input: { email: string; name: string; roles?: UserRole[] }) => Promise<void>;
}

export function UserFormDialog({
  open,
  onOpenChange,
  user,
  disableRoleChange,
  roleOptions,
  onSubmit,
}: UserFormDialogProps) {
  const isEditing = Boolean(user);
  const options =
    roleOptions && roleOptions.length > 0
      ? roleOptions.map(role => ({ value: role.id, label: role.name, hint: role.description }))
      : ROLE_OPTIONS;
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [roles, setRoles] = useState<UserRole[]>(DEFAULT_ROLES);
  // What the user held when the dialog opened, or null when that isn't known -
  // an API response without the field at all, as opposed to a user genuinely
  // holding none. Prefilling a default in that case is what silently demoted
  // administrators to member on the next save.
  const [initialRoles, setInitialRoles] = useState<UserRole[] | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Fields are flagged only once the admin has tried to save.
  const [attempted, setAttempted] = useState(false);
  const { ref: formRef, request: focusFirstInvalid } = useFocusFirstInvalid<HTMLDivElement>();

  useEffect(() => {
    if (!open) return;
    setAttempted(false);
    setEmail(user?.email ?? '');
    setName(user?.name ?? '');
    const known = Array.isArray(user?.roles) ? user.roles : null;
    setInitialRoles(isEditing ? known : null);
    setRoles(isEditing ? (known ?? []) : DEFAULT_ROLES);
  }, [open, user, isEditing]);

  // One role per user: picking an option replaces whatever was selected.
  const selectRole = (role: UserRole) => setRoles([role]);

  // Whether to send `roles` at all. Creating always does. Editing only when the
  // selection actually differs - and when the current profiles are unknown,
  // only if the admin explicitly ticked something, because sending a guess
  // would revoke whatever the request doesn't mention.
  const sendRoles = (() => {
    if (!isEditing) return true;
    if (initialRoles === null) return roles.length > 0;
    return roles.length !== initialRoles.length || roles.some(role => !initialRoles.includes(role));
  })();
  const rolesIncomplete = sendRoles && roles.length === 0;

  const emailError = isEditing
    ? null
    : !email.trim()
      ? 'Escribe el email del usuario.'
      : !EMAIL_PATTERN.test(email.trim())
        ? 'Escribe un email válido, por ejemplo nombre@empresa.com.'
        : null;
  const showEmailError = attempted && emailError !== null;
  const showRolesError = attempted && !disableRoleChange && rolesIncomplete;

  const handleSubmit = async () => {
    if (isSubmitting) return;
    setAttempted(true);
    if (emailError || (!disableRoleChange && rolesIncomplete)) {
      focusFirstInvalid();
      return;
    }
    setIsSubmitting(true);
    try {
      await onSubmit({
        email: email.trim(),
        name: name.trim(),
        roles: sendRoles ? roles : undefined,
      });
      onOpenChange(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isEditing ? 'Editar usuario' : 'Nuevo usuario'}</DialogTitle>
        </DialogHeader>

        <div ref={formRef} className='flex flex-col gap-4 py-2'>
          <div className='flex flex-col gap-1.5'>
            <Label htmlFor='user-email'>Email</Label>
            <Input
              id='user-email'
              type='email'
              value={email}
              disabled={isEditing}
              onChange={e => setEmail(e.target.value)}
              placeholder='nombre@empresa.com'
              aria-invalid={showEmailError}
              aria-describedby={describedBy(showEmailError && errorIdFor('user-email'))}
            />
            <FieldError fieldId='user-email'>{showEmailError ? emailError : null}</FieldError>
          </div>

          <div className='flex flex-col gap-1.5'>
            <Label htmlFor='user-name'>Nombre</Label>
            <Input
              id='user-name'
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder='Nombre completo'
            />
          </div>

          <div className='flex flex-col gap-2'>
            <Label>Perfil</Label>
            <p className='text-xs text-muted-foreground -mt-1'>
              Elige uno. Determina a qué puede acceder el usuario.
            </p>
            {options.map(option => (
              <div
                key={option.value}
                className={cn(
                  'flex items-start gap-2.5 p-2.5 rounded-lg border has-[:disabled]:opacity-60',
                  showRolesError ? 'border-destructive' : 'border-border'
                )}
              >
                <input
                  type='radio'
                  id={`role-${option.value}`}
                  name='user-role'
                  checked={roles[0] === option.value}
                  disabled={disableRoleChange}
                  onChange={() => selectRole(option.value)}
                  className='peer mt-1 h-4 w-4 cursor-pointer accent-primary disabled:cursor-not-allowed'
                  aria-describedby={describedBy(showRolesError && errorIdFor('user-roles'))}
                />
                <label
                  htmlFor={`role-${option.value}`}
                  className='min-w-0 cursor-pointer peer-disabled:cursor-not-allowed'
                >
                  <span className='block text-sm font-medium text-foreground'>{option.label}</span>
                  <span className='block text-xs text-muted-foreground'>{option.hint}</span>
                </label>
              </div>
            ))}
            {disableRoleChange && (
              <p className='text-xs text-muted-foreground'>No puedes cambiar tu propio perfil.</p>
            )}
            {!disableRoleChange && isEditing && initialRoles === null && (
              <p className='text-xs text-warning'>
                No se pudo leer el perfil actual de esta cuenta. Se deja como está, salvo que elijas
                uno.
              </p>
            )}
            {showRolesError && (
              <FieldError fieldId='user-roles'>
                Elige un perfil; sin uno la cuenta no puede acceder a nada.
              </FieldError>
            )}
            {!disableRoleChange && rolesIncomplete && !attempted && (
              <p className='text-xs text-warning'>
                Elige un perfil; sin uno la cuenta no puede acceder a nada.
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant='outline' onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Cancelar
          </Button>
          <Button onClick={handleSubmit} disabled={isSubmitting}>
            {isEditing ? 'Guardar cambios' : 'Crear usuario'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default UserFormDialog;

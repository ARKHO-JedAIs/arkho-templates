import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DEFAULT_MENU_ICON } from '@/lib/access/menuIcons';
import { sameName } from '@/lib/access/menuLayout';
import { FormDrawer } from './FormDrawer';
import { IconSelect } from './IconSelect';

export interface MenuGroupValues {
  name: string;
  icon: string;
}

interface MenuGroupDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The menu being edited, or null when making a new one. */
  initial: MenuGroupValues | null;
  /** Names of the other menus: two menus cannot share one. */
  takenNames: string[];
  onSubmit: (values: MenuGroupValues) => void;
}

export function MenuGroupDrawer({
  open,
  onOpenChange,
  initial,
  takenNames,
  onSubmit,
}: MenuGroupDrawerProps) {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState(DEFAULT_MENU_ICON);

  useEffect(() => {
    if (open) {
      setName(initial?.name ?? '');
      setIcon(initial?.icon ?? DEFAULT_MENU_ICON);
    }
    // Reset only when the drawer opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const taken = takenNames.some(other => sameName(other, name));
  const valid = name.trim().length > 0 && !taken;

  return (
    <FormDrawer
      open={open}
      onOpenChange={onOpenChange}
      title={initial ? 'Editar el menú' : 'Nuevo menú'}
      description='Un menú principal reúne páginas como submenús. Luego arrastra las páginas dentro de él.'
      submitLabel={initial ? 'Guardar' : 'Crear menú'}
      canSubmit={valid}
      onSubmit={() => {
        onSubmit({ name: name.trim(), icon });
        onOpenChange(false);
      }}
    >
      <div className='flex flex-col gap-2'>
        <Label htmlFor='menu-name'>Nombre</Label>
        <Input
          id='menu-name'
          value={name}
          onChange={event => setName(event.target.value)}
          maxLength={30}
        />
        {taken ? (
          <p className='text-xs text-destructive'>Ya existe un menú con ese nombre.</p>
        ) : null}
      </div>
      <div className='flex flex-col gap-2'>
        <Label htmlFor='menu-icon'>Ícono</Label>
        <IconSelect id='menu-icon' value={icon} onChange={setIcon} />
      </div>
    </FormDrawer>
  );
}

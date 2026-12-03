import { Lock, ShieldAlert } from 'lucide-react';
import { sections } from '@/app/sections';
import { isSectionAllowed, usePermissionsStore } from '@/lib/access/permissions';
import useAuthStore, { selectIsAdmin, selectIsDeveloper } from '@/lib/stores/useAuthStore';
import { isMockAuth } from '@/lib/auth/session';
import { HomeIntro } from './HomeIntro';

/** The inbox, when this build has it: the home screen's call to action. */
const CONVERSATIONS_PATH = '/whatsapp';

export default function HomePage() {
  const user = useAuthStore(state => state.user);
  const isAdmin = useAuthStore(selectIsAdmin);
  const isDeveloper = useAuthStore(selectIsDeveloper);
  const permissions = usePermissionsStore(state => state.permissions);
  const inbox = sections.find(
    section =>
      section.path === CONVERSATIONS_PATH &&
      isSectionAllowed(section, permissions, { isAdmin, isDeveloper })
  );

  return (
    <div className='flex flex-col gap-6'>
      <HomeIntro name={user?.name} conversationsPath={inbox?.path} />

      {/* A first sign-in has no role yet: it sees nothing until an admin assigns one. */}
      {permissions && !isAdmin && !isDeveloper && permissions.menu.length === 0 && (
        <div className='flex items-start gap-3 rounded-xl border border-border bg-card p-4'>
          <Lock className='h-5 w-5 shrink-0 text-muted-foreground' aria-hidden />
          <div className='text-sm text-foreground'>
            <p className='font-semibold'>Tu cuenta aún no tiene acceso</p>
            <p className='mt-0.5 text-muted-foreground'>
              Pídele a un administrador que te asigne un rol. Cuando lo haga, cierra sesión y vuelve
              a entrar para ver tus páginas.
            </p>
          </div>
        </div>
      )}

      {isMockAuth && (
        <div className='flex items-start gap-3 rounded-xl border border-warning bg-warning-light p-4'>
          <ShieldAlert className='h-5 w-5 shrink-0 text-warning-strong' aria-hidden />
          <div className='text-sm text-foreground'>
            <p className='font-semibold text-warning-strong'>Autenticación simulada</p>
            <p className='mt-0.5'>
              Se acepta cualquier credencial y no hay ningún user pool real. Define{' '}
              <code className='rounded bg-card px-1'>VITE_AUTH_PROVIDER=cognito</code> en{' '}
              <code className='rounded bg-card px-1'>.env</code> cuando tengas tu user pool de
              Cognito. Revisa el README.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

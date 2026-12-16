import { redirect } from '@tanstack/react-router';
import type { AppSection } from '@/app/sections';
import { isSectionAllowedNow, usePermissionsStore } from '@/lib/access/permissions';
import useAuthStore, { isAdminNow, isDeveloperNow } from '@/lib/stores/useAuthStore';

/**
 * Route policy, kept apart from the route tree so it can be read - and tested -
 * without building the whole application. `routes.tsx` is then just wiring.
 *
 * Redirects are THROWN, not returned. That is the documented TanStack idiom and
 * it is what keeps the return value unambiguous: these guards either resolve to
 * a user or they never return at all, so a guard that builds on another - like
 * requireAdmin below - cannot mistake a redirect for a signed-in user.
 */

/**
 * Resolves the session once, then hands the user to the route.
 *
 * `checkAuth()` runs when the store has no user yet, or when the persisted user
 * has not been confirmed with the provider during this page load (localStorage
 * is editable, so a restored user is not trusted as is). Once verified,
 * navigating between screens does not re-hit the provider on every transition.
 */
export const requireAuth = async () => {
  const { checkAuth, user, verified } = useAuthStore.getState();
  if (!user || !verified) {
    await checkAuth();
  }
  const current = useAuthStore.getState().user;
  if (!current) {
    throw redirect({ to: '/login' });
  }
  return { user: current };
};

/**
 * The signed-in shell: auth, then the role's permissions, so the sidebar knows what to show on
 * every page (Inicio included), not only after a protected page has been opened. A failed read
 * leaves the permissions closed and never blocks the page.
 */
export const requireShell = async () => {
  const result = await requireAuth();
  await usePermissionsStore.getState().load();
  return result;
};

/** Auth, then the role check. Composes safely because requireAuth throws on failure. */
export const requireAdmin = async () => {
  const result = await requireAuth();
  if (!isAdminNow()) {
    throw redirect({ to: '/' });
  }
  return result;
};

/** Auth, then the role's permissions: the page the section's `menu` id names. */
export const requireSection = (section: AppSection) => async () => {
  const result = await requireAuth();
  await usePermissionsStore.getState().load();
  if (!isSectionAllowedNow(section)) {
    throw redirect({ to: '/' });
  }
  return result;
};

/** Auth, then the hidden developer role: the technical screens. */
export const requireDeveloper = async () => {
  const result = await requireAuth();
  if (!isDeveloperNow()) {
    throw redirect({ to: '/' });
  }
  return result;
};

import { MessagesSquare } from 'lucide-react';
import type { AppSection } from '@/app/sections';

/** Metadata only - the page and the realtime client load in their own chunk. */
export const section: AppSection = {
  path: '/chat',
  label: 'Chat',
  icon: MessagesSquare,
  load: () => import('./ChatPage'),
  // The page the roles grant: the backend checks `chat` on every call as well.
  menu: 'chat',
  order: 10,
};

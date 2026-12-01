import { env } from 'cloudflare:workers';
import type { StudioUser } from '@/app/studio-auth';

export function isEditorEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const allowed = (env.STUDIO_EDITOR_EMAILS || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  return allowed.includes(email.trim().toLowerCase());
}

export function canEditStudio(user: StudioUser | null | undefined): boolean {
  return Boolean(user?.userId && isEditorEmail(user.email));
}

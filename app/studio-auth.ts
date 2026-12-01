import { cookies } from 'next/headers';
import { studioSessionCookie, readStudioSession } from '@/lib/google-auth';

export type StudioUser = {
  userId: string;
  displayName: string;
  email: string;
  fullName: string | null;
};

export async function getStudioUser() {
  return readStudioSession((await cookies()).get(studioSessionCookie)?.value);
}

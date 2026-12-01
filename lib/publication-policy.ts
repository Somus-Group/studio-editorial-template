export const bufferQueueTarget = 8;
export const dailyFeedTimes = {respiro: '12:00', gancho: '18:00'} as const;
export type DailyRole = keyof typeof dailyFeedTimes;
export const dailyCadence = '2 feeds por dia · respiro às 12h e gancho às 18h';
export const publicationLocked = (status?: string) => ['sending', 'scheduled', 'published'].includes(status || '');

export function saoPauloDateTime(date: Date) {
  return new Intl.DateTimeFormat('sv-SE', {timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short'}).format(date).replace(' ', 'T');
}

export function canSetPublicationTime(post: {status?: string; memberId?: string; approvedAt?: string; buffer?: {id?: string; status?: string}}) {
  if (post.memberId && !post.approvedAt) return false;
  if (post.buffer?.id) return post.status === post.buffer.status && ['draft', 'scheduled'].includes(post.status || '');
  return ['ready', 'approved'].includes(post.status || '');
}

export function nextPublicationSlot(format: 'feed' | 'story', occupied: string[], now = new Date()) {
  const taken = new Set(occupied.filter(Boolean).map(value => Date.parse(value)));
  const localDay = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Sao_Paulo', dateStyle: 'short'}).format(now);
  const day = new Date(`${localDay}T12:00:00Z`);
  for (let offset = 0; offset < 42; offset++, day.setUTCDate(day.getUTCDate() + 1)) {
    if (format === 'story' && ![1, 2, 4, 5].includes(day.getUTCDay())) continue;
    const candidate = `${day.toISOString().slice(0, 10)}T${format === 'story' ? '12:15' : dailyFeedTimes.gancho}:00-03:00`;
    const time = Date.parse(candidate);
    if (time > now.getTime() + 5 * 60_000 && !taken.has(time)) return candidate;
  }
  throw new Error('Não há um horário livre na cadência das próximas semanas.');
}

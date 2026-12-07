// Dates in the UI are always in English, regardless of the browser language.
export const formatDate = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// "10 min ago", "yesterday", "2 weeks ago"; older than a year shows the date.
export function formatRelative(iso: string, now = Date.now()) {
  const date = new Date(iso);
  const ago = now - date.getTime();
  if (ago < MINUTE) return 'just now';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)} min ago`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} h ago`;
  const days = Math.floor(ago / DAY);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 30) return plural(Math.floor(days / 7), 'week') + ' ago';
  if (days < 365) return plural(Math.floor(days / 30), 'month') + ' ago';
  return date.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
}

const plural = (n: number, word: string) => (n === 1 ? `a ${word}` : `${n} ${word}s`);

// «1 member», «8 members».
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

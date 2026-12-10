const dateTime = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Manila',
});

/** An ISO timestamp as Manila time, e.g. "Dec 7, 2026, 9:05 AM". */
export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

const date = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' });

/** A calendar date (`YYYY-MM-DD`) as e.g. "Dec 7, 2026". No time zone shift: it is a date, not an instant. */
export function formatDate(isoDate: string): string {
  return date.format(new Date(`${isoDate}T00:00:00Z`));
}

const manilaDate = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium',
  timeZone: 'Asia/Manila',
});

/**
 * The Manila calendar date of an ISO timestamp (an instant), e.g. `2026-12-09T23:30:00Z` ->
 * "Dec 10, 2026". Never `.slice(0, 10)` a timestamp: that is the UTC date, a day early before 8 AM Manila.
 */
export function formatManilaDate(iso: string): string {
  return manilaDate.format(new Date(iso));
}

/** Today's date in Manila as `YYYY-MM-DD`. */
export function todayManila(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(now);
}

/** A money string (`"45000.50"`) as pesos with thousands separators, by string work only (never a JS number). */
export function formatMoney(amount: string): string {
  const [whole = '0', fraction] = amount.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `₱${grouped}.${(fraction ?? '').padEnd(2, '0')}`;
}

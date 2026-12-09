const dateTime = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Manila',
});

/** An ISO timestamp as Manila time, e.g. "Dec 7, 2026, 9:05 AM". */
export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

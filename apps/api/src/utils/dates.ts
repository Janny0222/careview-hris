const manilaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The calendar date in Asia/Manila as `YYYY-MM-DD` (current status and assignment use it). */
export function todayInManila(now: Date = new Date()): string {
  return manilaDate.format(now);
}

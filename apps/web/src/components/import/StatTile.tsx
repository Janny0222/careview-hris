/** A count with its label, announced as one phrase ("40 valid"). `text` is "<count> <label>". */
export function StatTile({ text, tone }: { text: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const [count = '', ...label] = text.split(' ');
  const color =
    tone === 'bad' ? 'text-danger-text' : tone === 'warn' ? 'text-warning-text' : 'text-text';
  return (
    <div role="group" aria-label={text} className="rounded-xl border bg-card px-4 py-3">
      <p aria-hidden="true" className={`text-2xl font-semibold ${color}`}>
        {count}
      </p>
      <p aria-hidden="true" className="text-[13px] text-text-muted">
        {label.join(' ')}
      </p>
    </div>
  );
}

/** A plain count tile (results). */
export function Count({ value, label }: { value: number; label: string }) {
  return (
    <div
      role="group"
      aria-label={`${value} ${label}`}
      className="rounded-xl border bg-card px-4 py-3"
    >
      <p aria-hidden="true" className="text-2xl font-semibold">
        {value}
      </p>
      <p aria-hidden="true" className="text-[13px] text-text-muted">
        {label}
      </p>
    </div>
  );
}

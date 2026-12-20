import { NativeSelect } from '@/components/app/fields';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';

/** Column index -> the target field chosen for it (`''` = do not import). */
export type ColumnFields = Record<number, string>;

const SAMPLE_COUNT = 3;

/** Column -> the earlier column that already holds the same field. */
export function columnConflicts(headerCount: number, columns: ColumnFields): Map<number, number> {
  const owner = new Map<string, number>();
  const conflicts = new Map<number, number>();
  for (let i = 0; i < headerCount; i += 1) {
    const field = columns[i];
    if (!field) continue;
    const first = owner.get(field);
    if (first === undefined) owner.set(field, i);
    else conflicts.set(i, first);
  }
  return conflicts;
}

/** `{ field: column }` to `{ column: field }`. */
export function columnsOf(mapping: Record<string, number> | null | undefined): ColumnFields {
  const columns: ColumnFields = {};
  for (const [field, index] of Object.entries(mapping ?? {})) columns[index] = field;
  return columns;
}

/** `{ column: field }` to `{ field: column }`, dropping the unmapped columns. */
export function mappingOf(columns: ColumnFields): Record<string, number> {
  const mapping: Record<string, number> = {};
  for (const [index, field] of Object.entries(columns)) {
    if (field) mapping[field] = Number(index);
  }
  return mapping;
}

export const sameMapping = (a: Record<string, number>, b: Record<string, number>) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

/**
 * Source column on the left, target field on the right, three sample values between. Shared by
 * the employee and the DTR import wizards; the caller owns the state and the field list.
 */
export function MappingTable({
  headers,
  samples,
  fields,
  columns,
  detected,
  onChange,
  fieldError,
}: {
  headers: string[];
  samples: string[][];
  fields: readonly { key: string; label: string }[];
  columns: ColumnFields;
  /** The mapping at load: those columns carry an "Auto-detected" badge until changed. */
  detected: ColumnFields;
  onChange: (column: number, field: string) => void;
  /** A server rejection naming a field; shown at the column that holds it. */
  fieldError?: { field: string; message: string } | null;
}) {
  const labels = new Map(fields.map((f) => [f.key, f.label]));
  const conflicts = columnConflicts(headers.length, columns);
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-surface-2 text-left">
            <th scope="col" className="px-3 py-2 font-medium">
              Column in file
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Sample values
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Import as
            </th>
          </tr>
        </thead>
        <tbody>
          {headers.map((header, i) => {
            const field = columns[i] ?? '';
            const selectId = `map-col-${i}`;
            const conflictWith = conflicts.get(i);
            const serverMsg = fieldError && field === fieldError.field ? fieldError.message : null;
            const problem =
              conflictWith !== undefined
                ? `${labels.get(field)} is already used by "${headers[conflictWith]}". Each column can be mapped to one field only.`
                : serverMsg;
            return (
              <tr key={i} className="border-t align-top">
                <th scope="row" className="px-3 py-2 text-left font-medium">
                  <Label htmlFor={selectId}>{header || `Column ${i + 1}`}</Label>
                </th>
                <td className="mono px-3 py-2 text-text-muted">
                  {samples
                    .slice(0, SAMPLE_COUNT)
                    .map((r) => r[i] ?? '')
                    .join(', ') || <span className="text-text-faint">None</span>}
                </td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <NativeSelect
                      id={selectId}
                      className="w-56"
                      value={field}
                      aria-invalid={problem ? true : undefined}
                      aria-describedby={problem ? `${selectId}-error` : undefined}
                      onChange={(e) => onChange(i, e.target.value)}
                    >
                      <option value="">Do not import</option>
                      {fields.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label}
                        </option>
                      ))}
                    </NativeSelect>
                    {field && detected[i] === field ? (
                      <Badge variant="secondary">Auto-detected</Badge>
                    ) : null}
                  </div>
                  {problem ? (
                    <p
                      id={`${selectId}-error`}
                      role="alert"
                      className="mt-1 text-[13px] text-danger-text"
                    >
                      {problem}
                    </p>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

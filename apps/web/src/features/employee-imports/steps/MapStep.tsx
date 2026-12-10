import { EMPLOYEE_IMPORT_FIELDS, type ImportFieldKey } from '@careview/shared';
import {
  IMPORT_DATE_FORMATS,
  type ColumnMapping,
  type ImportDateFormat,
} from '@careview/validation';
import { useState } from 'react';
import { FormAlert } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toApiError } from '@/services/http';
import {
  useSampleRows,
  useSaveProfile,
  useSetMapping,
  useValidateImport,
  type ImportBatch,
} from '../api';

const FIELD_LABELS = new Map(EMPLOYEE_IMPORT_FIELDS.map((f) => [f.key, f.label]));
const FIELD_KEYS = new Set<string>(EMPLOYEE_IMPORT_FIELDS.map((f) => f.key));
const SAMPLE_COUNT = 3;

const DATE_FORMAT_LABELS: Record<ImportDateFormat, string> = {
  ISO: 'ISO (YYYY-MM-DD)',
  MDY: 'MM/DD/YYYY',
  DMY: 'DD/MM/YYYY',
};

type ColumnFields = Record<number, ImportFieldKey | ''>;

function columnsOf(mapping: ColumnMapping | null): ColumnFields {
  const columns: ColumnFields = {};
  for (const [field, index] of Object.entries(mapping ?? {})) {
    columns[index] = field as ImportFieldKey;
  }
  return columns;
}

function mappingOf(columns: ColumnFields): ColumnMapping {
  const mapping: ColumnMapping = {};
  for (const [index, field] of Object.entries(columns)) {
    if (field) mapping[field] = Number(index);
  }
  return mapping;
}

const sameMapping = (a: ColumnMapping, b: ColumnMapping) => {
  const keys = Object.keys(a) as ImportFieldKey[];
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

/** A server rejection with the field it names, when it names one (`details: [{ path, message }]`). */
function fieldErrorOf(details: unknown): { field: string; message: string } | null {
  if (!Array.isArray(details)) return null;
  for (const d of details as { path?: unknown[]; message?: string }[]) {
    const key = d.path?.find((p): p is string => typeof p === 'string' && FIELD_KEYS.has(p));
    if (key && d.message) return { field: key, message: d.message };
  }
  return null;
}

export function MapStep({ batch }: { batch: ImportBatch }) {
  const samples = useSampleRows(batch.id);
  const setMapping = useSetMapping(batch.id);
  const saveProfile = useSaveProfile(batch.id);
  const validate = useValidateImport(batch.id);

  const headers = batch.headers ?? [];
  // The detected (or profile) mapping at load: those columns are marked "Auto-detected" until changed.
  const [detected] = useState(() => columnsOf(batch.mapping));
  const [columns, setColumns] = useState<ColumnFields>(detected);
  const [dateFormat, setDateFormat] = useState<ImportDateFormat>(batch.dateFormat);
  const [profileName, setProfileName] = useState('');
  const [profileSaved, setProfileSaved] = useState(false);

  const mapping = mappingOf(columns);
  const owner = new Map<string, number>(); // field -> first column that holds it
  const conflicts = new Map<number, number>(); // column -> earlier column with the same field
  headers.forEach((_, i) => {
    const field = columns[i];
    if (!field) return;
    const first = owner.get(field);
    if (first === undefined) owner.set(field, i);
    else conflicts.set(i, first);
  });
  const hasConflict = conflicts.size > 0;
  const hasEmployeeNo = mapping.employeeNo !== undefined;
  const missing = EMPLOYEE_IMPORT_FIELDS.filter(
    (f) => f.requiredOnCreate && mapping[f.key] === undefined,
  );

  const dirty =
    batch.status !== 'MAPPED' ||
    dateFormat !== batch.dateFormat ||
    !sameMapping(mapping, batch.mapping ?? {});
  const busy = setMapping.isPending || saveProfile.isPending || validate.isPending;
  const canContinue = hasEmployeeNo && !hasConflict && !busy;

  /** Stores the mapping when it differs from what the server holds; returns the current version. */
  async function save(): Promise<void> {
    setProfileSaved(false);
    if (!dirty) return;
    await setMapping.mutateAsync({
      sheetName: batch.sheetName ?? '',
      headerRow: batch.headerRow ?? 1,
      mapping,
      dateFormat,
      version: batch.version,
    });
  }

  async function onSaveProfile() {
    try {
      await save();
      await saveProfile.mutateAsync(profileName.trim());
      setProfileSaved(true);
    } catch {
      // The mutation's error is shown below.
    }
  }

  async function onValidate() {
    try {
      await save();
      await validate.mutateAsync();
    } catch {
      // The mutation's error is shown below.
    }
  }

  const apiError = setMapping.error ?? saveProfile.error ?? validate.error;
  const error = apiError ? toApiError(apiError) : null;
  const fieldError = error ? fieldErrorOf(error.details) : null;
  // Shown at its select when some column still holds that field; otherwise in the alert.
  const fieldShown = !!fieldError && headers.some((_, i) => columns[i] === fieldError.field);

  return (
    <section aria-labelledby="map-heading" className="grid gap-5">
      <div>
        <h2 id="map-heading" className="text-lg font-semibold">
          Map columns
        </h2>
        <p className="text-text-muted">
          {batch.originalName}: match each column of the file to an employee field.
          {batch.mappingProfileId ? ' A saved profile was applied to this file.' : ''}
        </p>
      </div>

      {error && !fieldShown ? <FormAlert>{error.message}</FormAlert> : null}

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
              const serverMsg =
                fieldError && field === fieldError.field ? fieldError.message : null;
              const problem =
                conflictWith !== undefined
                  ? `${FIELD_LABELS.get(field as ImportFieldKey)} is already used by "${headers[conflictWith]}". Each column can be mapped to one field only.`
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
                        onChange={(e) => {
                          setProfileSaved(false);
                          setColumns({ ...columns, [i]: e.target.value as ImportFieldKey | '' });
                        }}
                      >
                        <option value="">Do not import</option>
                        {EMPLOYEE_IMPORT_FIELDS.map((f) => (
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

      {!hasEmployeeNo ? (
        <FormAlert>Employee Number must be mapped to a column.</FormAlert>
      ) : missing.length > 0 ? (
        <p className="text-[13px] text-text-muted">
          Not mapped, and needed to create new employees: {missing.map((f) => f.label).join(', ')}.
        </p>
      ) : null}

      <div className="grid w-full gap-1.5 sm:w-64">
        <Label htmlFor="map-date-format">Date format in text cells</Label>
        <NativeSelect
          id="map-date-format"
          value={dateFormat}
          onChange={(e) => setDateFormat(e.target.value as ImportDateFormat)}
        >
          {IMPORT_DATE_FORMATS.map((f) => (
            <option key={f} value={f}>
              {DATE_FORMAT_LABELS[f]}
            </option>
          ))}
        </NativeSelect>
      </div>

      <div className="flex flex-wrap items-end gap-3 border-t pt-4">
        <div className="grid w-full gap-1.5 sm:w-64">
          <Label htmlFor="map-profile-name">Save as profile</Label>
          <Input
            id="map-profile-name"
            placeholder="Profile name"
            maxLength={120}
            value={profileName}
            onChange={(e) => {
              setProfileName(e.target.value);
              setProfileSaved(false);
            }}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={!canContinue || profileName.trim() === ''}
          onClick={() => void onSaveProfile()}
        >
          Save profile
        </Button>
        {profileSaved ? (
          <span role="status" className="text-[13px] text-text-muted">
            Profile saved. Files with these headings will be mapped automatically.
          </span>
        ) : null}
      </div>

      <div>
        <Button type="button" disabled={!canContinue} onClick={() => void onValidate()}>
          {validate.isPending ? 'Starting…' : 'Validate file'}
        </Button>
      </div>
    </section>
  );
}

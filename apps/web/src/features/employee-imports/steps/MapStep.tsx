import { EMPLOYEE_IMPORT_FIELDS } from '@careview/shared';
import {
  IMPORT_DATE_FORMATS,
  type ColumnMapping,
  type ImportDateFormat,
} from '@careview/validation';
import { useState } from 'react';
import { FormAlert } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import {
  columnConflicts,
  columnsOf,
  mappingOf,
  MappingTable,
  sameMapping,
  type ColumnFields,
} from '@/components/import/MappingTable';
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

const FIELD_KEYS = new Set<string>(EMPLOYEE_IMPORT_FIELDS.map((f) => f.key));

const DATE_FORMAT_LABELS: Record<ImportDateFormat, string> = {
  ISO: 'ISO (YYYY-MM-DD)',
  MDY: 'MM/DD/YYYY',
  DMY: 'DD/MM/YYYY',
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

  const mapping = mappingOf(columns) as ColumnMapping;
  const hasConflict = columnConflicts(headers.length, columns).size > 0;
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

      <MappingTable
        headers={headers}
        samples={samples}
        fields={EMPLOYEE_IMPORT_FIELDS}
        columns={columns}
        detected={detected}
        fieldError={fieldShown ? fieldError : null}
        onChange={(column, field) => {
          setProfileSaved(false);
          setColumns({ ...columns, [column]: field });
        }}
      />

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

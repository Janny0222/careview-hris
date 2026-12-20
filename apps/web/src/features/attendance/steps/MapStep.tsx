import { DTR_FIELDS_BY_FORMAT } from '@careview/shared';
import {
  IMPORT_DATE_FORMATS,
  type DtrColumnMapping,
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
  useDtrProfiles,
  useDtrSampleRows,
  useSaveDtrProfile,
  useSetDtrMapping,
  useValidateDtr,
  type DtrBatch,
} from '../api';

const DATE_FORMAT_LABELS: Record<ImportDateFormat, string> = {
  ISO: 'ISO (YYYY-MM-DD)',
  MDY: 'MM/DD/YYYY',
  DMY: 'DD/MM/YYYY',
};

/** The field a server rejection names: `{ field }` details (mapping problem) or zod `path` details. */
function fieldErrorOf(
  details: unknown,
  message: string,
  keys: Set<string>,
): { field: string; message: string } | null {
  if (Array.isArray(details)) {
    for (const d of details as { path?: unknown[]; message?: string }[]) {
      const key = d.path?.find((p): p is string => typeof p === 'string' && keys.has(p));
      if (key && d.message) return { field: key, message: d.message };
    }
    return null;
  }
  const field = (details as { field?: unknown } | undefined)?.field;
  return typeof field === 'string' && keys.has(field) ? { field, message } : null;
}

export function MapStep({ batch }: { batch: DtrBatch }) {
  const fields = DTR_FIELDS_BY_FORMAT[batch.format];
  const keys = new Set<string>(fields.map((f) => f.key));
  const samples = useDtrSampleRows(batch.id);
  const profiles = useDtrProfiles(batch.format);
  const setMapping = useSetDtrMapping(batch.id);
  const saveProfile = useSaveDtrProfile(batch.id, batch.format);
  const validate = useValidateDtr(batch.id);

  const headers = batch.headers ?? [];
  const [detected] = useState(() => columnsOf(batch.mapping));
  const [columns, setColumns] = useState<ColumnFields>(detected);
  const [dateFormat, setDateFormat] = useState<ImportDateFormat>(batch.dateFormat);
  const [profileId, setProfileId] = useState('');
  const [profileName, setProfileName] = useState('');
  const [profileSaved, setProfileSaved] = useState(false);

  const mapping = mappingOf(columns) as DtrColumnMapping;
  const hasConflict = columnConflicts(headers.length, columns).size > 0;
  const missing = fields.filter((f) => f.required && mapping[f.key] === undefined);
  const dirty =
    batch.status !== 'MAPPED' ||
    dateFormat !== batch.dateFormat ||
    !sameMapping(
      mapping as Record<string, number>,
      (batch.mapping ?? {}) as Record<string, number>,
    );
  const busy = setMapping.isPending || saveProfile.isPending || validate.isPending;
  const canContinue = missing.length === 0 && !hasConflict && !busy;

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

  function applyProfile(id: string) {
    setProfileId(id);
    setProfileSaved(false);
    const profile = (profiles.data ?? []).find((p) => p.id === id);
    if (!profile) return;
    // Only columns this file has: a profile from a wider file must not map past the header row.
    const next = columnsOf(profile.mapping as Record<string, number>);
    for (const index of Object.keys(next)) {
      if (Number(index) >= headers.length) delete next[Number(index)];
    }
    setColumns(next);
    setDateFormat(profile.dateFormat);
  }

  const apiError = setMapping.error ?? saveProfile.error ?? validate.error;
  const error = apiError ? toApiError(apiError) : null;
  const fieldError = error ? fieldErrorOf(error.details, error.message, keys) : null;
  const fieldShown = !!fieldError && headers.some((_, i) => columns[i] === fieldError.field);

  return (
    <section aria-labelledby="map-heading" className="grid gap-5">
      <div>
        <h2 id="map-heading" className="text-lg font-semibold">
          Map columns
        </h2>
        <p className="text-text-muted">
          {batch.originalName}: match each column of the file to a DTR field.
          {batch.mappingProfileId ? ' A saved profile was applied to this file.' : ''}
        </p>
      </div>

      {error && !fieldShown ? <FormAlert>{error.message}</FormAlert> : null}

      <div className="grid w-full gap-1.5 sm:w-72">
        <Label htmlFor="map-profile">Saved profile</Label>
        <NativeSelect
          id="map-profile"
          value={profileId}
          disabled={profiles.isPending || (profiles.data ?? []).length === 0}
          onChange={(e) => applyProfile(e.target.value)}
        >
          <option value="">
            {(profiles.data ?? []).length === 0 ? 'No saved profiles' : 'Choose a profile'}
          </option>
          {(profiles.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
      </div>

      <MappingTable
        headers={headers}
        samples={samples}
        fields={fields}
        columns={columns}
        detected={detected}
        fieldError={fieldShown ? fieldError : null}
        onChange={(column, field) => {
          setProfileSaved(false);
          setProfileId('');
          setColumns({ ...columns, [column]: field });
        }}
      />

      {missing.length > 0 ? (
        <FormAlert>Map these required columns: {missing.map((f) => f.label).join(', ')}.</FormAlert>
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
            placeholder="Profile name (for example, the device)"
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

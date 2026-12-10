import {
  IMPORT_SENSITIVE_GROUPS,
  type ImportMode,
  type ImportSensitiveGroup,
  type ImportStats,
} from '@careview/shared';
import { useState } from 'react';
import { FormAlert } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { toApiError } from '@/services/http';
import { useConfirmImport, type ImportBatch } from '../api';

const MIN_REASON = 10;

const MODES: { value: ImportMode; label: string; help: string }[] = [
  {
    value: 'CREATE_ONLY',
    label: 'Create only',
    help: 'Add new employees. Existing ones are left alone.',
  },
  {
    value: 'UPDATE_ONLY',
    label: 'Update only',
    help: 'Change existing employees. New ones are skipped.',
  },
  {
    value: 'UPSERT',
    label: 'Create + update',
    help: 'Add new employees and change existing ones.',
  },
];

const GROUP_LABELS: Record<ImportSensitiveGroup, { label: string; help: string }> = {
  salary: { label: 'Salary', help: 'Write salary changes to existing employees.' },
  govIds: { label: 'Government IDs', help: 'Write SSS, PhilHealth, Pag-IBIG and TIN changes.' },
  status: { label: 'Employment status', help: 'Write status changes.' },
};

function defaultMode(stats: ImportStats): ImportMode {
  if (stats.update === 0) return 'CREATE_ONLY';
  if (stats.new === 0) return 'UPDATE_ONLY';
  return 'UPSERT';
}

export function ConfirmStep({
  batch,
  stats,
  onBack,
}: {
  batch: ImportBatch;
  stats: ImportStats;
  onBack: () => void;
}) {
  const confirm = useConfirmImport(batch.id);
  const [mode, setMode] = useState<ImportMode>(() => defaultMode(stats));
  const [groups, setGroups] = useState<ImportSensitiveGroup[]>([]);
  const [reason, setReason] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);

  const needsReason = groups.length > 0;
  const reasonOk = !needsReason || reason.trim().length >= MIN_REASON;
  const ready = acknowledged && reasonOk && !confirm.isPending;
  const warnings = stats.warning;

  function submit() {
    if (!ready) return;
    confirm.mutate({
      mode,
      // Keep the order of IMPORT_SENSITIVE_GROUPS, not the order of ticking.
      sensitiveGroups: IMPORT_SENSITIVE_GROUPS.filter((g) => groups.includes(g)),
      ...(needsReason ? { reason: reason.trim() } : {}),
      acknowledgeWarnings: true,
      version: batch.version,
    });
  }

  return (
    <section aria-labelledby="confirm-heading" className="grid max-w-2xl gap-5">
      <div>
        <h2 id="confirm-heading" className="text-lg font-semibold">
          Confirm import
        </h2>
        <p className="text-text-muted">
          {stats.valid + stats.warning} rows are ready ({stats.new} new, {stats.update} existing).
          Rows with errors or duplicates are skipped.
        </p>
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">What to do with the rows</legend>
        {MODES.map((m) => (
          <label key={m.value} className="flex items-start gap-2.5 text-sm">
            <input
              type="radio"
              name="import-mode"
              className="mt-0.5 size-4 accent-primary"
              checked={mode === m.value}
              onChange={() => setMode(m.value)}
            />
            <span>
              {m.label}
              <span className="block text-[13px] text-text-muted">{m.help}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">
          Sensitive changes to existing employees
        </legend>
        <p className="text-[13px] text-text-muted">
          Left unticked, these columns are ignored for existing employees. New employees always get
          their initial values.
        </p>
        {IMPORT_SENSITIVE_GROUPS.map((g) => (
          <label key={g} className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={groups.includes(g)}
              onChange={(e) =>
                setGroups(e.target.checked ? [...groups, g] : groups.filter((x) => x !== g))
              }
            />
            <span>
              {GROUP_LABELS[g].label}
              <span className="block text-[13px] text-text-muted">{GROUP_LABELS[g].help}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {needsReason ? (
        <div className="grid gap-1.5">
          <Label htmlFor="import-reason">Reason for the sensitive changes</Label>
          <Textarea
            id="import-reason"
            rows={3}
            maxLength={500}
            value={reason}
            aria-describedby="import-reason-hint"
            aria-invalid={reasonOk ? undefined : true}
            onChange={(e) => setReason(e.target.value)}
          />
          <p id="import-reason-hint" className="text-[13px] text-text-muted">
            At least {MIN_REASON} characters. It is saved in the audit log.
          </p>
        </div>
      ) : null}

      <label className="flex items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-primary"
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
        />
        <span>
          {warnings === 0
            ? 'I reviewed the preview (no warnings)'
            : `I reviewed ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`}
        </span>
      </label>

      {confirm.isError ? <FormAlert>{toApiError(confirm.error).message}</FormAlert> : null}

      <div className="flex gap-3">
        <Button type="button" variant="outline" disabled={confirm.isPending} onClick={onBack}>
          Back
        </Button>
        <Button type="button" disabled={!ready} onClick={submit}>
          {confirm.isPending ? 'Starting…' : 'Start import'}
        </Button>
      </div>
    </section>
  );
}

import { DTR_FORMATS, DTR_TEMPLATE_FILE_NAMES, type DtrFormat } from '@careview/shared';
import { dtrUploadSchema, MAX_DTR_RANGE_DAYS } from '@careview/validation';
import { useState } from 'react';
import { FormAlert } from '@/components/app/common';
import { DownloadLink } from '@/components/app/DownloadLink';
import { FileDropzone } from '@/components/import/FileDropzone';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Field, fieldErrorsFrom } from '@/features/attendance-setup/shared';
import { formatDate } from '@/lib/format';
import { toApiError } from '@/services/http';
import { dtrTemplatePath, useUploadDtr, type DuplicateFile } from '../api';

const FORMAT_HELP: Record<DtrFormat, { label: string; help: string }> = {
  A: {
    label: 'Format A: raw punches',
    help: 'One row per biometric punch: employee number, timestamp, and optionally IN or OUT.',
  },
  B: {
    label: 'Format B: daily summary',
    help: 'One row per employee per day with the time in, time out and optional break.',
  },
};

/** Format and date range, then the file. A file already imported for the range asks for a reason. */
export function UploadStep({
  onUploaded,
}: {
  onUploaded: (batchId: string, overrideReason?: string) => void;
}) {
  const upload = useUploadDtr();
  const [format, setFormat] = useState<DtrFormat>('A');
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [duplicate, setDuplicate] = useState<{ batchId: string; of: DuplicateFile } | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);

  function send(file: File) {
    if (upload.isPending) return;
    const parsed = dtrUploadSchema.safeParse({ format, rangeStart, rangeEnd });
    if (!parsed.success) {
      const found = fieldErrorsFrom(parsed.error.issues);
      setErrors({
        ...(found.rangeStart || !rangeStart
          ? { rangeStart: 'Enter the first date of the file.' }
          : {}),
        ...(found.rangeEnd || !rangeEnd
          ? {
              rangeEnd: !rangeEnd
                ? 'Enter the last date of the file.'
                : rangeEnd < rangeStart
                  ? 'The end date must not be before the start date.'
                  : `The range cannot be longer than ${MAX_DTR_RANGE_DAYS} days.`,
            }
          : {}),
      });
      return;
    }
    setErrors({});
    upload.mutate(
      { ...parsed.data, file },
      {
        onSuccess: (result) => {
          if (result.duplicateFile) {
            setDuplicate({ batchId: result.batch.id, of: result.duplicateFile });
          } else {
            onUploaded(result.batch.id);
          }
        },
      },
    );
  }

  if (duplicate) {
    return (
      <section aria-labelledby="duplicate-heading" className="grid max-w-2xl gap-4">
        <div role="alert" className="rounded-xl border border-warning/50 bg-warning-soft px-4 py-3">
          <h2 id="duplicate-heading" className="font-semibold text-warning-text">
            This file was already imported
          </h2>
          <p className="text-sm">
            The same file has been imported for an overlapping range
            {rangeStart && rangeEnd
              ? ` (${formatDate(rangeStart)} to ${formatDate(rangeEnd)})`
              : ''}
            . Logs that are already stored are skipped, but importing the file again needs a reason.
          </p>
        </div>
        <Field
          label="Override reason"
          htmlFor="override-reason"
          error={reasonError ?? undefined}
          hint="Why is this file being imported again? It is kept in the audit log."
        >
          <Textarea
            id="override-reason"
            rows={3}
            maxLength={500}
            value={reason}
            aria-invalid={reasonError ? true : undefined}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <div className="flex gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setDuplicate(null);
              setReason('');
            }}
          >
            Choose another file
          </Button>
          <Button
            type="button"
            onClick={() => {
              if (reason.trim() === '') {
                setReasonError('Enter a reason for importing this file again.');
                return;
              }
              onUploaded(duplicate.batchId, reason.trim());
            }}
          >
            Continue with this file
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="upload-heading" className="grid max-w-2xl gap-4">
      <div>
        <h2 id="upload-heading" className="text-lg font-semibold">
          Upload a file
        </h2>
        <p className="text-text-muted">
          An Excel workbook (.xlsx) or a CSV saved as UTF-8 from the biometric device.
        </p>
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">File format</legend>
        {DTR_FORMATS.map((f) => (
          <label key={f} className="flex items-start gap-2.5 text-sm">
            <input
              type="radio"
              name="dtr-format"
              className="mt-0.5 size-4 accent-primary"
              checked={format === f}
              onChange={() => setFormat(f)}
            />
            <span>
              {FORMAT_HELP[f].label}
              <span className="block text-[13px] text-text-muted">{FORMAT_HELP[f].help}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Range start" htmlFor="dtr-range-start" error={errors.rangeStart}>
          <Input
            id="dtr-range-start"
            type="date"
            aria-invalid={errors.rangeStart ? true : undefined}
            value={rangeStart}
            onChange={(e) => setRangeStart(e.target.value)}
          />
        </Field>
        <Field
          label="Range end"
          htmlFor="dtr-range-end"
          error={errors.rangeEnd}
          hint={`Both ends included, at most ${MAX_DTR_RANGE_DAYS} days.`}
        >
          <Input
            id="dtr-range-end"
            type="date"
            aria-invalid={errors.rangeEnd ? true : undefined}
            value={rangeEnd}
            onChange={(e) => setRangeEnd(e.target.value)}
          />
        </Field>
      </div>

      <FileDropzone pending={upload.isPending} onFile={send} />

      {upload.isError ? <FormAlert>{toApiError(upload.error).message}</FormAlert> : null}

      <p className="text-[13px] text-text-muted">
        Not sure of the layout?{' '}
        <DownloadLink path={dtrTemplatePath(format)} fileName={DTR_TEMPLATE_FILE_NAMES[format]}>
          Download the format {format} template
        </DownloadLink>
      </p>
    </section>
  );
}

import { FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { FormAlert } from '@/components/app/common';
import { cn } from '@/lib/utils';
import { toApiError } from '@/services/http';
import { TEMPLATE_PATH, useUploadImport } from '../api';
import { DownloadLink } from '@/components/app/DownloadLink';

export function UploadStep({ onUploaded }: { onUploaded: (batchId: string) => void }) {
  const upload = useUploadImport();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  function send(file: File | undefined) {
    if (!file || upload.isPending) return;
    upload.mutate(file, { onSuccess: (result) => onUploaded(result.batch.id) });
  }

  return (
    <section aria-labelledby="upload-heading" className="grid max-w-2xl gap-4">
      <div>
        <h2 id="upload-heading" className="text-lg font-semibold">
          Upload a file
        </h2>
        <p className="text-text-muted">
          An Excel workbook (.xlsx) or a CSV saved as UTF-8. The first 20 rows must hold the column
          headings.
        </p>
      </div>

      <div
        className={cn(
          'flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors',
          dragging ? 'border-primary bg-primary/5' : 'border-line-strong',
        )}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          send(e.dataTransfer.files[0]);
        }}
      >
        {upload.isPending ? (
          <Loader2 aria-hidden="true" className="size-6 animate-spin text-text-muted" />
        ) : (
          <FileSpreadsheet aria-hidden="true" className="size-6 text-text-muted" />
        )}
        <p className="text-text-muted">
          {upload.isPending ? 'Uploading and reading the file…' : 'Drag a file here, or'}
        </p>
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept=".xlsx,.csv"
          className="sr-only"
          disabled={upload.isPending}
          onChange={(e) => {
            send(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <label
          htmlFor={inputId}
          className={cn(
            'inline-flex h-9 cursor-pointer items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground focus-within:ring-3 focus-within:ring-ring/50',
            upload.isPending && 'pointer-events-none opacity-50',
          )}
        >
          <Upload aria-hidden="true" className="size-4" /> Choose file
        </label>
      </div>

      {upload.isError ? <FormAlert>{toApiError(upload.error).message}</FormAlert> : null}

      <p className="text-[13px] text-text-muted">
        Not sure of the layout?{' '}
        <DownloadLink path={TEMPLATE_PATH} fileName="careview-employee-template.xlsx">
          Download template
        </DownloadLink>
      </p>
    </section>
  );
}

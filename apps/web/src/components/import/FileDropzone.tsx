import { FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import { useId, useState } from 'react';
import { cn } from '@/lib/utils';

/** Drop target plus "Choose file" button for a spreadsheet or CSV. Reports the file picked. */
export function FileDropzone({
  onFile,
  pending,
  disabled = false,
}: {
  onFile: (file: File) => void;
  pending: boolean;
  /** Blocks picking without the "uploading" look (e.g. the form beside it is incomplete). */
  disabled?: boolean;
}) {
  const inputId = useId();
  const [dragging, setDragging] = useState(false);
  const blocked = pending || disabled;

  function send(file: File | undefined) {
    if (!file || blocked) return;
    onFile(file);
  }

  return (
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
      {pending ? (
        <Loader2 aria-hidden="true" className="size-6 animate-spin text-text-muted" />
      ) : (
        <FileSpreadsheet aria-hidden="true" className="size-6 text-text-muted" />
      )}
      <p className="text-text-muted">
        {pending ? 'Uploading and reading the file…' : 'Drag a file here, or'}
      </p>
      <input
        id={inputId}
        type="file"
        accept=".xlsx,.csv"
        className="sr-only"
        disabled={blocked}
        onChange={(e) => {
          send(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <label
        htmlFor={inputId}
        className={cn(
          'inline-flex h-9 cursor-pointer items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground focus-within:ring-3 focus-within:ring-ring/50',
          blocked && 'pointer-events-none opacity-50',
        )}
      >
        <Upload aria-hidden="true" className="size-4" /> Choose file
      </label>
    </div>
  );
}

import { FormAlert } from '@/components/app/common';
import { DownloadLink } from '@/components/app/DownloadLink';
import { FileDropzone } from '@/components/import/FileDropzone';
import { toApiError } from '@/services/http';
import { TEMPLATE_PATH, useUploadImport } from '../api';

export function UploadStep({ onUploaded }: { onUploaded: (batchId: string) => void }) {
  const upload = useUploadImport();

  function send(file: File) {
    if (upload.isPending) return;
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

      <FileDropzone pending={upload.isPending} onFile={send} />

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

import { DOCUMENT_CATEGORIES, type DocumentCategory } from '@careview/shared';
import { archiveDocumentSchema } from '@careview/validation';
import { Archive, Download, Loader2 } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { DownloadLink } from '@/components/app/DownloadLink';
import { NativeSelect } from '@/components/app/fields';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { usePermission } from '@/features/auth/api';
import { formatManilaDate } from '@/lib/format';
import { toApiError } from '@/services/http';
import {
  documentDownloadPath,
  useArchiveDocument,
  useDocuments,
  useUploadDocument,
  type DocumentDto,
  type ScanStatus,
} from '../api';
import { Field, FormDialog, type FieldErrors } from '../shared';

export const CATEGORY_LABELS: Record<DocumentCategory, string> = {
  CONTRACT: 'Contract',
  GOVERNMENT_FORM: 'Government form',
  IDENTIFICATION: 'Identification',
  CERTIFICATE: 'Certificate',
  PERFORMANCE: 'Performance',
  OTHER: 'Other',
};

const SCAN_LABELS: Record<ScanStatus, string> = {
  PENDING: 'Scanning…',
  CLEAN: 'Ready',
  INFECTED: 'Blocked',
  ERROR: 'Scan failed',
  NOT_REQUIRED: 'Not scanned',
};

export function ScanBadge({ status }: { status: ScanStatus }) {
  if (status === 'PENDING') {
    return (
      <Badge variant="outline" className="border-transparent bg-warning-soft text-warning-text">
        <Loader2 aria-hidden="true" className="animate-spin" /> {SCAN_LABELS[status]}
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className={
        status === 'CLEAN'
          ? 'border-transparent bg-success-soft text-success-text'
          : 'border-dashed border-line-strong text-text-muted'
      }
    >
      {SCAN_LABELS[status]}
    </Badge>
  );
}

/**
 * A download link for a CLEAN file, through the API client (an expired session refreshes instead
 * of saving the error JSON); anything else gets a disabled button (never a link).
 */
export function DownloadAction({ doc, path }: { doc: DocumentDto; path: string }) {
  if (doc.scanStatus === 'CLEAN') {
    return (
      <DownloadLink
        path={path}
        fileName={doc.file.originalName}
        aria-label={`Download ${doc.title}`}
        className={buttonVariants({ size: 'sm', variant: 'outline' })}
      >
        Download
      </DownloadLink>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      disabled
      aria-label={`Download ${doc.title}`}
      title={doc.scanStatus === 'PENDING' ? 'Available once the scan finishes' : 'Not available'}
    >
      <Download aria-hidden="true" /> Download
    </Button>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function UploadForm({ employeeId }: { employeeId: string }) {
  const upload = useUploadDocument(employeeId);
  const fileInput = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<DocumentCategory>('OTHER');
  const [visible, setVisible] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: FieldErrors = {};
    if (!title.trim()) next.title = 'Enter a title.';
    if (!file) next.file = 'Choose a PDF, PNG or JPEG file.';
    setErrors(next);
    if (next.title || next.file || !file) return;
    try {
      await upload.mutateAsync({
        file,
        title: title.trim(),
        category,
        employeeVisible: visible,
      });
      toast.success('Document uploaded. It is being scanned.');
      setTitle('');
      setCategory('OTHER');
      setVisible(false);
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
    } catch {
      // Shown below from upload.error.
    }
  }

  return (
    <form
      noValidate
      onSubmit={(e) => void submit(e)}
      aria-label="Upload document"
      className="grid gap-3 rounded-md border p-3"
    >
      <h3 className="text-[15px] font-semibold">Upload a document</h3>
      {upload.error ? <FormAlert>{toApiError(upload.error).message}</FormAlert> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="doc-title" label="Title" error={errors.title}>
          {(props) => (
            <Input
              {...props}
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
        </Field>
        <Field id="doc-category" label="Category">
          {(props) => (
            <NativeSelect
              {...props}
              value={category}
              onChange={(e) => setCategory(e.target.value as DocumentCategory)}
            >
              {DOCUMENT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      </div>
      <Field id="doc-file" label="File" error={errors.file} hint="PDF, PNG or JPEG.">
        {(props) => (
          <Input
            {...props}
            ref={fileInput}
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        )}
      </Field>
      <div className="flex items-center gap-2">
        <Checkbox
          id="doc-visible"
          checked={visible}
          onCheckedChange={(c) => setVisible(c === true)}
        />
        <label htmlFor="doc-visible" className="text-sm">
          Visible to the employee
        </label>
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={upload.isPending}>
          Upload
        </Button>
      </div>
    </form>
  );
}

function ArchiveDocumentDialog({
  employeeId,
  doc,
  onClose,
}: {
  employeeId: string;
  doc: DocumentDto;
  onClose: () => void;
}) {
  const archive = useArchiveDocument(employeeId);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit() {
    const parsed = archiveDocumentSchema.safeParse({ reason });
    if (!parsed.success)
      return setErrors({ reason: 'Give a reason. It is kept in the audit log.' });
    setErrors({});
    try {
      await archive.mutateAsync({ docId: doc.id, reason: parsed.data.reason });
      toast.success('Document archived');
      onClose();
    } catch {
      // Shown by the dialog from archive.error.
    }
  }

  return (
    <FormDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Archive document"
      description={`${doc.title} will no longer be listed or downloadable.`}
      submitLabel="Archive document"
      error={archive.error}
      pending={archive.isPending}
      onSubmit={submit}
    >
      <Field
        id="doc-archive-reason"
        label="Reason (required, kept in the audit log)"
        error={errors.reason}
      >
        {(props) => (
          <Textarea
            {...props}
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
      </Field>
    </FormDialog>
  );
}

/** Mounted only with `employee:document:read`; upload and archive need `manage`. */
export function DocumentsTab({ employeeId, archived }: { employeeId: string; archived: boolean }) {
  const canManage = usePermission('employee:document:manage') && !archived;
  const docs = useDocuments(employeeId);
  const [archiving, setArchiving] = useState<DocumentDto | null>(null);

  return (
    <div className="grid gap-4">
      {canManage ? <UploadForm employeeId={employeeId} /> : null}
      {docs.isPending ? (
        <InlineLoader label="Loading documents" />
      ) : docs.isError ? (
        <FormAlert>{toApiError(docs.error).message}</FormAlert>
      ) : docs.data.length === 0 ? (
        <EmptyState title="No documents yet" />
      ) : (
        <ul className="divide-y rounded-md border">
          {docs.data.map((doc) => (
            <li key={doc.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{doc.title}</p>
                <p className="text-[13px] text-text-muted">
                  {CATEGORY_LABELS[doc.category]} · {formatSize(doc.file.sizeBytes)} · Added{' '}
                  {formatManilaDate(doc.createdAt)}
                  {doc.employeeVisible ? ' · Visible to employee' : ''}
                </p>
              </div>
              <ScanBadge status={doc.scanStatus} />
              <DownloadAction doc={doc} path={documentDownloadPath(employeeId, doc.id)} />
              {canManage ? (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Archive ${doc.title}`}
                  onClick={() => setArchiving(doc)}
                >
                  <Archive aria-hidden="true" />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {archiving ? (
        <ArchiveDocumentDialog
          employeeId={employeeId}
          doc={archiving}
          onClose={() => setArchiving(null)}
        />
      ) : null}
    </div>
  );
}

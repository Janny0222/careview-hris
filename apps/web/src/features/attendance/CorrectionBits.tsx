import type { CorrectionStatus } from '@careview/shared';
import { Ban, CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react';
import { DownloadLink } from '@/components/app/DownloadLink';
import { StatusBadge, type StatusTone } from '@/features/attendance-setup/shared';
import {
  CORRECTION_STATUS_LABELS,
  type CorrectionLog,
  type CorrectionRequest,
} from './corrections-api';

const STATUS_SPECS: Record<CorrectionStatus, { tone: StatusTone; icon: typeof Clock }> = {
  PENDING: { tone: 'warning', icon: Clock },
  APPROVED: { tone: 'success', icon: CheckCircle2 },
  REJECTED: { tone: 'danger', icon: XCircle },
  CANCELLED: { tone: 'neutral', icon: Ban },
};

export function CorrectionStatusBadge({ status }: { status: CorrectionStatus }) {
  const spec = STATUS_SPECS[status];
  return (
    <StatusBadge tone={spec.tone} icon={spec.icon}>
      {CORRECTION_STATUS_LABELS[status]}
    </StatusBadge>
  );
}

/** "09:00 In, 18:00 Out" with the caller's time format (24-hour back office, 12-hour portal). */
export function requestedTimes(logs: CorrectionLog[], format: (at: string) => string): string {
  return logs.map((l) => `${format(l.at)} ${l.type === 'IN' ? 'In' : 'Out'}`).join(', ');
}

const fileSize = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * The proof of a request. The API serves a file only once its scan is CLEAN, so anything else
 * shows why there is no download instead of a link that would fail.
 */
export function ProofLine({
  proof,
  path,
}: {
  proof: CorrectionRequest['proof'];
  /** API path of the proof download for the viewer (review or own). */
  path: string;
}) {
  if (!proof) return <span className="text-text-muted">No proof attached</span>;
  if (proof.scanStatus === 'CLEAN') {
    return (
      <DownloadLink
        path={path}
        fileName={proof.originalName}
        aria-label={`Download ${proof.originalName}`}
        className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        {proof.originalName}
        <span className="font-normal text-text-muted">({fileSize(proof.sizeBytes)})</span>
      </DownloadLink>
    );
  }
  if (proof.scanStatus === 'PENDING') {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-text-muted">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        {proof.originalName}: Scanning, available once the scan finishes
      </span>
    );
  }
  return (
    <span className="text-sm text-text-muted">
      {proof.originalName}: Not available (the file did not pass the scan)
    </span>
  );
}

import { useQuery } from '@tanstack/react-query';
import { http } from '@/services/http';

export type JobStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface JobProgress {
  id: string;
  queue: string;
  status: JobStatus;
  /** 0-100 */
  progress: number;
  message: string | null;
  result: unknown;
}

const POLL_MS = 1000;
/** Failed polls back off (interval x2 each time, up to 10x) and stop after this many attempts in a row. */
const MAX_FAILED_ATTEMPTS = 5;
const isDone = (status: JobStatus | undefined) => status === 'COMPLETED' || status === 'FAILED';

export interface JobProgressOptions {
  /** Poll interval in ms (default 1000); tests use a short one. */
  intervalMs?: number;
}

/**
 * Polls `GET /jobs/:id` every second until the job is COMPLETED or FAILED. With no id it stays
 * idle (status null). A failed poll is retried with a growing delay; after five failures in a row
 * polling stops and `error` is set until `retry()` reads the job again. (The job's own failure
 * is status FAILED plus its message, not `error`.)
 */
export function useJobProgress(
  jobId: string | null,
  { intervalMs = POLL_MS }: JobProgressOptions = {},
) {
  const query = useQuery({
    queryKey: ['jobs', jobId],
    enabled: jobId !== null,
    retry: MAX_FAILED_ATTEMPTS - 1,
    retryDelay: (attempt) => Math.min(intervalMs * 2 ** (attempt + 1), intervalMs * 10),
    queryFn: async () => (await http.get<JobProgress>(`/jobs/${jobId}`)).data,
    refetchInterval: (q) =>
      isDone(q.state.data?.status) || q.state.status === 'error' ? false : intervalMs,
  });
  const job = query.data;
  return {
    status: job?.status ?? (jobId !== null && !query.isError ? ('QUEUED' as const) : null),
    progress: job?.progress ?? 0,
    message: job?.message ?? null,
    result: job?.result ?? null,
    error: query.isError ? query.error : null,
    retry: () => void query.refetch(),
  };
}

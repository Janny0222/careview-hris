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
const isDone = (status: JobStatus | undefined) => status === 'COMPLETED' || status === 'FAILED';

/**
 * Polls `GET /jobs/:id` every second until the job is COMPLETED or FAILED. With no id it stays
 * idle (status null). `error` is set when the poll itself fails (the job's own failure is
 * status FAILED plus its message).
 */
export function useJobProgress(jobId: string | null) {
  const query = useQuery({
    queryKey: ['jobs', jobId],
    enabled: jobId !== null,
    retry: false,
    queryFn: async () => (await http.get<JobProgress>(`/jobs/${jobId}`)).data,
    refetchInterval: (q) => (isDone(q.state.data?.status) ? false : POLL_MS),
  });
  const job = query.data;
  return {
    status: job?.status ?? (jobId !== null && !query.isError ? ('QUEUED' as const) : null),
    progress: job?.progress ?? 0,
    message: job?.message ?? null,
    result: job?.result ?? null,
    error: query.error,
  };
}

import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { makeQueryClient } from '@/test/render';
import { server } from '@/test/server';
import { useJobProgress } from './useJobProgress';

const JOB = '0190a0b0-0000-7000-8000-0000000000d1';
const job = (status: string, progress: number) => ({
  id: JOB,
  queue: 'employee-import',
  status,
  progress,
  message: null,
  result: null,
});

function run(id: string | null = JOB) {
  const client = makeQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useJobProgress(id, { intervalMs: 20 }), { wrapper });
}

describe('useJobProgress', () => {
  it('stays idle without a job id', () => {
    const { result } = run(null);
    expect(result.current.status).toBeNull();
  });

  it('polls until COMPLETED and then stops', async () => {
    let polls = 0;
    server.use(
      http.get(`/api/v1/jobs/${JOB}`, () => {
        polls += 1;
        return HttpResponse.json(polls === 1 ? job('RUNNING', 50) : job('COMPLETED', 100));
      }),
    );
    const { result } = run();

    await waitFor(() => expect(result.current.status).toBe('COMPLETED'));
    expect(polls).toBe(2);
    await new Promise((r) => setTimeout(r, 150));
    expect(polls).toBe(2);
  });

  it('stops after repeated failed polls, reports the error, and resumes on retry', async () => {
    let polls = 0;
    let broken = true;
    server.use(
      http.get(`/api/v1/jobs/${JOB}`, () => {
        polls += 1;
        return broken
          ? HttpResponse.json(
              { error: { code: 'NOT_FOUND', message: 'Job not found' } },
              { status: 404 },
            )
          : HttpResponse.json(job('COMPLETED', 100));
      }),
    );
    const { result } = run();

    await waitFor(() => expect(result.current.error).not.toBeNull(), { timeout: 4000 });
    const attempts = polls;
    expect(attempts).toBe(5);
    await new Promise((r) => setTimeout(r, 300));
    expect(polls).toBe(attempts);

    broken = false;
    result.current.retry();
    await waitFor(() => expect(result.current.status).toBe('COMPLETED'));
    expect(result.current.error).toBeNull();
  });
});

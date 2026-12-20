import type { CorrectionDetail, CorrectionRequest } from './corrections-api';
import { EMP_A, LOG_1, makeRecord } from './fixtures';

// Synthetic data only.

/** `makeMe` uses this id for the signed-in user. */
export const ME_USER_ID = '0190a0b0-0000-7000-8000-000000000001';
const EMPLOYEE_USER_ID = '0190a0b0-0000-7000-8000-000000000a01';

export const CORRECTION_ID = '0190a0b0-0000-7000-8000-00000000c001';

export function makeCorrection(overrides: Partial<CorrectionRequest> = {}): CorrectionRequest {
  return {
    id: CORRECTION_ID,
    employeeId: EMP_A,
    employeeNo: '0101',
    employeeName: 'Reyes, Ana',
    workDate: '2026-12-03',
    currentSnapshot: {
      record: {
        status: 'PENDING_REVIEW',
        flags: ['INCOMPLETE'],
        firstIn: '2026-12-03T09:12:00+08:00',
        lastOut: null,
        workedMin: 0,
        lateMin: 12,
        undertimeMin: 0,
        computedAt: '2026-12-04T01:00:00.000Z',
      },
      logs: [{ id: LOG_1, at: '2026-12-03T09:12:00', type: 'IN', source: 'IMPORT' }],
    },
    requested: {
      logs: [
        { at: '2026-12-03T09:00:00', type: 'IN' },
        { at: '2026-12-03T18:00:00', type: 'OUT' },
      ],
      note: 'The biometric device was offline',
    },
    reason: 'I forgot to tap out at the end of my shift',
    proof: {
      originalName: 'device-log.pdf',
      mime: 'application/pdf',
      sizeBytes: 20480,
      scanStatus: 'CLEAN',
    },
    status: 'PENDING',
    requestedBy: EMPLOYEE_USER_ID,
    reviewedBy: null,
    reviewedAt: null,
    reviewNote: null,
    version: 1,
    createdAt: '2026-12-04T02:00:00.000+08:00',
    ...overrides,
  };
}

export const CORRECTION_PENDING = makeCorrection();

export function makeCorrectionDetail(
  request: CorrectionRequest = CORRECTION_PENDING,
): CorrectionDetail {
  return {
    request,
    record: makeRecord({
      firstIn: '2026-12-03T09:12:00+08:00',
      lastOut: null,
      flags: ['INCOMPLETE'],
      status: 'PENDING_REVIEW',
      workedMin: 0,
    }),
  };
}

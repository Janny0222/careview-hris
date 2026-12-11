import { describe, expect, it } from 'vitest';
import type {
  AttendanceFlag as EngineFlag,
  AttendanceStatus as EngineStatus,
  HolidayType as EngineHolidayType,
  LogSource as EngineLogSource,
  ResolutionKind as EngineResolutionKind,
} from '@careview/payroll-engine';
import {
  ATTENDANCE_FLAGS,
  ATTENDANCE_STATUSES,
  HOLIDAY_TYPES,
  LOG_SOURCES,
  RESOLUTION_KINDS,
  type AttendanceFlag,
  type AttendanceStatus,
  type HolidayType,
  type LogSource,
  type ResolutionKind,
} from '@careview/shared';

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const assertEqual = <T extends true>(): T | undefined => undefined;

// Compile-time pins: the engine's copied vocabularies must equal the shared ones.
assertEqual<Equal<EngineFlag, AttendanceFlag>>();
assertEqual<Equal<EngineStatus, AttendanceStatus>>();
assertEqual<Equal<EngineResolutionKind, ResolutionKind>>();
assertEqual<Equal<EngineHolidayType, HolidayType>>();
assertEqual<Equal<EngineLogSource, LogSource>>();

describe('engine attendance vocabulary', () => {
  it('matches packages/shared (enforced at compile time by typecheck)', () => {
    expect(ATTENDANCE_FLAGS.length).toBeGreaterThan(0);
    expect(ATTENDANCE_STATUSES).toEqual(['OK', 'PENDING_REVIEW']);
    expect(RESOLUTION_KINDS.length).toBeGreaterThan(0);
    expect(HOLIDAY_TYPES.length).toBeGreaterThan(0);
    expect(LOG_SOURCES.length).toBeGreaterThan(0);
  });
});

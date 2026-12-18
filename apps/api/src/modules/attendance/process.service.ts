import { createHash } from 'node:crypto';
import { ATTENDANCE_FLAGS, type AttendanceFlag } from '@careview/shared';
import {
  addDays,
  ATTENDANCE_ENGINE_VERSION,
  attributeLogs,
  manilaToInstant,
  processDay,
  type AttendanceLog,
  type DailyAttendanceResult,
  type HolidayRef,
  type IgnoredLog,
  type ShiftInstance,
} from '@careview/payroll-engine';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { canonicalJson } from '../audit/canonical-json.ts';
import { holidaysService, policyOn, policiesService } from '../holidays/index.ts';
import type { PolicyPeriod } from '../holidays/holidays.models.ts';
import { periodsService } from '../payroll-periods/index.ts';
import {
  daysBetween,
  loadResolutionData,
  REST_SHIFT_DAY,
  resolveFromData,
  shiftKey,
  type ResolutionEmployment,
} from '../schedules/resolve-shift.ts';
import type { ComputedFrom, ProcessResult } from './attendance.models.ts';
import {
  attendanceRepository,
  PROCESSING_STATUSES,
  type AttendanceRepository,
  type EngineLogRow,
  type RecordWrite,
  type StatusRow,
} from './attendance.repository.ts';

export interface ProcessRangeInput {
  /** Omitted: every employee active for processing in the range (and anyone with a record). */
  employeeIds?: string[];
  /** `YYYY-MM-DD`, inclusive. */
  from: string;
  /** `YYYY-MM-DD`, inclusive. */
  to: string;
  /**
   * Dates of the range on which only an existing record is recomputed: a day without one gets
   * none (the neighbours of a single-day write, which must not gain a fresh NO_LOGS record).
   */
  existingOnlyDates?: string[];
}

/**
 * The range a write on one work date recomputes: attribution competes across adjacent days (an
 * overnight OUT on D may belong to D-1's shift, an override on D may move a D+1 log to D), so
 * D-1 and D+1 are recomputed too, but only where they already have a record. `to` extends the
 * range when the write itself reaches D+1 (a log on it), and then D+1 is processed in full.
 * Locked dates are skipped by `processRange` as always.
 */
export function aroundDay(employeeId: string, workDate: string, to = workDate): ProcessRangeInput {
  const before = addDays(workDate, -1);
  const after = addDays(workDate, 1);
  return {
    employeeIds: [employeeId],
    from: before,
    to: to > after ? to : after,
    existingOnlyDates: to < after ? [before, after] : [before],
  };
}

const dateRange = (from: string, to: string): string[] =>
  Array.from({ length: daysBetween(from, to) + 1 }, (_, n) => addDays(from, n));

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const covers = (r: { validFrom: string; validTo: string | null }, d: string) =>
  r.validFrom <= d && (r.validTo === null || r.validTo >= d);

function groupBy<T>(rows: readonly T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

/** F24: per employee, the dates of `[from, to]` on which their status gets a record. */
function activeDays(
  rows: readonly StatusRow[],
  from: string,
  to: string,
): Map<string, Set<string>> {
  const active = new Set<string>(PROCESSING_STATUSES);
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!active.has(r.status)) continue;
    const start = r.validFrom > from ? r.validFrom : from;
    const end = r.validTo !== null && r.validTo < to ? r.validTo : to;
    if (end < start) continue;
    let set = out.get(r.employeeId);
    if (!set) out.set(r.employeeId, (set = new Set()));
    for (const d of dateRange(start, end)) set.add(d);
  }
  return out;
}

/**
 * A stand-in for a day without a resolvable shift, used only to attribute logs: the calendar day
 * +- tolerance, losing to every workday window (as a rest day does). `processDay` still gets
 * `shift: null`, so a day with logs and no schedule is flagged NO_SCHEDULE (Decision 11).
 */
const unscheduled = (workDate: string): ShiftInstance => ({
  workDate,
  scheduleId: null,
  scheduleCode: null,
  source: 'ASSIGNMENT',
  day: REST_SHIFT_DAY,
  otEligible: true,
  ndEligible: true,
});

/** Adds a flag keeping the shared flag order. */
function withFlag(flags: readonly AttendanceFlag[], flag: AttendanceFlag): AttendanceFlag[] {
  const set = new Set([...flags, flag]);
  return ATTENDANCE_FLAGS.filter((f) => set.has(f));
}

/** Employees per processing transaction: the advisory locks are held for one chunk only. */
export const PROCESS_TX_CHUNK = 50;

const byTime = (a: AttendanceLog, b: AttendanceLog) =>
  a.at < b.at ? -1 : a.at > b.at ? 1 : a.id.localeCompare(b.id);

const toEngineLog = (l: EngineLogRow): AttendanceLog => ({
  id: l.id,
  at: l.at,
  type: l.type,
  source: l.source,
});

/** What `computeChunk` reads: one chunk of employees over `[from, to]` (plus a day each side). */
interface ChunkData {
  from: string;
  to: string;
  status: StatusRow[];
  resolution: Awaited<ReturnType<typeof loadResolutionData>>;
  holidayRows: Awaited<ReturnType<Pick<typeof holidaysService, 'forRange'>['forRange']>>;
  policyPeriods: PolicyPeriod[];
  logs: EngineLogRow[];
  resolutions: Awaited<ReturnType<AttendanceRepository['resolutions']>>;
  breaks: { employeeId: string; workDate: string; minutes: number }[];
  existing: Awaited<ReturnType<AttendanceRepository['existingRecords']>>;
  payPeriods: Awaited<ReturnType<AttendanceRepository['periods']>>;
}

interface ChunkOutcome {
  /** Days the engine computed (`hasLiveLogs`: at least one log that is not voided). */
  days: { employeeId: string; workDate: string; hasLiveLogs: boolean; write: RecordWrite }[];
  /** Days that get no record: not active, unscheduled without logs, or no policy in force. */
  skipped: {
    employeeId: string;
    workDate: string;
    reason: 'INACTIVE' | 'NO_RECORD' | 'NO_POLICY';
  }[];
  unchanged: number;
  errors: ProcessResult['errors'];
}

export interface PreviewRangeInput {
  employeeIds: string[];
  from: string;
  to: string;
  /** Logs treated as stored (ids need only be unique). */
  extraLogs?: EngineLogRow[];
  /** Stored logs treated as voided. */
  voidLogIds?: string[];
  /** Stored voided logs treated as live (a void the import would undo). */
  unvoidLogIds?: string[];
  /** Declared breaks that replace the stored ones of their day (null: no declared break). */
  declaredBreaks?: { employeeId: string; workDate: string; minutes: number | null }[];
}

/**
 * A day `previewRange` computed; `record` is null for an active day that gets no record.
 * `problem` names a day processing cannot settle: no attendance policy in force (no record), or
 * the employee's stored schedule could not be resolved (a record flagged with the error).
 */
export interface PreviewDay {
  employeeId: string;
  workDate: string;
  hasLogs: boolean;
  record: RecordWrite | null;
  problem?: 'NO_ACTIVE_POLICY' | 'SCHEDULE_INVALID';
}

export function createProcessService(
  deps: {
    repo?: AttendanceRepository;
    periods?: Pick<typeof periodsService, 'lockedDates'>;
    holidays?: Pick<typeof holidaysService, 'forRange'>;
    policies?: Pick<typeof policiesService, 'forRange'>;
    /** Test seam: runs inside the chunk transaction, after every read and before computing. */
    afterRead?: (employeeIds: string[]) => Promise<void>;
  } = {},
) {
  const repo = deps.repo ?? attendanceRepository;
  const periods = deps.periods ?? periodsService;
  const holidays = deps.holidays ?? holidaysService;
  const policies = deps.policies ?? policiesService;
  const afterRead = deps.afterRead;

  /**
   * Attributes an employee's logs to work dates. `attributeLogs` takes one policy (tolerance and
   * OT tail), so every log is resolved exactly once, with the policy version in force on the log's
   * own Manila calendar date: no log is counted on two dates or lost at a version boundary. The
   * day it lands on is then processed with that day's version. Limitation: near a version
   * boundary, a log's window size comes from its calendar date's version, not from the version of
   * the shift it is tested against (a log within tolerance/OT tail of a boundary). A calendar date
   * with no version at all (a data gap) uses the first version touching the range.
   */
  function attribute(
    logs: AttendanceLog[],
    shifts: ShiftInstance[],
    periodsInForce: readonly PolicyPeriod[],
  ): { byDate: Map<string, AttendanceLog[]>; stray: AttendanceLog[]; contested: Set<string> } {
    const byDate = new Map<string, AttendanceLog[]>();
    const stray: AttendanceLog[] = [];
    const contested = new Set<string>();
    const fallback = periodsInForce[0]?.policy;
    if (logs.length === 0 || !fallback) return { byDate, stray, contested };
    const policyOfLog = (l: AttendanceLog) =>
      policyOn(periodsInForce, l.at.slice(0, 10)) ?? fallback;
    for (const group of groupBy(logs, (l) => String(policyOfLog(l).version)).values()) {
      const r = attributeLogs(group, shifts, policyOfLog(group[0]!));
      for (const [date, list] of r.byDate) {
        const into = byDate.get(date);
        if (into) into.push(...list);
        else byDate.set(date, [...list]);
      }
      stray.push(...r.stray);
      for (const id of r.contested) contested.add(id);
    }
    for (const list of byDate.values()) list.sort(byTime);
    stray.sort(byTime);
    return { byDate, stray, contested };
  }

  /**
   * THE single entry point that computes and writes daily records: the processing job, the
   * synchronous recompute after a manual entry, and later resolutions, voids and corrections all
   * call it. Employees are processed in chunks of {@link PROCESS_TX_CHUNK}, one transaction per
   * chunk (or all inside `t` when given). Each chunk first takes a transaction-scoped advisory
   * lock per employee (sorted ids), then reads logs, voids, resolutions, declared breaks, locked
   * dates and existing records, computes and writes, so two runs for one employee serialise and
   * the later one always reads what the earlier one committed (no stale overwrite).
   *
   * Rules: dates in an APPROVED period are skipped (never written); approved records are never
   * rewritten; a record whose input hash (engine version included) is unchanged is not
   * rewritten; a day that no longer qualifies (employee not active for processing, or
   * unscheduled with no logs) loses its unapproved record. One employee's malformed schedule is
   * reported in `errors` and never fails the batch. Queries per chunk are a fixed number,
   * whatever the chunk's size.
   *
   * Locked dates are read with the locking form (FOR SHARE on the overlapping payroll periods,
   * after the advisory locks), so a period approval waits for a running chunk and a chunk that
   * starts after it sees the period APPROVED. A caller passing `t` must already hold the
   * employees' advisory locks (lock order: employee locks, then periods).
   */
  async function processRange(input: ProcessRangeInput, t?: Transaction): Promise<ProcessResult> {
    const { from, to } = input;
    const result: ProcessResult = {
      employees: 0,
      written: 0,
      unchanged: 0,
      removed: 0,
      lockedDates: [],
      errors: [],
    };
    if (to < from) return result;

    // Early exit only; each chunk re-reads the locked dates under its own locks.
    const lockedUpFront = await periods.lockedDates(from, to, t);
    result.lockedDates = [...lockedUpFront].sort();
    if (dateRange(from, to).every((d) => lockedUpFront.has(d))) return result;

    const ids = input.employeeIds
      ? [...new Set(input.employeeIds.map((id) => id.toLowerCase()))].sort()
      : await repo.employeesForRange(from, to, t);
    result.employees = ids.length;

    for (let i = 0; i < ids.length; i += PROCESS_TX_CHUNK) {
      const chunk = ids.slice(i, i + PROCESS_TX_CHUNK);
      const run = (tx: Transaction) =>
        processChunk(chunk, from, to, new Set(input.existingOnlyDates), tx, result);
      if (t) await run(t);
      else await sequelize.transaction(run);
    }
    return result;
  }

  /**
   * How many days `processRange` would write or remove for `[from, to]` right now, and the
   * per-employee problems it would report (`NO_ACTIVE_POLICY`: days that get no record at all),
   * computed in `t` and written nowhere. It takes no employee advisory locks: the period approval calls it while
   * holding its period FOR UPDATE, when no writer of those dates can be running (each takes FOR
   * SHARE first), to prove every record is current before approving.
   */
  async function pendingChanges(
    input: ProcessRangeInput,
    t: Transaction,
  ): Promise<{ changes: number; errors: ProcessResult['errors'] }> {
    const { from, to } = input;
    const none = { changes: 0, errors: [] };
    if (to < from) return none;
    const locked = await periods.lockedDates(from, to, t);
    const dates = dateRange(from, to).filter((d) => !locked.has(d));
    if (dates.length === 0) return none;
    const ids = input.employeeIds
      ? [...new Set(input.employeeIds.map((id) => id.toLowerCase()))].sort()
      : await repo.employeesForRange(from, to, t);
    let changes = 0;
    const errors: ProcessResult['errors'] = [];
    for (let i = 0; i < ids.length; i += PROCESS_TX_CHUNK) {
      const chunk = ids.slice(i, i + PROCESS_TX_CHUNK);
      const data = await loadChunk(chunk, from, to, t);
      const out = computeChunk(data, chunk, dates, true);
      changes += out.days.length + removalsOf(data, out).length;
      errors.push(...out.errors);
    }
    return { changes, errors };
  }

  /** Existing records of days that no longer qualify (a missing policy never removes one). */
  function removalsOf(data: ChunkData, out: ChunkOutcome) {
    const existingKeys = new Set(data.existing.map((r) => shiftKey(r.employeeId, r.workDate)));
    return out.skipped
      .filter(
        (s) => s.reason !== 'NO_POLICY' && existingKeys.has(shiftKey(s.employeeId, s.workDate)),
      )
      .map(({ employeeId, workDate }) => ({ employeeId, workDate }));
  }

  async function processChunk(
    ids: string[],
    from: string,
    to: string,
    existingOnly: ReadonlySet<string>,
    t: Transaction,
    result: ProcessResult,
  ): Promise<void> {
    await repo.lockEmployees(ids, t);
    const locked = await periods.lockedDates(from, to, t);
    result.lockedDates = [...new Set([...result.lockedDates, ...locked])].sort();
    const dates = dateRange(from, to).filter((d) => !locked.has(d));
    if (dates.length === 0) return;

    const data = await loadChunk(ids, from, to, t);
    await afterRead?.(ids);

    const out = computeChunk(data, ids, dates, true, existingOnly);
    result.errors.push(...out.errors);
    result.unchanged += out.unchanged;
    result.removed += await repo.deleteRecords(removalsOf(data, out), t);
    result.written += await repo.upsertRecords(
      out.days.map((d) => d.write),
      t,
    );
  }

  /** Everything the engine needs for `ids` over `[from, to]`, a fixed number of queries. */
  async function loadChunk(
    ids: string[],
    from: string,
    to: string,
    t?: Transaction,
  ): Promise<ChunkData> {
    // Neighbouring days compete for logs near the range edges (an overnight OUT, an early IN).
    const extFrom = addDays(from, -1);
    const extTo = addDays(to, 1);
    const status = await repo.statusRows(ids, from, to, t);
    const resolution = await loadResolutionData(ids, extFrom, extTo, t);
    const branchIds = [...new Set(resolution.employment.map((e) => e.branchId))];
    const holidayRows = await holidays.forRange(from, to, branchIds);
    const policyPeriods = await policies.forRange(extFrom, extTo);
    const logs = await repo.logs(
      ids,
      manilaToInstant(`${extFrom}T00:00:00`),
      manilaToInstant(`${addDays(extTo, 1)}T00:00:00`),
      t,
    );
    const resolutions = await repo.resolutions(ids, from, to, t);
    const breaks = await repo.declaredBreaks(ids, from, to, t);
    const existing = await repo.existingRecords(ids, from, to, t);
    const payPeriods = await repo.periods(from, to, t);
    return {
      from,
      to,
      status,
      resolution,
      holidayRows,
      policyPeriods,
      logs,
      resolutions,
      breaks,
      existing,
      payPeriods,
    };
  }

  /**
   * Pure: runs the engine for every (employee, date) of `dates` on loaded data and writes
   * nothing. With `respectExisting`, approved records are left alone and a record whose input
   * hash is unchanged is counted as unchanged instead of recomputed (the processing path); the
   * preview passes false to get every day.
   */
  function computeChunk(
    data: ChunkData,
    ids: string[],
    dates: string[],
    respectExisting: boolean,
    existingOnly: ReadonlySet<string> = new Set(),
  ): ChunkOutcome {
    const out: ChunkOutcome = { days: [], skipped: [], unchanged: 0, errors: [] };
    const extDates = dateRange(addDays(data.from, -1), addDays(data.to, 1));
    const { resolution, policyPeriods } = data;
    const active = activeDays(data.status, data.from, data.to);
    const logsByEmployee = groupBy(data.logs, (l) => l.employeeId);
    const employmentByEmployee = groupBy(resolution.employment, (e) => e.employeeId);
    const holidaysByDate = groupBy(data.holidayRows, (h) => h.date);
    const resolutionByKey = new Map(
      data.resolutions.map((r) => [shiftKey(r.employeeId, r.workDate), r]),
    );
    const breakByKey = new Map(
      data.breaks.map((b) => [shiftKey(b.employeeId, b.workDate), b.minutes]),
    );
    const existingByKey = new Map(
      data.existing.map((r) => [shiftKey(r.employeeId, r.workDate), r]),
    );
    const periodOn = (d: string) =>
      data.payPeriods.find((p) => p.startDate <= d && p.endDate >= d)?.id ?? null;

    for (const employeeId of ids) {
      let shifts: Map<string, ShiftInstance>;
      let scheduleError: string | undefined;
      try {
        shifts = resolveFromData(resolution, [employeeId], extDates[0]!, extDates.at(-1)!);
      } catch (err) {
        // Only stored data that broke the "every day key listed" invariant gets here.
        scheduleError = 'SCHEDULE_INVALID';
        shifts = new Map();
        out.errors.push({
          employeeId,
          code: scheduleError,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      const employeeLogs = logsByEmployee.get(employeeId) ?? [];
      const voided = new Set(employeeLogs.filter((l) => l.voided).map((l) => l.id));
      const storedUs = new Map(employeeLogs.map((l) => [l.id, l.storedUs]));
      const { byDate, stray, contested } = attribute(
        employeeLogs.map(toEngineLog),
        extDates.map((d) => shifts.get(shiftKey(employeeId, d)) ?? unscheduled(d)),
        policyPeriods,
      );
      const employment = employmentByEmployee.get(employeeId) ?? [];
      let policyMissing = false;

      for (const workDate of dates) {
        const key = shiftKey(employeeId, workDate);
        if (existingOnly.has(workDate) && !existingByKey.has(key)) continue;
        const before = respectExisting ? existingByKey.get(key) : undefined;
        if (before?.approved) continue;
        if (!active.get(employeeId)?.has(workDate)) {
          out.skipped.push({ employeeId, workDate, reason: 'INACTIVE' });
          continue;
        }
        const policy = policyOn(policyPeriods, workDate);
        if (!policy) {
          if (!policyMissing) {
            out.errors.push({
              employeeId,
              code: 'NO_ACTIVE_POLICY',
              message: `No active attendance policy covers ${workDate}`,
            });
          }
          policyMissing = true;
          out.skipped.push({ employeeId, workDate, reason: 'NO_POLICY' });
          continue;
        }

        const shift = shifts.get(key) ?? null;
        const dayLogs = byDate.get(workDate) ?? [];
        const dayStray = stray.filter((l) => l.at.slice(0, 10) === workDate);
        const liveStray = dayStray.filter((l) => !voided.has(l.id));
        const dayResolution = resolutionByKey.get(key) ?? null;
        const hasLiveLogs = dayLogs.some((l) => !voided.has(l.id)) || liveStray.length > 0;
        // Decision 11: an unscheduled day without logs gets no record.
        if (shift === null && !scheduleError && !hasLiveLogs && !dayResolution) {
          out.skipped.push({ employeeId, workDate, reason: 'NO_RECORD' });
          continue;
        }

        const branchId = employment.find((e: ResolutionEmployment) =>
          covers(e, workDate),
        )?.branchId;
        const dayHolidays: HolidayRef[] = (holidaysByDate.get(workDate) ?? [])
          .filter((h) => h.branchId === null || h.branchId === branchId)
          .map((h) => ({ id: h.id, type: h.holidayType }));
        const declared = breakByKey.get(key) ?? null;
        const voidedIds = [...dayLogs, ...dayStray]
          .filter((l) => voided.has(l.id))
          .map((l) => l.id);
        // Contested depends on the neighbouring day's shift too, so it is part of the hash.
        const contestedIds = dayLogs.filter((l) => contested.has(l.id)).map((l) => l.id);
        // Logs stored after the day's resolution (a preview log is not stored yet): new evidence.
        const afterResolution = dayResolution
          ? dayLogs
              .filter((l) => (storedUs.get(l.id) ?? Infinity) > dayResolution.storedUs)
              .map((l) => l.id)
          : [];
        const payrollPeriodId = periodOn(workDate);

        const inputHash = sha256(
          canonicalJson({
            shift,
            logs: dayLogs,
            stray: dayStray.map((l) => l.id),
            voided: voidedIds.sort(),
            contested: contestedIds,
            afterResolution,
            holidays: dayHolidays,
            declared,
            resolution: dayResolution && { id: dayResolution.id, kind: dayResolution.kind },
            policy,
            scheduleError: scheduleError ?? null,
            payrollPeriodId,
            engine: ATTENDANCE_ENGINE_VERSION,
          }),
        );
        if (before && before.inputHash === inputHash) {
          out.unchanged += 1;
          continue;
        }

        const r = processDay({
          workDate,
          shift,
          logs: dayLogs,
          strayLogs: liveStray,
          contestedLogIds: contestedIds,
          logIdsAfterResolution: afterResolution,
          voidedLogIds: voidedIds,
          holidays: dayHolidays,
          declaredBreakMinutes: declared,
          leave: null,
          approvedOt: null,
          resolution: dayResolution && { kind: dayResolution.kind, reason: dayResolution.reason },
          policy,
        });
        const ignored: IgnoredLog[] = [
          ...r.ignoredLogs,
          ...dayStray.map((l) => ({
            logId: l.id,
            reason: voided.has(l.id) ? ('VOIDED' as const) : ('OUTSIDE_WINDOW' as const),
          })),
        ];
        const computedFrom: ComputedFrom = {
          logIds: r.usedLogIds,
          ignored,
          policyVersion: r.policyVersion,
          resolutionId: dayResolution?.id ?? null,
          inputHash,
          ...(scheduleError && { error: scheduleError }),
        };
        const write = toWrite(
          employeeId,
          workDate,
          shift,
          r,
          computedFrom,
          payrollPeriodId,
          scheduleError,
        );
        out.days.push({ employeeId, workDate, hasLiveLogs, write });
      }
    }
    return out;
  }

  /**
   * The records `processRange` would compute for `[from, to]` if `extraLogs` were stored,
   * `voidLogIds` voided and `declaredBreaks` declared, without writing or locking anything (the
   * DTR import preview). Locked dates and approved records are computed like any other day.
   * Days on which an employee is not active for processing are absent; an active day that would
   * get no record (unscheduled, no logs) is `record: null`, and so is one with no policy in force
   * (`problem` set).
   */
  async function previewRange(input: PreviewRangeInput): Promise<PreviewDay[]> {
    const { from, to } = input;
    if (to < from) return [];
    const ids = [...new Set(input.employeeIds.map((id) => id.toLowerCase()))].sort();
    const dates = dateRange(from, to);
    const voids = new Set(input.voidLogIds ?? []);
    const unvoids = new Set(input.unvoidLogIds ?? []);
    const days: PreviewDay[] = [];
    for (let i = 0; i < ids.length; i += PROCESS_TX_CHUNK) {
      const chunk = ids.slice(i, i + PROCESS_TX_CHUNK);
      const inChunk = new Set(chunk);
      const data = await loadChunk(chunk, from, to);
      data.logs = [
        ...data.logs.map((l) =>
          voids.has(l.id)
            ? { ...l, voided: true }
            : unvoids.has(l.id)
              ? { ...l, voided: false }
              : l,
        ),
        ...(input.extraLogs ?? []).filter((l) => inChunk.has(l.employeeId)),
      ];
      const declared = (input.declaredBreaks ?? []).filter((b) => inChunk.has(b.employeeId));
      const replaced = new Set(declared.map((b) => shiftKey(b.employeeId, b.workDate)));
      data.breaks = [
        ...data.breaks.filter((b) => !replaced.has(shiftKey(b.employeeId, b.workDate))),
        ...declared.flatMap((b) => (b.minutes === null ? [] : [{ ...b, minutes: b.minutes }])),
      ];
      const out = computeChunk(data, chunk, dates, false);
      const scheduleInvalid = new Set(
        out.errors.filter((e) => e.code === 'SCHEDULE_INVALID').map((e) => e.employeeId),
      );
      for (const d of out.days) {
        days.push({
          employeeId: d.employeeId,
          workDate: d.workDate,
          hasLogs: d.hasLiveLogs,
          record: d.write,
          ...(scheduleInvalid.has(d.employeeId) && { problem: 'SCHEDULE_INVALID' as const }),
        });
      }
      for (const s of out.skipped) {
        if (s.reason === 'INACTIVE') continue;
        days.push({
          employeeId: s.employeeId,
          workDate: s.workDate,
          hasLogs: false,
          record: null,
          ...(s.reason === 'NO_POLICY' && { problem: 'NO_ACTIVE_POLICY' as const }),
        });
      }
    }
    return days;
  }

  return { processRange, pendingChanges, previewRange };
}

function toWrite(
  employeeId: string,
  workDate: string,
  shift: ShiftInstance | null,
  r: DailyAttendanceResult,
  computedFrom: ComputedFrom,
  payrollPeriodId: string | null,
  scheduleError: string | undefined,
): RecordWrite {
  // A malformed schedule: whatever the logs say, the day needs a person to look at it.
  const flags = scheduleError ? withFlag(r.flags, 'NO_SCHEDULE') : r.flags;
  return {
    employee_id: employeeId,
    work_date: workDate,
    shift_snapshot: shift,
    first_in: r.firstIn && manilaToInstant(r.firstIn),
    last_out: r.lastOut && manilaToInstant(r.lastOut),
    worked_min: r.workedMin,
    regular_min: r.regularMin,
    late_min: r.lateMin,
    undertime_min: r.undertimeMin,
    break_min: r.breakMin,
    ot_candidate_min: r.otCandidateMin,
    ot_approved_min: r.otApprovedMin,
    nd_min: r.ndMin,
    nd_ot_min: r.ndOtMin,
    rest_day: r.restDay,
    holiday_ids: r.holidayIds,
    flags,
    status: scheduleError ? 'PENDING_REVIEW' : r.status,
    computed_from: computedFrom,
    payroll_period_id: payrollPeriodId,
  };
}

export type ProcessService = ReturnType<typeof createProcessService>;
export const processService = createProcessService();

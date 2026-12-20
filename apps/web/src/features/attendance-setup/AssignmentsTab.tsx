import { SCHEDULE_TARGET_TYPES, type ScheduleTargetType } from '@careview/shared';
import {
  createScheduleAssignmentSchema,
  updateScheduleAssignmentSchema,
} from '@careview/validation';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePermission } from '@/features/auth/api';
import { useEmployee } from '@/features/employees/api';
import { useOrgList } from '@/features/org/api';
import { formatDate } from '@/lib/format';
import { toApiError } from '@/services/http';
import {
  useAssignments,
  useCreateAssignment,
  useDeleteAssignment,
  useSchedules,
  useUpdateAssignment,
  type ScheduleAssignment,
} from './api';
import {
  ConfirmDialog,
  describeError,
  EmployeePicker,
  Field,
  fieldErrorsFrom,
  requiredMessage,
} from './shared';

const TARGET_LABELS: Record<ScheduleTargetType, string> = {
  EMPLOYEE: 'Employee',
  DEPARTMENT: 'Department',
  BRANCH: 'Branch',
};

/** The display name of an assignment's target (departments and branches come from the org lists). */
function useTargetName(type: ScheduleTargetType, id: string): string {
  const departments = useOrgList('departments', { includeArchived: true });
  const branches = useOrgList('branches', { includeArchived: true });
  const employee = useEmployee(type === 'EMPLOYEE' ? id : undefined);
  if (type === 'EMPLOYEE') {
    const e = employee.data;
    return e ? `${e.employeeNo} ${e.lastName}, ${e.firstName}` : 'Employee';
  }
  const list = type === 'DEPARTMENT' ? departments.data : branches.data;
  return list?.find((r) => r.id === id)?.name ?? '…';
}

function AssignmentRow({
  assignment: a,
  canManage,
  onEdit,
  onRemove,
}: {
  assignment: ScheduleAssignment;
  canManage: boolean;
  onEdit: (a: ScheduleAssignment, targetName: string) => void;
  onRemove: (a: ScheduleAssignment, targetName: string) => void;
}) {
  const targetName = useTargetName(a.targetType, a.targetId);
  return (
    <TableRow>
      <TableCell className="font-medium">{targetName}</TableCell>
      <TableCell className="text-text-muted">{TARGET_LABELS[a.targetType]}</TableCell>
      <TableCell className="mono">{a.scheduleCode}</TableCell>
      <TableCell>{formatDate(a.validFrom)}</TableCell>
      <TableCell>{a.validTo ? formatDate(a.validTo) : 'Open-ended'}</TableCell>
      <TableCell>{a.rotationAnchorDate ? formatDate(a.rotationAnchorDate) : null}</TableCell>
      {canManage ? (
        <TableCell className="w-24 text-right">
          <div className="flex justify-end gap-1">
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Edit assignment of ${targetName}`}
              onClick={() => onEdit(a, targetName)}
            >
              <Pencil aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Remove assignment of ${targetName}`}
              onClick={() => onRemove(a, targetName)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        </TableCell>
      ) : null}
    </TableRow>
  );
}

function CreateForm({ onClose }: { onClose: () => void }) {
  const create = useCreateAssignment();
  const schedules = useSchedules(true);
  const departments = useOrgList('departments');
  const branches = useOrgList('branches');
  const [targetType, setTargetType] = useState<ScheduleTargetType>('EMPLOYEE');
  const [targetId, setTargetId] = useState('');
  const [scheduleId, setScheduleId] = useState('');
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [anchor, setAnchor] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);

  const chosen = schedules.data?.find((s) => s.id === scheduleId);
  const rotating = chosen?.shiftType === 'ROTATING';

  async function submit() {
    setServerError(null);
    const checks: Record<string, string> = {};
    if (!targetId)
      checks.targetId = `Choose ${targetType === 'EMPLOYEE' ? 'an employee' : `a ${TARGET_LABELS[targetType].toLowerCase()}`}.`;
    if (!scheduleId) checks.scheduleId = 'Choose a schedule.';
    if (!validFrom) checks.validFrom = 'Enter a valid from date.';
    if (rotating && !anchor) checks.rotationAnchorDate = 'Enter the rotation anchor date.';
    const body = {
      targetType,
      targetId,
      scheduleId,
      validFrom,
      ...(validTo ? { validTo } : {}),
      ...(rotating && anchor ? { rotationAnchorDate: anchor } : {}),
    };
    const parsed = createScheduleAssignmentSchema.safeParse(body);
    const found = parsed.success ? {} : fieldErrorsFrom(parsed.error.issues);
    const merged = { ...found, ...checks };
    if (Object.keys(merged).length > 0) {
      setErrors(merged);
      return;
    }
    setErrors({});
    try {
      await create.mutateAsync(body as Parameters<typeof create.mutateAsync>[0]);
      toast.success('Schedule assigned');
      onClose();
    } catch (e) {
      setServerError(describeError(e));
    }
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>New assignment</DialogTitle>
        <DialogDescription>
          An employee's own assignment wins over their department's, which wins over their branch's.
        </DialogDescription>
      </DialogHeader>
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      <Field label="Target type" htmlFor="assign-type">
        <NativeSelect
          id="assign-type"
          value={targetType}
          onChange={(e) => {
            setTargetType(e.target.value as ScheduleTargetType);
            setTargetId('');
          }}
        >
          {SCHEDULE_TARGET_TYPES.map((t) => (
            <option key={t} value={t}>
              {TARGET_LABELS[t]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {targetType === 'EMPLOYEE' ? (
        <Field label="Employee" htmlFor="assign-employee" error={errors.targetId}>
          <EmployeePicker
            id="assign-employee"
            value={targetId}
            onChange={setTargetId}
            error={errors.targetId}
          />
        </Field>
      ) : (
        <Field label={TARGET_LABELS[targetType]} htmlFor="assign-target" error={errors.targetId}>
          <NativeSelect
            id="assign-target"
            value={targetId}
            aria-invalid={errors.targetId ? true : undefined}
            onChange={(e) => setTargetId(e.target.value)}
          >
            <option value="">Select a {TARGET_LABELS[targetType].toLowerCase()}</option>
            {(targetType === 'DEPARTMENT' ? departments.data : branches.data)?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
      )}
      <Field label="Schedule" htmlFor="assign-schedule" error={errors.scheduleId}>
        <NativeSelect
          id="assign-schedule"
          value={scheduleId}
          aria-invalid={errors.scheduleId ? true : undefined}
          onChange={(e) => setScheduleId(e.target.value)}
        >
          <option value="">Select a schedule</option>
          {schedules.data?.map((s) => (
            <option key={s.id} value={s.id}>
              {s.code} - {s.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Valid from" htmlFor="assign-from" error={errors.validFrom}>
          <Input
            id="assign-from"
            type="date"
            aria-invalid={errors.validFrom ? true : undefined}
            value={validFrom}
            onChange={(e) => setValidFrom(e.target.value)}
          />
        </Field>
        <Field
          label="Valid to"
          htmlFor="assign-to"
          error={errors.validTo}
          hint="Leave empty for open-ended."
        >
          <Input
            id="assign-to"
            type="date"
            aria-invalid={errors.validTo ? true : undefined}
            value={validTo}
            onChange={(e) => setValidTo(e.target.value)}
          />
        </Field>
      </div>
      {rotating ? (
        <Field
          label="Rotation anchor date"
          htmlFor="assign-anchor"
          error={errors.rotationAnchorDate}
          hint="The date that falls on day 1 of the rotation."
        >
          <Input
            id="assign-anchor"
            type="date"
            aria-invalid={errors.rotationAnchorDate ? true : undefined}
            value={anchor}
            onChange={(e) => setAnchor(e.target.value)}
          />
        </Field>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={create.isPending}>
          Assign schedule
        </Button>
      </DialogFooter>
    </form>
  );
}

function EditForm({
  assignment: a,
  targetName,
  onClose,
}: {
  assignment: ScheduleAssignment;
  targetName: string;
  onClose: () => void;
}) {
  const update = useUpdateAssignment();
  const [validFrom, setValidFrom] = useState(a.validFrom);
  const [validTo, setValidTo] = useState(a.validTo ?? '');
  const [anchor, setAnchor] = useState(a.rotationAnchorDate ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  async function submit() {
    setServerError(null);
    setNotice(null);
    const changes = {
      ...(validFrom !== a.validFrom ? { validFrom } : {}),
      ...(validTo !== (a.validTo ?? '') ? { validTo: validTo || null } : {}),
      ...(anchor !== (a.rotationAnchorDate ?? '') ? { rotationAnchorDate: anchor || null } : {}),
    };
    if (Object.keys(changes).length === 0) {
      setNotice('No changes to save.');
      return;
    }
    const body = { ...changes, version: a.version };
    const parsed = updateScheduleAssignmentSchema.safeParse(body);
    const issues = parsed.success ? {} : fieldErrorsFrom(parsed.error.issues);
    const merged: Record<string, string> = { ...issues };
    if (!validFrom) merged.validFrom = requiredMessage('a valid from date');
    if (Object.keys(merged).length > 0) {
      setErrors(merged);
      return;
    }
    // The API also compares validTo with the stored validFrom; a bad pair is caught by the schema only when both are sent.
    if (validTo && validTo < validFrom) {
      setErrors({ validTo: 'validTo must not be before validFrom' });
      return;
    }
    setErrors({});
    try {
      await update.mutateAsync({ id: a.id, ...body });
      toast.success('Assignment saved');
      onClose();
    } catch (e) {
      setServerError(describeError(e));
    }
  }

  const conflict = toApiError(update.error).code === 'VERSION_CONFLICT';

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>Edit assignment</DialogTitle>
        <DialogDescription>
          {targetName} on {a.scheduleCode}. To end it, set a valid to date. The schedule itself
          cannot change here.
        </DialogDescription>
      </DialogHeader>
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      {notice ? (
        <p role="status" className="text-[13px] text-text-muted">
          {notice}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Valid from" htmlFor="edit-assign-from" error={errors.validFrom}>
          <Input
            id="edit-assign-from"
            type="date"
            aria-invalid={errors.validFrom ? true : undefined}
            value={validFrom}
            onChange={(e) => setValidFrom(e.target.value)}
          />
        </Field>
        <Field label="Valid to" htmlFor="edit-assign-to" error={errors.validTo}>
          <Input
            id="edit-assign-to"
            type="date"
            aria-invalid={errors.validTo ? true : undefined}
            value={validTo}
            onChange={(e) => setValidTo(e.target.value)}
          />
        </Field>
      </div>
      {a.rotationAnchorDate ? (
        <Field
          label="Rotation anchor date"
          htmlFor="edit-assign-anchor"
          error={errors.rotationAnchorDate}
        >
          <Input
            id="edit-assign-anchor"
            type="date"
            value={anchor}
            onChange={(e) => setAnchor(e.target.value)}
          />
        </Field>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {conflict ? 'Close and reload' : 'Cancel'}
        </Button>
        <Button type="submit" disabled={update.isPending || conflict}>
          Save changes
        </Button>
      </DialogFooter>
    </form>
  );
}

export function AssignmentsTab() {
  const canManage = usePermission('schedule:manage');
  const list = useAssignments();
  const remove = useDeleteAssignment();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<{ a: ScheduleAssignment; targetName: string } | null>(
    null,
  );
  const [removing, setRemoving] = useState<{ a: ScheduleAssignment; targetName: string } | null>(
    null,
  );
  const assignments = list.data ?? [];

  return (
    <>
      {canManage ? (
        <div className="mb-4 flex">
          <Button className="ml-auto" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" /> New assignment
          </Button>
        </div>
      ) : null}

      {list.isPending ? (
        <InlineLoader label="Loading assignments" />
      ) : list.isError ? (
        <FormAlert>{toApiError(list.error).message}</FormAlert>
      ) : assignments.length === 0 ? (
        <EmptyState
          title="No assignments yet"
          description="Assign a schedule to an employee, a department or a branch."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Target</TableHead>
                <TableHead scope="col">Kind</TableHead>
                <TableHead scope="col">Schedule</TableHead>
                <TableHead scope="col">From</TableHead>
                <TableHead scope="col">To</TableHead>
                <TableHead scope="col">Rotation anchor</TableHead>
                {canManage ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {assignments.map((a) => (
                <AssignmentRow
                  key={a.id}
                  assignment={a}
                  canManage={canManage}
                  onEdit={(assignment, targetName) => setEditing({ a: assignment, targetName })}
                  onRemove={(assignment, targetName) => setRemoving({ a: assignment, targetName })}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-lg">
          {creating ? <CreateForm onClose={() => setCreating(false)} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={!!editing} onOpenChange={(open) => (open ? undefined : setEditing(null))}>
        <DialogContent className="sm:max-w-lg">
          {editing ? (
            <EditForm
              key={`${editing.a.id}@${editing.a.version}`}
              assignment={editing.a}
              targetName={editing.targetName}
              onClose={() => setEditing(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title="Remove assignment"
        confirmLabel="Remove assignment"
        destructive
        description={
          removing
            ? `${removing.targetName} will no longer follow ${removing.a.scheduleCode} from ${formatDate(removing.a.validFrom)}.`
            : ''
        }
        onConfirm={async () => {
          if (!removing) return;
          await remove.mutateAsync(removing.a.id);
          toast.success('Assignment removed');
        }}
      />
    </>
  );
}

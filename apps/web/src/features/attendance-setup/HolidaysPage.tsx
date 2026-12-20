import { HOLIDAY_TYPES, type HolidayType } from '@careview/shared';
import { createHolidaySchema, holidayShapeIssues, updateHolidaySchema } from '@careview/validation';
import { ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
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
import { useOrgList } from '@/features/org/api';
import { formatDate, todayManila } from '@/lib/format';
import { toApiError } from '@/services/http';
import {
  useCreateHoliday,
  useDeleteHoliday,
  useHolidays,
  useUpdateHoliday,
  type Holiday,
} from './api';
import {
  ConfirmDialog,
  describeError,
  Field,
  fieldErrorsFrom,
  HOLIDAY_TYPE_LABELS,
  HolidayTypeBadge,
  requiredMessage,
} from './shared';

const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

function HolidayForm({ holiday, onClose }: { holiday: Holiday | null; onClose: () => void }) {
  const create = useCreateHoliday();
  const update = useUpdateHoliday();
  const branches = useOrgList('branches');
  const editing = holiday !== null;
  const [date, setDate] = useState(holiday?.date ?? '');
  const [name, setName] = useState(holiday?.name ?? '');
  const [type, setType] = useState<HolidayType>(holiday?.holidayType ?? 'REGULAR');
  const [branchId, setBranchId] = useState(holiday?.branchId ?? '');
  const [source, setSource] = useState(holiday?.sourceReference ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const mutation = editing ? update : create;

  async function submit() {
    setServerError(null);
    setNotice(null);
    const checks: Record<string, string> = {};
    if (!date) checks.date = requiredMessage('a date');
    if (name.trim() === '') checks.name = requiredMessage('a name');
    const local = type === 'LOCAL';
    const next = {
      branchId: local && branchId ? branchId : null,
      sourceReference: source.trim() === '' ? null : source.trim(),
    };
    for (const issue of holidayShapeIssues({ holidayType: type, ...next })) {
      checks[issue.path] = issue.message;
    }
    let body: Record<string, unknown>;
    if (holiday) {
      body = {
        ...(date !== holiday.date ? { date } : {}),
        ...(name.trim() !== holiday.name ? { name: name.trim() } : {}),
        ...(next.branchId !== holiday.branchId ? { branchId: next.branchId } : {}),
        ...(next.sourceReference !== holiday.sourceReference
          ? { sourceReference: next.sourceReference }
          : {}),
      };
      if (Object.keys(body).length === 0 && Object.keys(checks).length === 0) {
        setNotice('No changes to save.');
        return;
      }
      body.version = holiday.version;
    } else {
      body = {
        date,
        name,
        holidayType: type,
        ...(next.branchId ? { branchId: next.branchId } : {}),
        ...(next.sourceReference ? { sourceReference: next.sourceReference } : {}),
      };
    }
    const parsed = holiday
      ? updateHolidaySchema.safeParse(body)
      : createHolidaySchema.safeParse(body);
    const found = parsed.success ? {} : fieldErrorsFrom(parsed.error.issues);
    const merged = { ...found, ...checks };
    if (Object.keys(merged).length > 0) {
      setErrors(merged);
      return;
    }
    setErrors({});
    try {
      if (holiday) {
        await update.mutateAsync({ id: holiday.id, ...(body as { version: number }) });
      } else {
        await create.mutateAsync(body as Parameters<typeof create.mutateAsync>[0]);
      }
      toast.success(holiday ? 'Holiday saved' : 'Holiday added');
      onClose();
    } catch (e) {
      setServerError(describeError(e));
    }
  }

  const conflict = toApiError(mutation.error).code === 'VERSION_CONFLICT';
  const national =
    type === 'REGULAR' || type === 'SPECIAL_NON_WORKING' || type === 'SPECIAL_WORKING';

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
        <DialogTitle>{holiday ? `Edit ${holiday.name}` : 'Add holiday'}</DialogTitle>
        <DialogDescription>
          {holiday
            ? 'The type cannot change. To change it, delete the holiday and add it again.'
            : 'National holidays need the proclamation reference they were taken from.'}
        </DialogDescription>
      </DialogHeader>
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      {notice ? (
        <p role="status" className="text-[13px] text-text-muted">
          {notice}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Date" htmlFor="holiday-date" error={errors.date}>
          <Input
            id="holiday-date"
            type="date"
            aria-invalid={errors.date ? true : undefined}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </Field>
        <Field label="Type" htmlFor="holiday-type">
          <NativeSelect
            id="holiday-type"
            value={type}
            disabled={editing}
            onChange={(e) => setType(e.target.value as HolidayType)}
          >
            {HOLIDAY_TYPES.map((t) => (
              <option key={t} value={t}>
                {HOLIDAY_TYPE_LABELS[t]}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>
      <Field label="Name" htmlFor="holiday-name" error={errors.name}>
        <Input
          id="holiday-name"
          autoComplete="off"
          maxLength={200}
          aria-invalid={errors.name ? true : undefined}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      {type === 'LOCAL' ? (
        <Field label="Branch" htmlFor="holiday-branch" error={errors.branchId}>
          <NativeSelect
            id="holiday-branch"
            value={branchId}
            aria-invalid={errors.branchId ? true : undefined}
            onChange={(e) => setBranchId(e.target.value)}
          >
            <option value="">Select a branch</option>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
      ) : null}
      <Field
        label="Source reference"
        htmlFor="holiday-source"
        error={errors.sourceReference}
        hint={
          national ? 'Required: the proclamation or issuance this date comes from.' : 'Optional.'
        }
      >
        <Input
          id="holiday-source"
          autoComplete="off"
          maxLength={500}
          aria-invalid={errors.sourceReference ? true : undefined}
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {conflict ? 'Close and reload' : 'Cancel'}
        </Button>
        <Button type="submit" disabled={mutation.isPending || conflict}>
          {holiday ? 'Save changes' : 'Add holiday'}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function HolidaysPage() {
  const canManage = usePermission('holiday:manage');
  const [params, setParams] = useSearchParams();
  const fromUrl = Number(params.get('year'));
  const year =
    Number.isInteger(fromUrl) && fromUrl >= MIN_YEAR && fromUrl <= MAX_YEAR
      ? fromUrl
      : Number(todayManila().slice(0, 4));
  const list = useHolidays(year);
  const branches = useOrgList('branches', { includeArchived: true });
  const remove = useDeleteHoliday();
  const [editing, setEditing] = useState<{ holiday: Holiday | null } | null>(null);
  const [deleting, setDeleting] = useState<Holiday | null>(null);
  const holidays = [...(list.data ?? [])].sort(
    (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name),
  );
  const branchName = (id: string | null) =>
    id ? (branches.data?.find((b) => b.id === id)?.name ?? '…') : null;
  const goTo = (y: number) => setParams({ year: String(y) }, { replace: true });

  return (
    <>
      <PageHeader
        title="Holidays"
        description="The holiday calendar the attendance and payroll rules read from."
        actions={
          canManage ? (
            <Button onClick={() => setEditing({ holiday: null })}>
              <Plus aria-hidden="true" /> Add holiday
            </Button>
          ) : null
        }
      />
      <div className="mb-4 flex items-center gap-2">
        <Button
          variant="outline"
          size="icon"
          aria-label="Previous year"
          disabled={year <= MIN_YEAR}
          onClick={() => goTo(year - 1)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <h2 className="min-w-16 text-center text-lg font-semibold" aria-live="polite">
          {year}
        </h2>
        <Button
          variant="outline"
          size="icon"
          aria-label="Next year"
          disabled={year >= MAX_YEAR}
          onClick={() => goTo(year + 1)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>

      {list.isPending ? (
        <InlineLoader label="Loading holidays" />
      ) : list.isError ? (
        <FormAlert>{toApiError(list.error).message}</FormAlert>
      ) : holidays.length === 0 ? (
        <EmptyState
          title={`No holidays in ${year}`}
          description={
            canManage ? 'Add the national holidays and any local or company days.' : undefined
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Date</TableHead>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Type</TableHead>
                <TableHead scope="col">Branch</TableHead>
                <TableHead scope="col">Source reference</TableHead>
                {canManage ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {holidays.map((h) => (
                <TableRow key={h.id}>
                  <TableCell className="whitespace-nowrap">{formatDate(h.date)}</TableCell>
                  <TableCell className="font-medium">{h.name}</TableCell>
                  <TableCell>
                    <HolidayTypeBadge type={h.holidayType} />
                  </TableCell>
                  <TableCell>
                    {branchName(h.branchId) ?? <span className="text-text-faint">All</span>}
                  </TableCell>
                  <TableCell className="text-text-muted">
                    {h.sourceReference ?? <span className="text-text-faint">None</span>}
                  </TableCell>
                  {canManage ? (
                    <TableCell className="w-24 text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit ${h.name}`}
                          onClick={() => setEditing({ holiday: h })}
                        >
                          <Pencil aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${h.name}`}
                          onClick={() => setDeleting(h)}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={!!editing} onOpenChange={(open) => (open ? undefined : setEditing(null))}>
        <DialogContent className="sm:max-w-lg">
          {editing ? (
            <HolidayForm
              key={`${editing.holiday?.id ?? 'new'}@${editing.holiday?.version ?? 0}`}
              holiday={editing.holiday}
              onClose={() => setEditing(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        title="Delete holiday"
        confirmLabel="Delete holiday"
        destructive
        description={
          deleting
            ? `${deleting.name} (${formatDate(deleting.date)}) will be removed from the calendar.`
            : ''
        }
        onConfirm={async () => {
          if (!deleting) return;
          await remove.mutateAsync(deleting.id);
          toast.success('Holiday deleted');
        }}
      />
    </>
  );
}

import { Archive, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { usePermission } from '@/features/auth/api';
import { toApiError } from '@/services/http';
import { useArchiveSchedule, useSchedules, type Schedule } from './api';
import { AssignmentsTab } from './AssignmentsTab';
import { OverridesTab } from './OverridesTab';
import { SHIFT_TYPE_LABELS, ScheduleDialog } from './ScheduleDialog';
import { ConfirmDialog, StatusBadge } from './shared';

function typeLabel(s: Schedule): string {
  return s.shiftType === 'ROTATING'
    ? `${SHIFT_TYPE_LABELS.ROTATING}, ${s.rotationLengthDays} days`
    : SHIFT_TYPE_LABELS[s.shiftType];
}

function ArchiveSchedule({
  schedule,
  onOpenChange,
}: {
  schedule: Schedule | null;
  onOpenChange: (open: boolean) => void;
}) {
  const archive = useArchiveSchedule();
  const [reason, setReason] = useState('');
  return (
    <ConfirmDialog
      open={schedule !== null}
      onOpenChange={(open) => {
        if (!open) setReason('');
        onOpenChange(open);
      }}
      title="Archive schedule"
      destructive
      confirmLabel="Archive schedule"
      description={
        schedule
          ? `${schedule.code} will no longer be offered for new assignments. Existing assignments keep it and can still be end-dated.`
          : ''
      }
      onConfirm={async () => {
        if (!schedule) return;
        await archive.mutateAsync({
          id: schedule.id,
          version: schedule.version,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        });
        toast.success('Schedule archived');
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="archive-schedule-reason">Reason (optional, kept in the audit log)</Label>
        <Textarea
          id="archive-schedule-reason"
          rows={2}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
    </ConfirmDialog>
  );
}

function SchedulesTab() {
  const canManage = usePermission('schedule:manage');
  const list = useSchedules();
  const [editing, setEditing] = useState<{ schedule: Schedule | null } | null>(null);
  const [archiving, setArchiving] = useState<Schedule | null>(null);
  const schedules = list.data ?? [];

  return (
    <>
      {canManage ? (
        <div className="mb-4 flex">
          <Button className="ml-auto" onClick={() => setEditing({ schedule: null })}>
            <Plus aria-hidden="true" /> New schedule
          </Button>
        </div>
      ) : null}

      {list.isPending ? (
        <InlineLoader label="Loading schedules" />
      ) : list.isError ? (
        <FormAlert>{toApiError(list.error).message}</FormAlert>
      ) : schedules.length === 0 ? (
        <EmptyState
          title="No schedules yet"
          description={
            canManage ? 'Create the first schedule to start assigning work days.' : undefined
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Code</TableHead>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Type</TableHead>
                <TableHead scope="col">Eligible for</TableHead>
                <TableHead scope="col">Status</TableHead>
                {canManage ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {schedules.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="mono font-medium">{s.code}</TableCell>
                  <TableCell>{s.name}</TableCell>
                  <TableCell>{typeLabel(s)}</TableCell>
                  <TableCell className="text-text-muted">
                    {[s.otEligible ? 'OT' : null, s.ndEligible ? 'Night differential' : null]
                      .filter(Boolean)
                      .join(', ') || 'Neither'}
                  </TableCell>
                  <TableCell>
                    {s.active ? (
                      <StatusBadge tone="success">Active</StatusBadge>
                    ) : (
                      <StatusBadge tone="neutral">Archived</StatusBadge>
                    )}
                  </TableCell>
                  {canManage ? (
                    <TableCell className="w-24 text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit ${s.code}`}
                          onClick={() => setEditing({ schedule: s })}
                        >
                          <Pencil aria-hidden="true" />
                        </Button>
                        {s.active ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Archive ${s.code}`}
                            onClick={() => setArchiving(s)}
                          >
                            <Archive aria-hidden="true" />
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <ScheduleDialog
        open={!!editing}
        schedule={editing?.schedule ?? null}
        onOpenChange={(open) => (open ? undefined : setEditing(null))}
      />
      <ArchiveSchedule
        schedule={archiving}
        onOpenChange={(open) => (open ? undefined : setArchiving(null))}
      />
    </>
  );
}

export function SchedulesPage() {
  const [tab, setTab] = useState('schedules');
  return (
    <>
      <PageHeader
        title="Schedules"
        description="Work schedules, who they apply to, and one-day overrides. Times are Manila time."
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="schedules">Schedules</TabsTrigger>
          <TabsTrigger value="assignments">Assignments</TabsTrigger>
          <TabsTrigger value="overrides">Overrides</TabsTrigger>
        </TabsList>
        <TabsContent value="schedules" className="pt-2">
          <SchedulesTab />
        </TabsContent>
        <TabsContent value="assignments" className="pt-2">
          <AssignmentsTab />
        </TabsContent>
        <TabsContent value="overrides" className="pt-2">
          <OverridesTab />
        </TabsContent>
      </Tabs>
    </>
  );
}

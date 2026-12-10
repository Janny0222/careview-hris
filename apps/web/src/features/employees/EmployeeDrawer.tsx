import { archiveEmployeeSchema } from '@careview/validation';
import { Archive, Pencil } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { usePermission } from '@/features/auth/api';
import { toApiError } from '@/services/http';
import { useArchiveEmployee, useEmployee, useEmployeeByNumber, type EmployeeDto } from './api';
import { EmployeeFormDialog } from './EmployeeFormDialog';
import { EmployeeStatusBadge, Field, FormDialog, type FieldErrors } from './shared';
import { CompensationTab } from './tabs/CompensationTab';
import { DocumentsTab } from './tabs/DocumentsTab';
import { EmploymentTab } from './tabs/EmploymentTab';
import { GovIdsTab } from './tabs/GovIdsTab';
import { HistoryTab } from './tabs/HistoryTab';
import { OverviewTab } from './tabs/OverviewTab';

type TabKey = 'overview' | 'employment' | 'compensation' | 'gov-ids' | 'documents' | 'history';

function fullName(e: EmployeeDto): string {
  return [e.firstName, e.middleName, e.lastName, e.suffix].filter(Boolean).join(' ');
}

function ArchiveDialog({ employee, onClose }: { employee: EmployeeDto; onClose: () => void }) {
  const archive = useArchiveEmployee(employee.id);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit() {
    const parsed = archiveEmployeeSchema.safeParse({ reason, version: employee.version });
    if (!parsed.success) {
      return setErrors({
        reason: 'Give a reason of at least 10 characters. It is kept in the audit log.',
      });
    }
    setErrors({});
    try {
      await archive.mutateAsync(parsed.data);
      toast.success('Employee archived');
      onClose();
    } catch {
      // Shown by the dialog from archive.error.
    }
  }

  return (
    <FormDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Archive employee"
      description={`${fullName(employee)} (${employee.employeeNo}) is hidden from the directory. The record and its history are kept.`}
      submitLabel="Archive employee"
      error={archive.error}
      pending={archive.isPending}
      onSubmit={submit}
    >
      <Field
        id="employee-archive-reason"
        label="Reason (required, kept in the audit log)"
        error={errors.reason}
      >
        {(props) => (
          <Textarea
            {...props}
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
      </Field>
    </FormDialog>
  );
}

function DrawerBody({ employee }: { employee: EmployeeDto }) {
  const [params, setParams] = useSearchParams();
  const canSensitive = usePermission('employee:read:sensitive');
  const canDocuments = usePermission('employee:document:read');
  const canUpdate = usePermission('employee:update');
  const canArchive = usePermission('employee:archive');
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);

  const tabs: { key: TabKey; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'employment', label: 'Employment' },
    ...(canSensitive ? [{ key: 'compensation' as const, label: 'Compensation' }] : []),
    { key: 'gov-ids', label: "Gov't IDs" },
    ...(canDocuments ? [{ key: 'documents' as const, label: 'Documents' }] : []),
    { key: 'history', label: 'History' },
  ];
  const requested = params.get('tab');
  const active: TabKey = tabs.find((t) => t.key === requested)?.key ?? 'overview';
  const archived = !!employee.archivedAt;

  return (
    <>
      <SheetHeader className="gap-2 border-b pr-14">
        <SheetTitle className="text-xl font-semibold">{fullName(employee)}</SheetTitle>
        <SheetDescription asChild>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mono">{employee.employeeNo}</span>
            <EmployeeStatusBadge status={employee.status} />
            {archived ? <span className="text-text-muted">Archived</span> : null}
          </div>
        </SheetDescription>
        {(canUpdate || canArchive) && !archived ? (
          <div className="mt-1 flex flex-wrap gap-2">
            {canUpdate ? (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                <Pencil aria-hidden="true" /> Edit
              </Button>
            ) : null}
            {canArchive ? (
              <Button size="sm" variant="outline" onClick={() => setArchiving(true)}>
                <Archive aria-hidden="true" /> Archive
              </Button>
            ) : null}
          </div>
        ) : null}
      </SheetHeader>
      <Tabs
        value={active}
        onValueChange={(next) => {
          const nextParams = new URLSearchParams(params);
          nextParams.set('tab', next);
          setParams(nextParams, { replace: true });
        }}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="overflow-x-auto px-4 pt-3">
          <TabsList variant="line">
            {tabs.map((t) => (
              <TabsTrigger key={t.key} value={t.key}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <TabsContent value="overview">
            <OverviewTab employee={employee} />
          </TabsContent>
          <TabsContent value="employment">
            <EmploymentTab employee={employee} />
          </TabsContent>
          {canSensitive ? (
            <TabsContent value="compensation">
              <CompensationTab employee={employee} />
            </TabsContent>
          ) : null}
          <TabsContent value="gov-ids">
            <GovIdsTab employee={employee} />
          </TabsContent>
          {canDocuments ? (
            <TabsContent value="documents">
              <DocumentsTab employeeId={employee.id} archived={archived} />
            </TabsContent>
          ) : null}
          <TabsContent value="history">
            <HistoryTab employeeId={employee.id} />
          </TabsContent>
        </div>
      </Tabs>
      <EmployeeFormDialog open={editing} employee={employee} onClose={() => setEditing(false)} />
      {archiving ? <ArchiveDialog employee={employee} onClose={() => setArchiving(false)} /> : null}
    </>
  );
}

/**
 * The employee record in a side sheet (full screen under 1280px). The URL carries the employee
 * number; `?tab=` picks the tab.
 */
export function EmployeeDrawer({
  employeeNo,
  onClose,
}: {
  employeeNo: string;
  onClose: () => void;
}) {
  const row = useEmployeeByNumber(employeeNo);
  const employee = useEmployee(row.data?.id);

  const loading = row.isPending || (!!row.data && employee.isPending);
  const failure = row.isError ? row.error : employee.isError ? employee.error : null;

  return (
    <Sheet open onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-none data-[side=right]:xl:w-[640px] gap-0">
        {employee.data ? (
          <DrawerBody employee={employee.data} />
        ) : (
          <>
            <SheetHeader className="border-b pr-14">
              <SheetTitle className="text-xl font-semibold">Employee {employeeNo}</SheetTitle>
              <SheetDescription className="sr-only">Employee record</SheetDescription>
            </SheetHeader>
            <div className="p-4">
              {loading ? (
                <InlineLoader label="Loading employee" />
              ) : failure ? (
                <FormAlert>
                  {toApiError(failure).status === 403
                    ? "You don't have access to this record."
                    : toApiError(failure).message}
                </FormAlert>
              ) : (
                <EmptyState
                  title="Employee not found"
                  description={`No employee has number ${employeeNo}.`}
                />
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

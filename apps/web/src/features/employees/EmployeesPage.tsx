import { EMPLOYEE_STATUSES, type EmployeeStatus } from '@careview/shared';
import { Plus, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
import { useDebounced } from '@/hooks/useDebounced';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { toApiError } from '@/services/http';
import { useEmployees, type EmployeesQuery } from './api';
import { EmployeeDrawer } from './EmployeeDrawer';
import { EmployeeFormDialog } from './EmployeeFormDialog';
import { EmployeeStatusBadge, STATUS_LABELS } from './shared';

const PAGE_SIZE = 25;

/**
 * `/employees` and `/employees/:employeeNo` are one route, so the filters live in this page's
 * state and survive opening and closing the drawer.
 */
export function EmployeesPage() {
  const { employeeNo } = useParams();
  const navigate = useNavigate();
  const canCreate = usePermission('employee:create');
  const canImport = usePermission('employee:import');
  // Opening a record needs employee:read:all; the directory alone is read-only.
  const canOpen = usePermission('employee:read:all');

  const [search, setSearch] = useState('');
  const [branchId, setBranchId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [status, setStatus] = useState<'' | EmployeeStatus>('');
  const q = useDebounced(search.trim(), 300);
  // The page belongs to one filter combination: a new filter starts again at page 1 (derived
  // during render, not reset in an effect).
  const filterKey = `${q}|${branchId}|${departmentId}|${status}`;
  const [paging, setPaging] = useState({ filterKey, page: 1 });
  const page = paging.filterKey === filterKey ? paging.page : 1;
  const setPage = (next: number) => setPaging({ filterKey, page: next });

  const query: EmployeesQuery = {
    page,
    pageSize: PAGE_SIZE,
    ...(q ? { q } : {}),
    ...(branchId ? { branchId } : {}),
    ...(departmentId ? { departmentId } : {}),
    ...(status ? { status } : {}),
  };
  const employees = useEmployees(query);
  const branches = useOrgList('branches');
  const departments = useOrgList('departments');
  const [creating, setCreating] = useState(false);

  if (employeeNo && !canOpen) return <Navigate to="/employees" replace />;

  const filtered = !!(q || branchId || departmentId || status);
  const total = employees.data?.meta.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const open = (no: string) => {
    if (canOpen) void navigate(`/employees/${encodeURIComponent(no)}`);
  };

  return (
    <>
      <PageHeader
        title="Employees"
        description="Everyone on the payroll, with their current branch, position and status."
        actions={
          <>
            {canImport ? (
              <Button asChild variant="outline">
                <Link to="/employees/import">
                  <Upload aria-hidden="true" /> Import
                </Link>
              </Button>
            ) : null}
            {canCreate ? (
              <Button onClick={() => setCreating(true)}>
                <Plus aria-hidden="true" /> Add employee
              </Button>
            ) : null}
          </>
        }
      />

      <div role="search" className="mb-4 flex flex-wrap items-end gap-3">
        <div className="grid w-full gap-1.5 sm:w-72">
          <Label htmlFor="employee-search">Search</Label>
          <Input
            id="employee-search"
            type="search"
            placeholder="Name or employee no."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="grid w-44 gap-1.5">
          <Label htmlFor="employee-branch">Branch</Label>
          <NativeSelect
            id="employee-branch"
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
          >
            <option value="">All branches</option>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid w-44 gap-1.5">
          <Label htmlFor="employee-department">Department</Label>
          <NativeSelect
            id="employee-department"
            value={departmentId}
            onChange={(e) => setDepartmentId(e.target.value)}
          >
            <option value="">All departments</option>
            {departments.data?.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid w-40 gap-1.5">
          <Label htmlFor="employee-status">Status</Label>
          <NativeSelect
            id="employee-status"
            value={status}
            onChange={(e) => setStatus(e.target.value as '' | EmployeeStatus)}
          >
            <option value="">All statuses</option>
            {EMPLOYEE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>

      {employees.isPending ? (
        <InlineLoader label="Loading employees" />
      ) : employees.isError ? (
        <FormAlert>{toApiError(employees.error).message}</FormAlert>
      ) : employees.data.data.length === 0 ? (
        <EmptyState
          title={filtered ? 'No employees match these filters' : 'No employees yet'}
          description={filtered ? 'Try a different search or filter.' : undefined}
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Emp no.</TableHead>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Position</TableHead>
                <TableHead scope="col">Branch</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col">Hired</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {employees.data.data.map((row) => (
                <TableRow
                  key={row.id}
                  className={cn(canOpen && 'cursor-pointer')}
                  tabIndex={canOpen ? 0 : undefined}
                  onClick={() => open(row.employeeNo)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.target === e.currentTarget) open(row.employeeNo);
                  }}
                >
                  <TableCell className="mono font-medium">{row.employeeNo}</TableCell>
                  <TableCell>{row.name}</TableCell>
                  <TableCell>
                    {row.position?.name ?? <span className="text-text-faint">None</span>}
                  </TableCell>
                  <TableCell>
                    {row.branch?.name ?? <span className="text-text-faint">None</span>}
                  </TableCell>
                  <TableCell>
                    <EmployeeStatusBadge status={row.status} />
                  </TableCell>
                  <TableCell className="text-text-muted">{formatDate(row.dateHired)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {total > PAGE_SIZE ? (
        <div className="mt-3 flex items-center justify-end gap-2 text-[13px] text-text-muted">
          <span>
            Page {page} of {pages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      ) : null}

      {employeeNo && canOpen ? (
        <EmployeeDrawer
          key={employeeNo}
          employeeNo={employeeNo}
          onClose={() => void navigate('/employees')}
        />
      ) : null}
      <EmployeeFormDialog
        open={creating}
        employee={null}
        onClose={() => setCreating(false)}
        onSaved={(e) => {
          setCreating(false);
          void navigate(`/employees/${encodeURIComponent(e.employeeNo)}`);
        }}
      />
    </>
  );
}

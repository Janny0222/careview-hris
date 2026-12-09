import { ORG_KINDS, type OrgKind } from '@careview/shared';
import { orgKindSchema } from '@careview/validation';
import { Pencil, Plus, Archive } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePermission } from '@/features/auth/api';
import { toApiError } from '@/services/http';
import { useOrgList, type OrgRecord } from './api';
import { ArchiveOrgDialog, ORG_LABELS, OrgFormDialog } from './OrgDialogs';

interface Column {
  header: string;
  cell: (r: OrgRecord, departmentName: (id: string | null | undefined) => ReactNode) => ReactNode;
}

const dash = <span className="text-text-faint">None</span>;
const text = (v: string | null | undefined) => v || dash;

const COLUMNS: Record<OrgKind, Column[]> = {
  branches: [
    { header: 'Name', cell: (r) => r.name },
    { header: 'Region', cell: (r) => text(r.region) },
    { header: 'Address', cell: (r) => text(r.address) },
  ],
  departments: [
    { header: 'Name', cell: (r) => r.name },
    { header: 'Parent', cell: (r, dept) => dept(r.parentId) },
  ],
  positions: [
    { header: 'Title', cell: (r) => r.title },
    { header: 'Department', cell: (r, dept) => dept(r.departmentId) },
    { header: 'Job level', cell: (r) => text(r.jobLevel) },
  ],
  'cost-centers': [{ header: 'Name', cell: (r) => r.name }],
  'employment-types': [
    { header: 'Name', cell: (r) => r.name },
    { header: 'Regular', cell: (r) => (r.isRegular ? 'Yes' : 'No') },
  ],
};

function OrgTable({ kind }: { kind: OrgKind }) {
  const canManage = usePermission('org:manage');
  const [showArchived, setShowArchived] = useState(false);
  const list = useOrgList(kind, { includeArchived: showArchived });
  // Department names for the parent / department columns (archived ones still resolve).
  const needsDepartments = kind === 'departments' || kind === 'positions';
  const departments = useOrgList('departments', { includeArchived: true });
  const [editing, setEditing] = useState<{ record: OrgRecord | null } | null>(null);
  const [archiving, setArchiving] = useState<OrgRecord | null>(null);
  const labels = ORG_LABELS[kind];

  const departmentName = (id: string | null | undefined) => {
    if (!id) return dash;
    return needsDepartments ? (departments.data?.find((d) => d.id === id)?.name ?? '…') : '';
  };

  const columns = COLUMNS[kind];
  const records = list.data ?? [];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Checkbox
            id="org-show-archived"
            checked={showArchived}
            onCheckedChange={(c) => setShowArchived(c === true)}
          />
          <Label htmlFor="org-show-archived">Show archived</Label>
        </div>
        {canManage ? (
          <Button className="ml-auto" onClick={() => setEditing({ record: null })}>
            <Plus aria-hidden="true" /> Add {labels.singular}
          </Button>
        ) : null}
      </div>

      {list.isPending ? (
        <InlineLoader label={`Loading ${labels.plural.toLowerCase()}`} />
      ) : list.isError ? (
        <FormAlert>{toApiError(list.error).message}</FormAlert>
      ) : records.length === 0 ? (
        <EmptyState
          title={`No ${labels.plural.toLowerCase()} yet`}
          description={canManage ? `Add the first ${labels.singular} to get started.` : undefined}
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Code</TableHead>
                {columns.map((c) => (
                  <TableHead key={c.header} scope="col">
                    {c.header}
                  </TableHead>
                ))}
                {canManage ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="mono font-medium">
                    {r.code}
                    {r.archivedAt ? (
                      <Badge
                        variant="outline"
                        className="ml-2 border-dashed border-line-strong text-text-muted"
                      >
                        Archived
                      </Badge>
                    ) : null}
                  </TableCell>
                  {columns.map((c) => (
                    <TableCell key={c.header}>{c.cell(r, departmentName)}</TableCell>
                  ))}
                  {canManage ? (
                    <TableCell className="w-24 text-right">
                      {r.archivedAt ? null : (
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Edit ${r.code}`}
                            onClick={() => setEditing({ record: r })}
                          >
                            <Pencil aria-hidden="true" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Archive ${r.code}`}
                            onClick={() => setArchiving(r)}
                          >
                            <Archive aria-hidden="true" />
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <OrgFormDialog
        kind={kind}
        open={!!editing}
        record={editing?.record ?? null}
        onOpenChange={(open) => (open ? undefined : setEditing(null))}
      />
      <ArchiveOrgDialog
        kind={kind}
        record={archiving}
        onOpenChange={(open) => (open ? undefined : setArchiving(null))}
      />
    </>
  );
}

export function OrgPage() {
  const params = useParams();
  const navigate = useNavigate();
  const parsed = orgKindSchema.safeParse(params.kind);
  if (!parsed.success) return <Navigate to="/hr/org/branches" replace />;
  const kind = parsed.data;

  return (
    <>
      <PageHeader
        title="Organization"
        description="Branches, departments, positions, cost centers and employment types used on employee records."
      />
      <Tabs
        value={kind}
        onValueChange={(next) => void navigate(`/hr/org/${next}`)}
        className="mb-4"
      >
        <TabsList>
          {ORG_KINDS.map((k) => (
            <TabsTrigger key={k} value={k}>
              {ORG_LABELS[k].plural}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {/* Keyed by kind so the archived toggle and open dialogs reset when the tab changes. */}
      <OrgTable key={kind} kind={kind} />
    </>
  );
}

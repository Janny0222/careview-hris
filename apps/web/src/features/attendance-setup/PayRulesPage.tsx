import { HOLIDAY_PAY_DAY_TYPES } from '@careview/validation';
import { CirclePlay, Pencil, Plus, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useMe, usePermission } from '@/features/auth/api';
import { formatDate } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useRetirePayRule, usePayRules, type PayRule } from './api';
import { ActivatePayRuleDialog, DAY_TYPE_LABELS, PayRuleEditorDialog } from './PayRuleDialogs';
import { ConfirmDialog, StatusBadge } from './shared';

const STATUS_TONE = { DRAFT: 'warning', ACTIVE: 'success', RETIRED: 'neutral' } as const;
const STATUS_LABEL = { DRAFT: 'Draft', ACTIVE: 'Active', RETIRED: 'Retired' } as const;

function MultiplierGrid({ rule }: { rule: PayRule }) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-surface-2">
            <TableHead scope="col">Day type</TableHead>
            <TableHead scope="col">Worked</TableHead>
            <TableHead scope="col">Not worked</TableHead>
            <TableHead scope="col">Overtime</TableHead>
            <TableHead scope="col">Night differential</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {HOLIDAY_PAY_DAY_TYPES.map((d) => (
            <TableRow key={d}>
              <TableCell>{DAY_TYPE_LABELS[d]}</TableCell>
              <TableCell className="mono">{rule.rules[d].worked}</TableCell>
              <TableCell className="mono">
                {rule.rules[d].notWorked ?? <span className="text-text-faint">n/a</span>}
              </TableCell>
              <TableCell className="mono">{rule.rules[d].ot}</TableCell>
              <TableCell className="mono">{rule.rules[d].ndPremium}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function RuleSection({
  rule,
  canManage,
  canActivate,
  userId,
  onEdit,
  onActivate,
  onRetire,
}: {
  rule: PayRule;
  canManage: boolean;
  canActivate: boolean;
  userId: string | undefined;
  onEdit: (r: PayRule) => void;
  onActivate: (r: PayRule) => void;
  onRetire: (r: PayRule) => void;
}) {
  const draft = rule.status === 'DRAFT';
  // The checker must not be anyone who made or edited the draft (maker-checker, doc 03 §3).
  const isMaker = !!userId && (rule.createdBy === userId || rule.editorIds.includes(userId));
  const explainId = `rule-${rule.id}-explain`;

  return (
    <section
      aria-label={`Version ${rule.version}`}
      className="mb-6 overflow-hidden rounded-xl border bg-card"
    >
      <header className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <h2 className="text-lg font-semibold">Version {rule.version}</h2>
        <StatusBadge tone={STATUS_TONE[rule.status]}>{STATUS_LABEL[rule.status]}</StatusBadge>
        <span className="text-[13px] text-text-muted">
          From {formatDate(rule.validFrom)}
          {rule.validTo ? ` to ${formatDate(rule.validTo)}` : ', open-ended'}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {draft && canManage ? (
            <Button variant="outline" onClick={() => onEdit(rule)}>
              <Pencil aria-hidden="true" /> Edit version {rule.version}
            </Button>
          ) : null}
          {draft && canActivate ? (
            <Button
              disabled={isMaker}
              aria-describedby={isMaker ? explainId : undefined}
              onClick={() => onActivate(rule)}
            >
              <CirclePlay aria-hidden="true" /> Activate version {rule.version}
            </Button>
          ) : null}
          {rule.status === 'ACTIVE' && canManage ? (
            <Button variant="outline" onClick={() => onRetire(rule)}>
              Retire version {rule.version}
            </Button>
          ) : null}
        </div>
      </header>
      <div className="grid gap-3 p-4">
        {draft ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning-soft px-3 py-2.5 text-warning-text"
          >
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none" />
            <p className="text-[13px]">
              <strong className="font-semibold">NOT VALIDATED.</strong> These multipliers are a
              draft and pay nothing until a second person checks them against the official issuance
              and activates the version.
            </p>
          </div>
        ) : null}
        {draft && isMaker && canActivate ? (
          <p id={explainId} className="text-[13px] text-text-muted">
            Activation needs someone who did not create or edit this draft. You are among its
            editors.
          </p>
        ) : null}
        <p className="text-[13px] text-text-muted">
          Source: <span className="text-text">{rule.sourceReference}</span>
        </p>
        <MultiplierGrid rule={rule} />
      </div>
    </section>
  );
}

export function PayRulesPage() {
  const { data: me } = useMe();
  const canManage = usePermission('holiday_pay_rule:manage');
  const canActivate = usePermission('holiday_pay_rule:activate');
  const list = usePayRules();
  const retire = useRetirePayRule();
  const [editing, setEditing] = useState<{ rule: PayRule | null } | null>(null);
  const [activating, setActivating] = useState<PayRule | null>(null);
  const [retiring, setRetiring] = useState<PayRule | null>(null);
  const rules = [...(list.data ?? [])].sort((a, b) => b.version - a.version);

  return (
    <>
      <PageHeader
        title="Holiday pay rules"
        description="Pay multipliers by day type. A statutory table: one person drafts it, a different person checks it against the source and activates it."
        actions={
          canManage ? (
            <Button onClick={() => setEditing({ rule: null })}>
              <Plus aria-hidden="true" /> New draft
            </Button>
          ) : null
        }
      />
      {list.isPending ? (
        <InlineLoader label="Loading pay rules" />
      ) : list.isError ? (
        <FormAlert>{toApiError(list.error).message}</FormAlert>
      ) : rules.length === 0 ? (
        <EmptyState title="No holiday pay rules yet" />
      ) : (
        rules.map((rule) => (
          <RuleSection
            key={rule.id}
            rule={rule}
            canManage={canManage}
            canActivate={canActivate}
            userId={me?.id}
            onEdit={(r) => setEditing({ rule: r })}
            onActivate={setActivating}
            onRetire={setRetiring}
          />
        ))
      )}

      <PayRuleEditorDialog
        open={!!editing}
        rule={editing?.rule ?? null}
        base={rules[0] ?? null}
        onOpenChange={(open) => (open ? undefined : setEditing(null))}
      />
      <ActivatePayRuleDialog
        rule={activating}
        onOpenChange={(open) => (open ? undefined : setActivating(null))}
      />
      <ConfirmDialog
        open={!!retiring}
        onOpenChange={(open) => (open ? undefined : setRetiring(null))}
        title="Retire holiday pay rule"
        confirmLabel="Retire rule"
        destructive
        description={
          retiring
            ? `Version ${retiring.version} stays on record but stops governing pay. Make sure another version covers its dates first.`
            : ''
        }
        onConfirm={async () => {
          if (!retiring) return;
          await retire.mutateAsync({ id: retiring.id, rowVersion: retiring.rowVersion });
          toast.success(`Holiday pay rule version ${retiring.version} retired`);
        }}
      />
    </>
  );
}

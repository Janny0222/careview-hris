import { NativeSelect } from '@/components/app/fields';
import { useOrgList, type OrgRecord } from '@/features/org/api';
import type { Assignment } from './api';
import { Field, type FieldErrors } from './shared';

export interface AssignmentValues {
  branchId: string;
  departmentId: string;
  positionId: string;
  costCenterId: string;
  employmentTypeId: string;
}

export const EMPTY_ASSIGNMENT: AssignmentValues = {
  branchId: '',
  departmentId: '',
  positionId: '',
  costCenterId: '',
  employmentTypeId: '',
};

export function assignmentValues(a: Assignment | null): AssignmentValues {
  if (!a) return EMPTY_ASSIGNMENT;
  return {
    branchId: a.branch.id,
    departmentId: a.department.id,
    positionId: a.position.id,
    costCenterId: a.costCenter?.id ?? '',
    employmentTypeId: a.employmentType.id,
  };
}

/** The API body for an assignment: an empty cost center is null, every other field is required. */
export function assignmentBody(v: AssignmentValues) {
  return {
    branchId: v.branchId,
    departmentId: v.departmentId,
    positionId: v.positionId,
    costCenterId: v.costCenterId || null,
    employmentTypeId: v.employmentTypeId,
  };
}

export const ASSIGNMENT_LABELS: Record<string, string> = {
  branchId: 'Branch',
  departmentId: 'Department',
  positionId: 'Position',
  employmentTypeId: 'Employment type',
};

function label(r: OrgRecord) {
  return r.name ?? r.title ?? r.code;
}

/** Branch, department, position, cost center and employment type selects fed by the org lists. */
export function AssignmentFields({
  idPrefix,
  values,
  onChange,
  errors,
}: {
  idPrefix: string;
  values: AssignmentValues;
  onChange: (next: AssignmentValues) => void;
  errors: FieldErrors;
}) {
  const branches = useOrgList('branches');
  const departments = useOrgList('departments');
  const positions = useOrgList('positions');
  const costCenters = useOrgList('cost-centers');
  const types = useOrgList('employment-types');
  const set = (patch: Partial<AssignmentValues>) => onChange({ ...values, ...patch });

  // A position belongs to one department, or to none (offered everywhere).
  const positionOptions = (positions.data ?? []).filter(
    (p) => !p.departmentId || p.departmentId === values.departmentId,
  );

  const select = (
    key: keyof AssignmentValues,
    text: string,
    options: OrgRecord[] | undefined,
    optional = false,
  ) => (
    <Field id={`${idPrefix}-${key}`} label={text} error={errors[key]}>
      {(props) => (
        <NativeSelect
          {...props}
          value={values[key]}
          onChange={(e) =>
            set(
              key === 'departmentId'
                ? { departmentId: e.target.value, positionId: '' }
                : { [key]: e.target.value },
            )
          }
        >
          <option value="">{optional ? 'None' : 'Select…'}</option>
          {(options ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {label(o)}
            </option>
          ))}
        </NativeSelect>
      )}
    </Field>
  );

  return (
    <>
      {select('branchId', 'Branch', branches.data)}
      {select('departmentId', 'Department', departments.data)}
      {select('positionId', 'Position', positionOptions)}
      {select('costCenterId', 'Cost center', costCenters.data, true)}
      {select('employmentTypeId', 'Employment type', types.data)}
    </>
  );
}

import type { QueryInterface } from 'sequelize';

const AUDIT_COLS = `
  archived_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NULL,
  updated_by uuid NULL`;

const TABLES = ['employment_types', 'cost_centers', 'positions', 'departments', 'branches'];

const EMPLOYMENT_TYPES: readonly [code: string, name: string, isRegular: boolean][] = [
  ['REGULAR', 'Regular', true],
  ['PROBATIONARY', 'Probationary', false],
  ['CONTRACTUAL', 'Contractual', false],
  ['PROJECT_BASED', 'Project-based', false],
  ['PART_TIME', 'Part-time', false],
  ['SEASONAL', 'Seasonal', false],
];

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('CREATE EXTENSION IF NOT EXISTS btree_gist');
  await sql('CREATE EXTENSION IF NOT EXISTS pg_trgm');

  await sql(`CREATE TABLE branches (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    company_id uuid NOT NULL REFERENCES companies(id),
    code text NOT NULL,
    name text NOT NULL,
    address text NULL,
    region text NULL,${AUDIT_COLS}
  )`);
  await sql(`CREATE TABLE departments (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    company_id uuid NOT NULL REFERENCES companies(id),
    code text NOT NULL,
    name text NOT NULL,
    parent_id uuid NULL REFERENCES departments(id),${AUDIT_COLS}
  )`);
  await sql(`CREATE TABLE positions (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    code text NOT NULL,
    title text NOT NULL,
    department_id uuid NULL REFERENCES departments(id),
    job_level text NULL,${AUDIT_COLS}
  )`);
  await sql(`CREATE TABLE cost_centers (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    code text NOT NULL,
    name text NOT NULL,${AUDIT_COLS}
  )`);
  await sql(`CREATE TABLE employment_types (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    code text NOT NULL,
    name text NOT NULL,
    is_regular boolean NOT NULL DEFAULT false,${AUDIT_COLS}
  )`);

  for (const table of TABLES) {
    // Unique among live rows only: archiving a code frees it for reuse.
    await sql(
      `CREATE UNIQUE INDEX ${table}_code_uq ON ${table} (upper(code)) WHERE archived_at IS NULL`,
    );
  }

  for (const [code, name, isRegular] of EMPLOYMENT_TYPES) {
    await qi.sequelize.query(
      `INSERT INTO employment_types (code, name, is_regular) VALUES (:code, :name, :isRegular)
       ON CONFLICT DO NOTHING`,
      { replacements: { code, name, isRegular } },
    );
  }
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  for (const table of TABLES) await sql(`DROP TABLE IF EXISTS ${table}`);
  // The extensions stay: later migrations may rely on them.
}

import type { Role } from './types.ts';

// The permission table. The database enforces the same table in
// supabase/migrations (newest fca_can); keep both in step.
export type Permission =
  | 'view' // see stock, movements, dashboard, team, AI assistant
  | 'calculator' // use the job calculator
  | 'special' // enter complimentary / no-sales-order jobs (own jobs only)
  | 'approve_special' // approve them, tick invoiced, weekly PDF
  | 'field' // make field jobs, ask for money, upload EBM (own jobs)
  | 'field_all' // see every field job and its money
  | 'field_edit' // change prices, payments and money asked after a job is sent; approve stock purchases
  | 'field_pay' // pay field jobs and stock purchases (with proof), monthly field jobs report
  | 'request'
  | 'stock' // stock in / stock out
  | 'adjust' // manual adjustments
  | 'items' // add, edit, remove items
  | 'approve' // approve / reject requests
  | 'stocktake'
  | 'summary' // write the Monday summary now
  | 'import'
  | 'void'
  | 'roles'
  | 'backup';

const TABLE: Record<Permission, Role[]> = {
  view: ['admin', 'boss', 'manager', 'staff'],
  calculator: ['admin', 'boss', 'manager', 'staff', 'viewer', 'finance'],
  special: ['admin', 'boss', 'manager', 'staff', 'viewer', 'finance'],
  approve_special: ['admin', 'boss'],
  field: ['admin', 'boss', 'manager', 'staff', 'viewer', 'finance'],
  field_all: ['admin', 'boss', 'manager', 'finance'],
  field_edit: ['admin', 'boss'],
  field_pay: ['admin', 'boss', 'finance'],
  request: ['admin', 'boss', 'manager', 'staff'],
  stock: ['admin', 'boss', 'manager', 'staff'],
  adjust: ['admin', 'boss', 'manager'],
  items: ['admin', 'boss', 'manager'],
  approve: ['admin', 'boss', 'manager'],
  stocktake: ['admin', 'boss', 'manager'],
  summary: ['admin', 'boss', 'manager'],
  import: ['admin'],
  void: ['admin', 'boss', 'manager'],
  roles: ['admin'],
  backup: ['admin'],
};

export function can(role: Role | null | undefined, perm: Permission): boolean {
  return !!role && TABLE[perm].includes(role);
}

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  boss: 'Boss',
  manager: 'Manager',
  finance: 'Finance',
  staff: 'Staff',
  viewer: 'Viewer',
};

/** What each role is for, shown when choosing a role. */
export const ROLE_HELP: Record<Role, string> = {
  admin: 'Everything, including roles, import and reversing movements',
  boss: 'Same as Manager, plus approves complimentary / no sales order jobs',
  manager: 'Runs the stock: items, approvals, stock take',
  finance: 'Pays field jobs (with proof), sees all field jobs and their money, monthly report',
  staff: 'Stock in and out, requests, job calculator',
  viewer: 'Only the job calculator and their own complimentary / no sales order jobs',
};

// Rows shown on the Team & roles screen.
export const PERMISSION_ROWS: { label: string; perm: Permission }[] = [
  { label: 'Use the job calculator (SQM & wastage, PDF report)', perm: 'calculator' },
  { label: 'Enter complimentary / no sales order jobs (own jobs)', perm: 'special' },
  { label: 'Approve those jobs, tick invoiced, weekly PDF', perm: 'approve_special' },
  { label: 'Make field jobs, ask for money, upload EBM (own jobs)', perm: 'field' },
  { label: 'See all field jobs and their money', perm: 'field_all' },
  { label: 'Pay field jobs with proof, monthly field report', perm: 'field_pay' },
  { label: 'Change field job prices and payments; approve stock purchases', perm: 'field_edit' },
  { label: 'See stock, movements, dashboard, AI assistant', perm: 'view' },
  { label: 'Request material for a job', perm: 'request' },
  { label: 'Stock in / stock out', perm: 'stock' },
  { label: 'Adjust stock, add / edit / remove items', perm: 'items' },
  { label: 'Approve or reject requests, weekly stock take', perm: 'approve' },
  { label: 'Write the Monday summary now', perm: 'summary' },
  { label: 'Reverse a movement (a reason is required)', perm: 'void' },
  { label: 'See the team, set roles, import, backup', perm: 'roles' },
];

export const PERMISSION_TABLE = TABLE;

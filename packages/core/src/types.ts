// Shared data shapes. Field names match the database columns (snake_case)
// so rows from Supabase can be used directly.

export const CATEGORIES = ['Print Media', 'Flexi Banner', 'Stands & Frames', 'Ink & Solvent'] as const;
export type Category = (typeof CATEGORIES)[number];

export const UNITS = ['Rolls', 'Sheets', 'Pcs', 'Boxes', 'Bags', 'Litres', 'Metres'] as const;
export type Unit = (typeof UNITS)[number];

export const ROLES = ['admin', 'boss', 'manager', 'finance', 'staff', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export type MoveType = 'in' | 'out' | 'adjust' | 'count' | 'created' | 'removed' | 'edit' | 'void';

export interface Count {
  date: string; // YYYY-MM-DD
  qty: number;
}

export interface Item {
  id: string;
  name: string;
  size: string;
  category: Category;
  unit: Unit;
  qty: number;
  min_level: number;
  note: string;
  sort: number;
  active: boolean;
  created_at: string;
  updated_at: string;
  counts: Count[];
}

export interface Move {
  id: string;
  at: string; // ISO timestamp
  type: MoveType;
  item_id: string | null;
  item_name: string;
  unit: string;
  delta: number;
  metres: number | null;
  balance: number | null;
  client: string;
  job: string;
  note: string;
  user_id: string | null;
  user_name: string;
  voided: boolean;
  voided_by: string | null;
  voided_at: string | null;
}

export type RequestStatus = 'pending' | 'approved' | 'rejected';

export interface StockRequest {
  id: string;
  created_at: string;
  item_id: string;
  item_name: string;
  qty: number;
  unit: string;
  client: string;
  job: string;
  note: string;
  requested_by: string | null;
  requested_by_name: string;
  status: RequestStatus;
  decided_by: string | null;
  decided_by_name: string;
  decided_at: string | null;
}

export interface Report {
  id: string; // YYYY-MM-DD (Kigali)
  date: string;
  text: string;
  created_at: string;
  source: 'scheduled' | 'manual';
}

export interface Member {
  user_id: string;
  name: string;
  email: string;
  photo: string;
  role: Role;
  last_seen: string | null;
  /** New accounts wait for the Admin (false). Missing = older data, treated as approved. */
  approved?: boolean;
}

// Complimentary jobs and jobs without a sales order (approved by the Boss or Admin).
export const SPECIAL_KINDS = { complimentary: 'Complimentary', no_sales_order: 'No sales order' } as const;
export type SpecialKind = keyof typeof SPECIAL_KINDS;
export const SPECIAL_STAGES = {
  not_started: 'Not started',
  design: 'Design',
  printing: 'Printing',
  finishing: 'Finishing',
  ready: 'Ready',
  delivered: 'Delivered',
} as const;
export type SpecialStage = keyof typeof SPECIAL_STAGES;

export interface SpecialLine {
  material: string;
  width_cm: number;
  height_cm: number;
  qty: number;
}

export interface SpecialUpdate {
  at: string; // ISO
  stage: SpecialStage;
  note: string;
  by: string;
}

// Sales order jobs: followed step by step until delivered.
export const SO_STEPS = {
  artwork: 'Artwork shared',
  sample: 'Sample',
  sample_ok: 'Sample approved',
  production: 'Production',
  delivery: 'Delivery',
  done: 'Finished',
} as const;
export type SoStep = keyof typeof SO_STEPS;
export const SO_TASKS = {
  printing: 'Printing',
  cutting: 'Cutting',
  print_cut: 'Print & cut',
  plotting: 'Plotting',
  lamination: 'Lamination',
  mounting: 'Mounting / fixing',
  other: 'Other',
} as const;
export type SoTask = keyof typeof SO_TASKS;
export interface SoTaskState { task: SoTask; done: boolean; by: string; at: string | null }
export interface SoUpdate { at: string; step: SoStep; note: string; by: string }
export interface SoJob {
  id: string;
  so_number: string;
  client: string;
  job: string;
  due_date: string | null;
  sample: boolean; // false = straight to printing
  tasks: SoTaskState[];
  files: string[];
  notes: string;
  step: SoStep;
  delivery_note: string;
  updates: SoUpdate[];
  cancelled: boolean;
  cancelled_at: string | null;
  cancelled_by_name: string;
  cancel_reason: string;
  created_by: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}
/** The steps a job goes through (without the sample steps when it goes straight to printing). */
export function soSteps(sample: boolean): SoStep[] {
  return (Object.keys(SO_STEPS) as SoStep[]).filter((s) => sample || (s !== 'sample' && s !== 'sample_ok'));
}

export const FIELD_KINDS = {
  lightbox: 'Lightbox',
  banner_frame: 'Banner frame',
  '3d': '3D letters / signage',
  pasting: 'Pasting',
  other: 'Other',
} as const;
export type FieldKind = keyof typeof FIELD_KINDS;
/** A job can be several types at once (e.g. lightbox + banner frame + pasting): stored as 'lightbox,banner_frame,pasting'. */
export const fieldKinds = (kind: string): FieldKind[] => {
  const parts = (kind || '').split(',').map((s) => s.trim());
  return (Object.keys(FIELD_KINDS) as FieldKind[]).filter((k) => parts.includes(k));
};
export const fieldKindValue = (kinds: FieldKind[]): string => (Object.keys(FIELD_KINDS) as FieldKind[]).filter((k) => kinds.includes(k)).join(',');
export const fieldKindLabel = (kind: string): string => fieldKinds(kind).map((k) => FIELD_KINDS[k]).join(' + ') || FIELD_KINDS.other;
export const FIELD_GROUPS = { item: 'Items', pasting: 'Pasting', labour: 'Labour', transport: 'Transport' } as const;
export type FieldGroup = keyof typeof FIELD_GROUPS;
export const PAY_METHODS = { momo: 'MoMo', cash: 'Cash', bank: 'Bank' } as const;
export type PayMethod = keyof typeof PAY_METHODS;
/** One cost line: for pasting, qty is the sqm and unit_price the price per sqm; for labour, qty is days. */
export interface FieldLine { id: string; group: FieldGroup; what: string; qty: number; unit_price: number; ebm: 'needed' | 'not_needed'; /** The piece this line is for; none = for the whole job (e.g. transport). */ piece?: string | null }
/** One piece of a field job (e.g. a 3 m x 2 m banner frame); its cost lines point to it with `piece`. */
export interface FieldPiece { id: string; kind: FieldKind; size: string; qty: number }
export const fieldPieceName = (p: FieldPiece): string => `${FIELD_KINDS[p.kind] ?? 'Other'}${p.size ? ` ${p.size}` : ''}${p.qty > 1 ? ` × ${p.qty}` : ''}`;
/** "Lightbox + 2 × Banner frame": from the pieces, or from the old type list for jobs made before pieces. */
export const fieldJobLabel = (j: { kind: string; pieces?: FieldPiece[] }): string => {
  if (!j.pieces?.length) return fieldKindLabel(j.kind);
  return (Object.keys(FIELD_KINDS) as FieldKind[])
    .map((k) => [k, j.pieces!.filter((p) => p.kind === k).reduce((t, p) => t + (p.qty || 1), 0)] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n > 1 ? `${n} × ` : ''}${FIELD_KINDS[k]}`)
    .join(' + ');
};
/** Lines split by piece (in piece order), then the whole-job lines (piece null). */
export const fieldLinesByPiece = (j: { pieces?: FieldPiece[]; lines: FieldLine[] }) => {
  const pieces = j.pieces ?? [];
  const known = new Set(pieces.map((p) => p.id));
  const parts = pieces.map((p) => ({ piece: p as FieldPiece | null, lines: j.lines.filter((l) => l.piece === p.id) }));
  const rest = j.lines.filter((l) => !l.piece || !known.has(l.piece));
  if (rest.length) parts.push({ piece: null, lines: rest });
  return parts.map((x) => ({ ...x, total: Math.round(x.lines.reduce((t, l) => t + l.qty * l.unit_price, 0) * 100) / 100 }));
};
export interface FieldRequest { id: string; amount: number; reason: string; status: 'waiting' | 'paid' | 'refused'; by: string; at: string; payment: string | null; note?: string }
export interface FieldPayment { id: string; amount: number; method: PayMethod; ref: string; date: string; proof: string[]; request: string | null; by: string; at: string; note?: string }
export interface FieldEbm { id: string; number: string; date: string; what: string; amount: number; file: string; by: string; by_id: string | null; at: string }
export interface FieldJob {
  id: string;
  job_no: string;
  /** One or more FieldKind values joined by commas. */
  kind: string;
  /** The pieces of the job (empty for jobs made before pieces). */
  pieces: FieldPiece[];
  client: string;
  details: string;
  site: string;
  so_number: string;
  in_charge: string;
  in_charge_phone: string;
  start_date: string;
  days: number;
  lines: FieldLine[];
  files: string[];
  requests: FieldRequest[];
  payments: FieldPayment[];
  ebms: FieldEbm[];
  cost_total: number;
  ebm_needed: number;
  paid_total: number;
  ebm_total: number;
  status: 'pending' | 'rejected' | 'approved' | 'done';
  decided_by_name: string;
  decided_at: string | null;
  decide_note: string;
  done_at: string | null;
  updates: { at: string; note: string; by: string }[];
  cancelled: boolean;
  cancelled_at: string | null;
  cancelled_by_name: string;
  cancel_reason: string;
  created_by: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}
const r2 = (n: number) => Math.round(n * 100) / 100;
/** The money of a field job: what is left to pay and the EBM still to collect. */
export function fieldMoney(j: Pick<FieldJob, 'lines' | 'payments' | 'ebms' | 'requests'>) {
  const cost = r2(j.lines.reduce((t, l) => t + l.qty * l.unit_price, 0));
  const ebmNeeded = r2(j.lines.filter((l) => l.ebm === 'needed').reduce((t, l) => t + l.qty * l.unit_price, 0));
  const paid = r2(j.payments.reduce((t, p) => t + p.amount, 0));
  const ebm = r2(j.ebms.reduce((t, e) => t + e.amount, 0));
  const asked = r2(j.requests.filter((q) => q.status === 'waiting').reduce((t, q) => t + q.amount, 0));
  return { cost, ebmNeeded, paid, ebm, asked, toPay: Math.max(0, r2(cost - paid)), ebmLeft: Math.max(0, r2(ebmNeeded - ebm)) };
}

/** One line of a stock purchase: an item already in stock (item_id) or a new one. */
export interface PurchaseLine { id: string; item_id: string | null; name: string; gsm: string; size: string; category: Category; unit: Unit; qty: number; unit_price: number; received: number | null }
export interface Purchase {
  id: string;
  pr_no: string;
  supplier: string;
  supplier_phone: string;
  notes: string;
  lines: PurchaseLine[];
  files: string[];
  payments: FieldPayment[];
  ebms: FieldEbm[];
  cost_total: number;
  paid_total: number;
  ebm_total: number;
  status: 'pending' | 'rejected' | 'approved' | 'received';
  decided_by_name: string;
  decided_at: string | null;
  decide_note: string;
  received_by_name: string;
  received_at: string | null;
  updates: { at: string; note: string; by: string }[];
  cancelled: boolean;
  cancelled_at: string | null;
  cancelled_by_name: string;
  cancel_reason: string;
  created_by: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}
/** Money of a purchase (received qty once received). */
export function purchaseMoney(p: Pick<Purchase, 'lines' | 'payments' | 'ebms'>) {
  const cost = r2(p.lines.reduce((t, l) => t + (l.received ?? l.qty) * l.unit_price, 0));
  const paid = r2(p.payments.reduce((t, x) => t + x.amount, 0));
  const ebm = r2(p.ebms.reduce((t, e) => t + e.amount, 0));
  return { cost, paid, ebm, toPay: Math.max(0, r2(cost - paid)), ebmLeft: Math.max(0, r2(cost - ebm)) };
}

export interface SpecialJob {
  id: string;
  kind: SpecialKind;
  client: string;
  job: string;
  job_date: string; // YYYY-MM-DD
  lines: SpecialLine[];
  sqm: number;
  reason: string;
  photos: string[]; // screenshots (storage paths)
  stage: SpecialStage;
  updates: SpecialUpdate[];
  status: RequestStatus;
  decided_by: string | null;
  decided_by_name: string;
  decided_at: string | null;
  decide_note: string;
  invoiced: boolean;
  invoice_no: string;
  invoiced_by_name: string;
  invoiced_at: string | null;
  created_by: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  /** Deleted jobs are kept, with who deleted them, when and why. */
  deleted?: boolean;
  deleted_at?: string | null;
  deleted_by_name?: string;
  delete_reason?: string;
}

/** Square metres of a job's sizes, to 2 decimals. */
export const specialSqm = (lines: SpecialLine[]) =>
  Math.round(lines.reduce((t, l) => t + (l.width_cm * l.height_cm * l.qty) / 10000, 0) * 100) / 100;

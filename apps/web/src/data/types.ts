import type { Category, Count, FieldJob, Purchase, PurchaseLine, FieldLine, FieldPiece, Item, Member, Move, PayMethod, Report, Role, SoJob, SoStep, SoTask, SpecialJob, SpecialKind, SpecialLine, SpecialStage, SqmMaterial, StockRequest, Unit } from '@fca/core';

export interface Snapshot {
  items: Item[];
  moves: Move[]; // newest first
  requests: StockRequest[]; // newest first
  reports: Report[]; // newest first
  members: Member[];
  sqmMaterials: SqmMaterial[]; // job calculator materials
  specialJobs: SpecialJob[]; // complimentary / no sales order jobs, newest first
  soJobs: SoJob[]; // sales order jobs, newest first
  fieldJobs: FieldJob[]; // field jobs (outsourced), newest first
  purchases: Purchase[]; // stock purchases, newest first
}

export const emptySnapshot = (): Snapshot => ({ items: [], moves: [], requests: [], reports: [], members: [], sqmMaterials: [], specialJobs: [], soJobs: [], fieldJobs: [], purchases: [] });

export interface ItemFields {
  name: string;
  size: string;
  category: Category;
  unit: Unit;
  min_level: number;
  note: string;
}

export interface ImportRow extends ItemFields {
  qty: number;
  counts: Count[];
}

// Every change is an "op" with an id made on the device, so an op that is
// sent twice (e.g. after the internet comes back) is only saved once.
export type Op =
  | { kind: 'move'; id: string; at: string; item_id: string; type: 'in' | 'out' | 'adjust'; qty: number; metres: number | null; client: string; job: string; note: string }
  | { kind: 'stocktake'; id: string; date: string; counts: { item_id: string; qty: number }[] }
  | { kind: 'saveItem'; id: string; item_id: string | null; fields: ItemFields; qty: number }
  | { kind: 'removeItem'; id: string; item_id: string; reason: string }
  | { kind: 'void'; id: string; move_id: string; reason: string }
  | { kind: 'request'; id: string; item_id: string; qty: number; client: string; job: string; note: string }
  | { kind: 'decide'; id: string; request_id: string; approve: boolean }
  | { kind: 'setRole'; id: string; user_id: string; role: Role }
  | { kind: 'approveMember'; id: string; user_id: string; approve: boolean }
  | { kind: 'import'; id: string; rows: ImportRow[] }
  | { kind: 'saveSqmMaterials'; id: string; materials: SqmMaterial[] }
  | { kind: 'saveSpecial'; id: string; job_id: string; fields: SpecialFields }
  | { kind: 'specialStage'; id: string; job_id: string; stage: SpecialStage; note: string; at: string }
  | { kind: 'decideSpecial'; id: string; job_id: string; approve: boolean; note: string }
  | { kind: 'invoiceSpecial'; id: string; job_id: string; invoiced: boolean; invoice_no: string }
  | { kind: 'deleteSpecial'; id: string; job_id: string; reason: string }
  | { kind: 'saveSo'; id: string; job_id: string; fields: SoFields }
  | { kind: 'soStep'; id: string; job_id: string; step: SoStep; note: string; delivery_note: string; at: string }
  | { kind: 'soTask'; id: string; job_id: string; task: SoTask; done: boolean }
  | { kind: 'cancelSo'; id: string; job_id: string; reason: string }
  | { kind: 'saveField'; id: string; job_id: string; job: FieldFields; reason: string }
  | { kind: 'fieldDecide'; id: string; job_id: string; approve: boolean; note: string }
  | { kind: 'fieldAsk'; id: string; job_id: string; req_id: string; amount: number; reason: string }
  | { kind: 'fieldAskSet'; id: string; job_id: string; req_id: string; amount: number; refuse: boolean; note: string }
  | { kind: 'fieldPay'; id: string; job_id: string; pay_id: string; req_id: string | null; amount: number; method: PayMethod; ref: string; date: string; proof: string[] }
  | { kind: 'fieldPaySet'; id: string; job_id: string; pay_id: string; amount: number; note: string }
  | { kind: 'fieldEbm'; id: string; job_id: string; ebm_id: string; number: string; date: string; what: string; amount: number; file: string }
  | { kind: 'fieldEbmRemove'; id: string; job_id: string; ebm_id: string; note: string }
  | { kind: 'fieldDone'; id: string; job_id: string }
  | { kind: 'cancelField'; id: string; job_id: string; reason: string }
  | { kind: 'savePurchase'; id: string; pr_id: string; purchase: PurchaseFields; reason: string }
  | { kind: 'purchaseDecide'; id: string; pr_id: string; approve: boolean; note: string }
  | { kind: 'purchasePay'; id: string; pr_id: string; pay_id: string; amount: number; method: PayMethod; ref: string; date: string; proof: string[] }
  | { kind: 'purchasePaySet'; id: string; pr_id: string; pay_id: string; amount: number; note: string }
  | { kind: 'purchaseReceive'; id: string; pr_id: string; received: Record<string, number>; note: string }
  | { kind: 'purchaseEbm'; id: string; pr_id: string; ebm_id: string; number: string; date: string; amount: number; file: string }
  | { kind: 'purchaseEbmRemove'; id: string; pr_id: string; ebm_id: string }
  | { kind: 'cancelPurchase'; id: string; pr_id: string; reason: string };

export interface PurchaseFields {
  supplier: string;
  supplier_phone: string;
  notes: string;
  lines: Omit<PurchaseLine, 'received'>[];
  files: string[];
}

export interface FieldFields {
  /** One or more FieldKind values joined by commas. */
  kind: string;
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
}

export interface SoFields {
  so_number: string;
  client: string;
  job: string;
  due_date: string | null;
  sample: boolean;
  tasks: SoTask[];
  files: string[];
  notes: string;
}

export interface SpecialFields {
  kind: SpecialKind;
  client: string;
  job: string;
  job_date: string;
  lines: SpecialLine[];
  reason: string;
  photos: string[];
}

/** Ops that need the internet right away (not queued offline). */
export const ONLINE_ONLY: Op['kind'][] = ['setRole', 'approveMember', 'import'];

export interface AiProposal {
  tool_use_id: string;
  item_id: string;
  type: 'in' | 'out';
  qty: number;
  metres: number | null;
  client: string;
  job: string;
  note: string;
}

export interface AiReply {
  text: string;
  proposals: AiProposal[];
  /** Raw assistant content, sent back unchanged with the next question. */
  assistant_content: unknown[];
}

export type AiMessage = { role: 'user' | 'assistant'; content: unknown };

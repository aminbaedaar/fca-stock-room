import { can, CATEGORIES, purchaseMoney, UNITS, type Purchase, fieldMoney, FIELD_GROUPS, FIELD_KINDS, fieldKinds, fieldKindValue, fieldPieceName, itemLabel, kigaliDay, round, SO_TASKS, specialSqm, type FieldJob, type Item, type Member, type Move, type Permission, type SoJob, type SoTask, type SpecialJob } from '@fca/core';
import { fmtDate } from '@fca/core';
import type { Op, Snapshot } from './types';

// Applies an op to a snapshot using the same rules as the database functions
// in supabase/migrations/0002_functions.sql. Used for demo mode and to show
// changes instantly (also while offline) before the server confirms them.

export class OpError extends Error {}

function require(me: Member, perm: Permission) {
  if (!can(me.role, perm)) throw new OpError(`Your role is not allowed to do this (${perm}).`);
}

const clean = (s: string | undefined, n: number) => (s ?? '').trim().slice(0, n);
const nameOf = (me: Member) => me.name || me.email;

function newMove(me: Member, p: Partial<Move> & Pick<Move, 'id' | 'type'>): Move {
  return {
    at: new Date().toISOString(),
    item_id: null,
    item_name: '',
    unit: '',
    delta: 0,
    metres: null,
    balance: null,
    client: '',
    job: '',
    note: '',
    user_id: me.user_id,
    user_name: nameOf(me),
    voided: false,
    voided_by: null,
    voided_at: null,
    ...p,
  };
}

function setItem(s: Snapshot, item: Item): Snapshot {
  return { ...s, items: s.items.map((i) => (i.id === item.id ? item : i)) };
}

function applyStock(s: Snapshot, me: Member, id: string, itemId: string, type: Move['type'], delta: number, extra: Partial<Move>): Snapshot {
  const item = s.items.find((i) => i.id === itemId && i.active);
  if (!item) throw new OpError('Item not found.');
  if (item.qty + delta < -1e-9) throw new OpError(`Not enough stock: only ${round(item.qty, 3)} ${item.unit} of ${itemLabel(item)} left.`);
  const updated = { ...item, qty: round(item.qty + delta, 3), updated_at: new Date().toISOString() };
  const move = newMove(me, { id, type, item_id: item.id, item_name: itemLabel(updated), unit: item.unit, delta: round(delta, 3), balance: updated.qty, ...extra });
  return { ...setItem(s, updated), moves: [move, ...s.moves] };
}

export function applyOp(s: Snapshot, op: Op, me: Member): Snapshot {
  switch (op.kind) {
    case 'move': {
      if (s.moves.some((m) => m.id === op.id)) return s;
      if (op.type === 'adjust') {
        require(me, 'adjust');
        if (!op.qty) throw new OpError('Enter a change other than 0.');
        if (!op.note.trim()) throw new OpError('Please give a reason for the adjustment.');
      } else {
        require(me, 'stock');
        if (!(op.qty > 0)) throw new OpError('Enter a quantity above 0.');
      }
      const delta = op.type === 'out' ? -op.qty : op.qty;
      const at = op.at && op.at < new Date().toISOString() ? op.at : new Date().toISOString();
      return applyStock(s, me, op.id, op.item_id, op.type, delta, {
        at,
        metres: op.metres,
        client: clean(op.client, 120),
        job: clean(op.job, 120),
        note: clean(op.note, 500),
      });
    }

    case 'stocktake': {
      require(me, 'stocktake');
      if (s.moves.some((m) => m.id.startsWith(op.id))) return s;
      if (op.date > kigaliDay()) throw new OpError('Stock take date cannot be in the future.');
      let next = s;
      op.counts.forEach(({ item_id, qty }, n) => {
        if (!(qty >= 0)) throw new OpError('Counts must be 0 or more.');
        const item = next.items.find((i) => i.id === item_id && i.active);
        if (!item) return;
        const counts = [...item.counts.filter((c) => c.date !== op.date), { date: op.date, qty }].sort((a, b) => (a.date < b.date ? -1 : 1));
        const delta = round(qty - item.qty, 3);
        next = setItem(next, { ...item, counts, qty });
        if (delta !== 0) {
          const move = newMove(me, {
            id: `${op.id}-${n}`,
            type: 'count',
            item_id,
            item_name: itemLabel(item),
            unit: item.unit,
            delta,
            balance: qty,
            note: `Stock take ${fmtDate(op.date)}`,
          });
          next = { ...next, moves: [move, ...next.moves] };
        }
      });
      return next;
    }

    case 'saveItem': {
      require(me, 'items');
      if (s.moves.some((m) => m.id === op.id)) return s;
      const f = op.fields;
      if (!f.name.trim()) throw new OpError('Item name is required.');
      if (f.min_level < 0 || op.qty < 0) throw new OpError('Numbers must be 0 or more.');
      const now = new Date().toISOString();
      const fields = { ...f, name: clean(f.name, 120).toUpperCase(), size: clean(f.size, 40).toUpperCase(), note: clean(f.note, 500) };
      if (!op.item_id) {
        const item: Item = {
          id: `local-${op.id}`,
          ...fields,
          qty: op.qty,
          sort: Math.max(0, ...s.items.map((i) => i.sort)) + 1,
          active: true,
          created_at: now,
          updated_at: now,
          counts: [],
        };
        const move = newMove(me, { id: op.id, type: 'created', item_id: item.id, item_name: itemLabel(item), unit: item.unit, delta: item.qty, balance: item.qty, note: 'Item added' });
        return { ...s, items: [...s.items, item], moves: [move, ...s.moves] };
      }
      const old = s.items.find((i) => i.id === op.item_id && i.active);
      if (!old) throw new OpError('Item not found.');
      const item = { ...old, ...fields, updated_at: now };
      const changes: string[] = [];
      if (old.name !== item.name) changes.push(`name ${old.name} → ${item.name}`);
      if (old.size !== item.size) changes.push(`size ${old.size} → ${item.size}`);
      if (old.category !== item.category) changes.push(`category → ${item.category}`);
      if (old.unit !== item.unit) changes.push(`unit ${old.unit} → ${item.unit}`);
      if (old.min_level !== item.min_level) changes.push(`minimum ${old.min_level} → ${item.min_level}`);
      if (old.note !== item.note) changes.push('note');
      const move = newMove(me, { id: op.id, type: 'edit', item_id: item.id, item_name: itemLabel(item), unit: item.unit, balance: item.qty, note: `Edited: ${changes.join('; ') || 'no changes'}` });
      return { ...setItem(s, item), moves: [move, ...s.moves] };
    }

    case 'removeItem': {
      require(me, 'items');
      if (s.moves.some((m) => m.id === op.id)) return s;
      const item = s.items.find((i) => i.id === op.item_id && i.active);
      if (!item) throw new OpError('Item not found.');
      const move = newMove(me, { id: op.id, type: 'removed', item_id: item.id, item_name: itemLabel(item), unit: item.unit, balance: item.qty, note: clean(op.reason, 500) || 'Item removed' });
      return { ...setItem(s, { ...item, active: false }), moves: [move, ...s.moves] };
    }

    case 'void': {
      require(me, 'void');
      if (s.moves.some((m) => m.id === op.id)) return s;
      const reason = clean(op.reason, 300);
      if (reason.length < 3) throw new OpError('Write the reason for reversing this movement.');
      const orig = s.moves.find((m) => m.id === op.move_id);
      if (!orig) throw new OpError('Movement not found.');
      if (orig.voided) throw new OpError('This movement is already reversed.');
      if (!['in', 'out', 'adjust', 'count'].includes(orig.type)) throw new OpError('Only stock in, out, adjust and count movements can be reversed.');
      const item = s.items.find((i) => i.id === orig.item_id);
      if (!item) throw new OpError('Item not found.');
      if (item.qty - orig.delta < -1e-9) throw new OpError(`Cannot reverse: stock would go below 0 (${item.qty} ${item.unit} left).`);
      const updated = { ...item, qty: round(item.qty - orig.delta, 3) };
      const now = new Date().toISOString();
      const move = newMove(me, {
        id: op.id,
        type: 'void',
        item_id: item.id,
        item_name: itemLabel(item),
        unit: item.unit,
        delta: -orig.delta,
        balance: updated.qty,
        client: orig.client,
        job: orig.job,
        note: `Reversed ${orig.type} of ${fmtDate(orig.at)}. Reason: ${reason}`,
      });
      const moves = s.moves.map((m) => (m.id === orig.id ? { ...m, voided: true, voided_by: me.user_id, voided_at: now } : m));
      return { ...setItem(s, updated), moves: [move, ...moves] };
    }

    case 'request': {
      require(me, 'request');
      if (s.requests.some((r) => r.id === op.id)) return s;
      if (!(op.qty > 0)) throw new OpError('Enter a quantity above 0.');
      const item = s.items.find((i) => i.id === op.item_id && i.active);
      if (!item) throw new OpError('Item not found.');
      return {
        ...s,
        requests: [
          {
            id: op.id,
            created_at: new Date().toISOString(),
            item_id: item.id,
            item_name: itemLabel(item),
            qty: op.qty,
            unit: item.unit,
            client: clean(op.client, 120),
            job: clean(op.job, 120),
            note: clean(op.note, 500),
            requested_by: me.user_id,
            requested_by_name: nameOf(me),
            status: 'pending',
            decided_by: null,
            decided_by_name: '',
            decided_at: null,
          },
          ...s.requests,
        ],
      };
    }

    case 'decide': {
      require(me, 'approve');
      const req = s.requests.find((r) => r.id === op.request_id);
      if (!req) throw new OpError('Request not found.');
      if (req.status !== 'pending') {
        if (s.moves.some((m) => m.id === op.id) || (req.status === 'rejected' && !op.approve)) return s;
        throw new OpError(`This request was already ${req.status}.`);
      }
      let next = s;
      if (op.approve) {
        next = applyStock(s, me, op.id, req.item_id, 'out', -req.qty, {
          client: req.client,
          job: req.job,
          note: `Request by ${req.requested_by_name}${req.note ? `: ${req.note}` : ''}`,
        });
      }
      const decided = { ...req, status: op.approve ? 'approved' : 'rejected', decided_by: me.user_id, decided_by_name: nameOf(me), decided_at: new Date().toISOString() } as const;
      return { ...next, requests: next.requests.map((r) => (r.id === req.id ? decided : r)) };
    }

    case 'setRole': {
      require(me, 'roles');
      const target = s.members.find((m) => m.user_id === op.user_id);
      if (!target) throw new OpError('User not found.');
      if (op.role !== 'admin' && target.role === 'admin' && s.members.filter((m) => m.role === 'admin').length <= 1)
        throw new OpError('There must always be at least one Admin.');
      return { ...s, members: s.members.map((m) => (m.user_id === op.user_id ? { ...m, role: op.role } : m)) };
    }

    case 'approveMember': {
      require(me, 'roles');
      const target = s.members.find((m) => m.user_id === op.user_id);
      if (!target) throw new OpError('User not found.');
      if (!op.approve && target.user_id === me.user_id) throw new OpError('You cannot block yourself.');
      if (!op.approve && target.role === 'admin' && s.members.filter((m) => m.role === 'admin' && m.approved !== false).length <= 1)
        throw new OpError('There must always be at least one Admin.');
      return { ...s, members: s.members.map((m) => (m.user_id === op.user_id ? { ...m, approved: op.approve } : m)) };
    }

    case 'saveSqmMaterials': {
      require(me, 'items');
      if (!op.materials.length) throw new OpError('The materials list cannot be empty.');
      if (op.materials.some((m) => !m.name.trim())) throw new OpError('Every material needs a name.');
      return { ...s, sqmMaterials: op.materials.map((m) => ({ ...m, name: clean(m.name, 80) })) };
    }

    case 'saveSpecial': {
      require(me, 'special');
      const f = op.fields;
      const client = clean(f.client, 120);
      const reason = clean(f.reason, 500);
      if (!['complimentary', 'no_sales_order'].includes(f.kind)) throw new OpError('Choose Complimentary or No sales order.');
      if (!client) throw new OpError('Enter the client name.');
      if (reason.length < 3) throw new OpError('Please write the reason.');
      if (!f.job_date) throw new OpError('Enter the job date.');
      if (!f.lines.length) throw new OpError('Add at least one size.');
      if (f.lines.length > 50) throw new OpError('At most 50 sizes per job.');
      if (f.lines.some((l) => !(l.width_cm > 0 && l.height_cm > 0))) throw new OpError('Every size needs a width and height above 0.');
      if (f.lines.some((l) => !(l.qty >= 1))) throw new OpError('Quantity must be 1 or more.');
      if (f.photos.length > 6) throw new OpError('At most 6 screenshots per job.');
      const lines = f.lines.map((l) => ({ material: clean(l.material, 80), width_cm: round(l.width_cm, 1), height_cm: round(l.height_cm, 1), qty: Math.round(l.qty) }));
      const fields = { kind: f.kind, client, job: clean(f.job, 120), job_date: f.job_date, lines, reason, photos: [...f.photos], sqm: specialSqm(lines) };
      const now = new Date().toISOString();
      const old = s.specialJobs.find((j) => j.id === op.job_id);
      if (!old) {
        const job: SpecialJob = {
          id: op.job_id, ...fields, stage: 'not_started', updates: [], status: 'pending',
          decided_by: null, decided_by_name: '', decided_at: null, decide_note: '',
          invoiced: false, invoice_no: '', invoiced_by_name: '', invoiced_at: null,
          created_by: me.user_id, created_by_name: nameOf(me), created_at: now, updated_at: now,
        };
        return { ...s, specialJobs: [job, ...s.specialJobs] };
      }
      if (old.deleted) throw new OpError('This job was deleted and cannot be changed.');
      if (old.created_by !== me.user_id) throw new OpError('Only the person who made this job can change it.');
      const same = JSON.stringify([old.kind, old.client, old.job, old.job_date, old.lines, old.reason, old.photos ?? []]) === JSON.stringify([fields.kind, fields.client, fields.job, fields.job_date, fields.lines, fields.reason, fields.photos]);
      if (same) return s;
      const job: SpecialJob = { ...old, ...fields, updated_at: now, status: 'pending', decided_by: null, decided_by_name: '', decided_at: null, decide_note: '' };
      return { ...s, specialJobs: s.specialJobs.map((j) => (j.id === job.id ? job : j)) };
    }

    case 'specialStage': {
      require(me, 'special');
      const old = s.specialJobs.find((j) => j.id === op.job_id);
      if (!old) throw new OpError('Job not found.');
      if (old.deleted) throw new OpError('This job was deleted and cannot be changed.');
      if (old.created_by !== me.user_id) throw new OpError('Only the person who made this job can update it.');
      const at = op.at < new Date().toISOString() ? op.at : new Date().toISOString();
      if (old.updates.some((u) => u.at === at)) return s;
      const job: SpecialJob = { ...old, stage: op.stage, updates: [...old.updates, { at, stage: op.stage, note: clean(op.note, 300), by: nameOf(me) }], updated_at: new Date().toISOString() };
      return { ...s, specialJobs: s.specialJobs.map((j) => (j.id === job.id ? job : j)) };
    }

    case 'decideSpecial': {
      require(me, 'approve_special');
      const old = s.specialJobs.find((j) => j.id === op.job_id);
      if (!old) throw new OpError('Job not found.');
      if (old.deleted) throw new OpError('This job was deleted and cannot be changed.');
      if (old.status !== 'pending') {
        if (old.status === (op.approve ? 'approved' : 'rejected')) return s;
        throw new OpError(`This job was already ${old.status}.`);
      }
      if (!op.approve && clean(op.note, 300).length < 3) throw new OpError('Please write why it is rejected.');
      const job: SpecialJob = { ...old, status: op.approve ? 'approved' : 'rejected', decided_by: me.user_id, decided_by_name: nameOf(me), decided_at: new Date().toISOString(), decide_note: clean(op.note, 300) };
      return { ...s, specialJobs: s.specialJobs.map((j) => (j.id === job.id ? job : j)) };
    }

    case 'invoiceSpecial': {
      require(me, 'approve_special');
      const old = s.specialJobs.find((j) => j.id === op.job_id);
      if (!old) throw new OpError('Job not found.');
      if (old.deleted) throw new OpError('This job was deleted and cannot be changed.');
      if (old.status !== 'approved') throw new OpError('Only approved jobs can be marked invoiced.');
      const job: SpecialJob = op.invoiced
        ? { ...old, invoiced: true, invoice_no: clean(op.invoice_no, 60), invoiced_by_name: nameOf(me), invoiced_at: new Date().toISOString() }
        : { ...old, invoiced: false, invoice_no: '', invoiced_by_name: '', invoiced_at: null };
      return { ...s, specialJobs: s.specialJobs.map((j) => (j.id === job.id ? job : j)) };
    }

    case 'deleteSpecial': {
      require(me, 'special');
      const old = s.specialJobs.find((j) => j.id === op.job_id);
      if (!old) throw new OpError('Job not found.');
      if (old.created_by !== me.user_id) throw new OpError('Only the person who made this job can delete it.');
      if (old.deleted) return s;
      if (old.status === 'approved') throw new OpError('An approved job cannot be deleted.');
      const reason = clean(op.reason, 300);
      if (reason.length < 3) throw new OpError('Please write why the job is deleted.');
      const job: SpecialJob = { ...old, deleted: true, deleted_at: new Date().toISOString(), deleted_by_name: nameOf(me), delete_reason: reason };
      return { ...s, specialJobs: s.specialJobs.map((j) => (j.id === job.id ? job : j)) };
    }

    case 'saveSo': {
      require(me, 'special');
      const f = op.fields;
      const so_number = clean(f.so_number, 60);
      const client = clean(f.client, 120);
      if (!so_number) throw new OpError('Enter the sales order number.');
      if (!client) throw new OpError('Enter the client name.');
      if (f.files.length > 10) throw new OpError('At most 10 files per job.');
      const old = s.soJobs.find((j) => j.id === op.job_id);
      const names = [...new Set(f.tasks)];
      if (names.some((t) => !(t in SO_TASKS))) throw new OpError('Unknown production task.');
      const tasks = names.map((t: SoTask) => old?.tasks.find((x) => x.task === t) ?? { task: t, done: false, by: '', at: null });
      const fields = { so_number, client, job: clean(f.job, 200), due_date: f.due_date || null, sample: f.sample, tasks, files: [...f.files], notes: clean(f.notes, 1000) };
      const now = new Date().toISOString();
      if (!old) {
        const job: SoJob = {
          id: op.job_id, ...fields, step: 'artwork', delivery_note: '', updates: [{ at: now, step: 'artwork', note: 'Job added', by: nameOf(me) }],
          cancelled: false, cancelled_at: null, cancelled_by_name: '', cancel_reason: '',
          created_by: me.user_id, created_by_name: nameOf(me), created_at: now, updated_at: now,
        };
        return { ...s, soJobs: [job, ...s.soJobs] };
      }
      if (old.cancelled) throw new OpError('This job was cancelled and cannot be changed.');
      if (old.created_by !== me.user_id && !can(me.role, 'approve')) throw new OpError('Only the person who made this job or a Manager can change its details.');
      if (!f.sample && (old.step === 'sample' || old.step === 'sample_ok')) throw new OpError('This job is at the sample step. Move it on first.');
      return { ...s, soJobs: s.soJobs.map((j) => (j.id === old.id ? { ...old, ...fields, updated_at: now } : j)) };
    }

    case 'soStep': {
      require(me, 'special');
      const old = s.soJobs.find((j) => j.id === op.job_id);
      if (!old) throw new OpError('Job not found.');
      if (old.cancelled) throw new OpError('This job was cancelled and cannot be changed.');
      const at = op.at < new Date().toISOString() ? op.at : new Date().toISOString();
      if (old.updates.some((u) => u.at === at)) return s;
      if (!old.sample && (op.step === 'sample' || op.step === 'sample_ok')) throw new OpError('This job goes straight to printing (no sample). Edit the job to add a sample.');
      const dn = clean(op.delivery_note, 60) || old.delivery_note;
      if (op.step === 'done' && !dn) throw new OpError('Enter the delivery note number to finish the job.');
      const job: SoJob = { ...old, step: op.step, delivery_note: dn, updates: [...old.updates, { at, step: op.step, note: clean(op.note, 300), by: nameOf(me) }], updated_at: new Date().toISOString() };
      return { ...s, soJobs: s.soJobs.map((j) => (j.id === job.id ? job : j)) };
    }

    case 'soTask': {
      require(me, 'special');
      const old = s.soJobs.find((j) => j.id === op.job_id);
      if (!old) throw new OpError('Job not found.');
      if (old.cancelled) throw new OpError('This job was cancelled and cannot be changed.');
      const t = old.tasks.find((x) => x.task === op.task);
      if (!t) throw new OpError('This job has no such task.');
      if (t.done === op.done) return s;
      const tasks = old.tasks.map((x) => (x.task === op.task ? { task: op.task, done: op.done, by: op.done ? nameOf(me) : '', at: op.done ? new Date().toISOString() : null } : x));
      return { ...s, soJobs: s.soJobs.map((j) => (j.id === old.id ? { ...old, tasks, updated_at: new Date().toISOString() } : j)) };
    }

    case 'cancelSo': {
      require(me, 'special');
      const old = s.soJobs.find((j) => j.id === op.job_id);
      if (!old) throw new OpError('Job not found.');
      if (old.cancelled) return s;
      if (old.created_by !== me.user_id && !can(me.role, 'approve')) throw new OpError('Only the person who made this job or a Manager can cancel it.');
      const reason = clean(op.reason, 300);
      if (reason.length < 3) throw new OpError('Please write why the job is cancelled.');
      const job: SoJob = { ...old, cancelled: true, cancelled_at: new Date().toISOString(), cancelled_by_name: nameOf(me), cancel_reason: reason };
      return { ...s, soJobs: s.soJobs.map((j) => (j.id === job.id ? job : j)) };
    }

    case 'saveField': {
      require(me, 'field');
      const f = op.job;
      const fp = f.pieces ?? [];
      if (fp.length > 20) throw new OpError('At most 20 pieces per job.');
      const pieces = fp.map((p) => {
        if (!p.id || !(p.kind in FIELD_KINDS)) throw new OpError('Choose the type of every piece.');
        const qty = Math.round(Number(p.qty));
        if (!(qty >= 1 && qty <= 1000)) throw new OpError('Number of pieces must be 1 to 1000.');
        return { id: p.id.slice(0, 40), kind: p.kind, size: clean(p.size, 80), qty };
      });
      if (new Set(pieces.map((p) => p.id)).size !== pieces.length) throw new OpError('Pieces are not valid.');
      const kind = pieces.length ? fieldKindValue(pieces.map((p) => p.kind)) : fieldKindValue(fieldKinds(f.kind));
      if (!kind || (!pieces.length && f.kind.split(',').some((k) => !(k.trim() in FIELD_KINDS)))) throw new OpError('Choose the type of job.');
      const client = clean(f.client, 120);
      const in_charge = clean(f.in_charge, 120);
      if (!client) throw new OpError('Enter the client of the job.');
      if (!in_charge) throw new OpError('Enter the person in charge (who does the job).');
      if (!f.start_date) throw new OpError('Enter the start date of the job.');
      if (!(f.days >= 1 && f.days <= 365)) throw new OpError('Days of the job must be 1 to 365.');
      if (f.files.length > 20) throw new OpError('At most 20 pictures per job.');
      if (!f.lines.length) throw new OpError('Add at least one line (item, pasting, labour or transport).');
      if (f.lines.length > 60) throw new OpError('At most 60 lines per job.');
      const lines = f.lines.map((l) => {
        const what = clean(l.what, 160);
        if (!(l.group in FIELD_GROUPS)) throw new OpError('Lines are not valid.');
        if (!what) throw new OpError('Every line needs a name (what it is for).');
        if (!(l.qty > 0 && l.qty <= 1e6)) throw new OpError(`Quantity of ${what} must be more than 0.`);
        if (!(l.unit_price >= 0 && l.unit_price <= 1e10)) throw new OpError(`Price of ${what} is not valid.`);
        if (l.piece && !pieces.some((p) => p.id === l.piece)) throw new OpError('Lines are not valid.');
        const { piece, ...rest } = l;
        return { ...rest, ...(piece ? { piece } : {}), what, qty: round(l.qty, 2), unit_price: round(l.unit_price, 2) };
      });
      const fields = {
        kind, pieces, client, in_charge, details: clean(f.details, 1000), site: clean(f.site, 200), so_number: clean(f.so_number, 60),
        in_charge_phone: clean(f.in_charge_phone, 40), start_date: f.start_date, days: Math.round(f.days), lines, files: [...f.files],
      };
      const now = new Date().toISOString();
      const old = s.fieldJobs.find((j) => j.id === op.job_id);
      if (!old) {
        const year = kigaliDay().slice(0, 4);
        const job: FieldJob = withTotals({
          id: op.job_id, job_no: `FJ-${year}-${String(s.fieldJobs.length + 1).padStart(4, '0')}`, ...fields,
          requests: [], payments: [], ebms: [], cost_total: 0, ebm_needed: 0, paid_total: 0, ebm_total: 0,
          status: 'pending', decided_by_name: '', decided_at: null, decide_note: '', done_at: null,
          updates: [{ at: now, note: 'Job sent for approval', by: nameOf(me) }],
          cancelled: false, cancelled_at: null, cancelled_by_name: '', cancel_reason: '',
          created_by: me.user_id, created_by_name: nameOf(me), created_at: now, updated_at: now,
        });
        return { ...s, fieldJobs: [job, ...s.fieldJobs] };
      }
      if (old.cancelled) throw new OpError('This job was cancelled and cannot be changed.');
      if (old.status === 'done') throw new OpError('This job is finished and cannot be changed.');
      const fixer = old.status === 'rejected' && old.created_by === me.user_id;
      if (!fixer && !can(me.role, 'field_edit')) throw new OpError('Only Admin and Boss can change a job after it is sent.');
      const money = (q: number, p: number) => Math.round(q * p).toLocaleString('en-US');
      const diff = [
        ...lines.flatMap((l) => {
          const o = old.lines.find((x) => x.id === l.id);
          if (!o) return [`added ${l.what} ${money(l.qty, l.unit_price)}`];
          return o.qty !== l.qty || o.unit_price !== l.unit_price ? [`${l.what} ${money(o.qty, o.unit_price)} → ${money(l.qty, l.unit_price)}`] : [];
        }),
        ...old.lines.filter((o) => !lines.some((l) => l.id === o.id)).map((o) => `removed ${o.what}`),
        ...pieces.filter((p) => !(old.pieces ?? []).some((o) => o.id === p.id)).map((p) => `added piece ${fieldPieceName(p)}`),
        ...(old.pieces ?? []).filter((o) => !pieces.some((p) => p.id === o.id)).map((o) => `removed piece ${fieldPieceName(o)}`),
      ];
      const reason = clean(op.reason, 300);
      const note = fixer
        ? `Fixed and sent again${diff.length ? `: ${diff.join('; ')}` : ''}`
        : diff.length || reason ? `Changed${diff.length ? `: ${diff.join('; ')}` : ''}${reason ? ` · ${reason}` : ''}` : '';
      const job = withTotals({ ...old, ...fields, status: fixer ? 'pending' : old.status, updates: note ? [...old.updates, { at: now, note, by: nameOf(me) }] : old.updates, updated_at: now });
      return setField(s, job);
    }

    case 'fieldDecide': {
      require(me, 'approve');
      const old = getField(s, op.job_id, me);
      if ((op.approve && old.status === 'approved') || (!op.approve && old.status === 'rejected')) return s;
      if (old.status !== 'pending') throw new OpError('This job is not waiting for approval.');
      const note = clean(op.note, 300);
      if (!op.approve && note.length < 3) throw new OpError('Write why the job is sent back.');
      return setField(s, fieldNote({ ...old, status: op.approve ? 'approved' : 'rejected', decided_by_name: nameOf(me), decided_at: new Date().toISOString(), decide_note: note }, me, `${op.approve ? 'Approved' : 'Sent back'}${note ? `: ${note}` : ''}`));
    }

    case 'fieldAsk': {
      const old = getField(s, op.job_id, me);
      if (old.requests.some((r) => r.id === op.req_id)) return s;
      if (old.created_by !== me.user_id && !can(me.role, 'field_edit')) throw new OpError('Only the person who made this job, Admin or Boss can ask for money.');
      if (old.status !== 'approved') throw new OpError('Money can be asked for once the job is approved.');
      const reason = clean(op.reason, 200);
      if (!(op.amount > 0)) throw new OpError('Enter the amount.');
      if (!reason) throw new OpError('Write what the money is for.');
      const m = fieldMoney(old);
      const open = round(m.cost - m.paid - m.asked, 2);
      if (round(op.amount, 2) > open) throw new OpError(`That is more than what is left to pay (${fmtMoney(Math.max(open, 0))}).`);
      const at = new Date().toISOString();
      return setField(s, fieldNote({ ...old, requests: [...old.requests, { id: op.req_id, amount: round(op.amount, 2), reason, status: 'waiting', by: nameOf(me), at, payment: null }] }, me, `Money asked: ${fmtMoney(op.amount)} · ${reason}`));
    }

    case 'fieldAskSet': {
      require(me, 'field_edit');
      const old = getField(s, op.job_id, me);
      const r = old.requests.find((x) => x.id === op.req_id);
      if (!r) throw new OpError('Request not found.');
      if (r.status !== 'waiting') throw new OpError(`This request is already ${r.status}.`);
      if (!op.refuse && !(op.amount > 0)) throw new OpError('Enter the amount.');
      const note = clean(op.note, 200);
      if (note.length < 3) throw new OpError('Write the reason for the change.');
      const requests = old.requests.map((x) => (x.id === r.id ? (op.refuse ? { ...x, status: 'refused' as const, note } : { ...x, amount: round(op.amount, 2), note }) : x));
      return setField(s, fieldNote({ ...old, requests }, me, `${op.refuse ? `Money asked refused: ${fmtMoney(r.amount)}` : `Money asked changed: ${fmtMoney(r.amount)} → ${fmtMoney(op.amount)}`} · ${note}`));
    }

    case 'fieldPay': {
      require(me, 'field_pay');
      const old = getField(s, op.job_id, me);
      if (old.payments.some((p) => p.id === op.pay_id)) return s;
      if (old.status !== 'approved') throw new OpError('Only approved jobs can be paid.');
      if (!(op.amount > 0)) throw new OpError('Enter the amount paid.');
      const m = fieldMoney(old);
      if (round(op.amount, 2) > round(m.cost - m.paid, 2)) throw new OpError(`That is more than what is left to pay (${fmtMoney(m.toPay)}).`);
      if (!op.date) throw new OpError('Enter the date of the payment.');
      if (!op.proof.length) throw new OpError('Add the screenshot of the proof of payment.');
      if (op.proof.length > 5) throw new OpError('Proof files are not valid.');
      if (op.req_id && old.requests.find((r) => r.id === op.req_id)?.status !== 'waiting') throw new OpError('This money request is not waiting.');
      const ref = clean(op.ref, 100);
      const payment = { id: op.pay_id, amount: round(op.amount, 2), method: op.method, ref, date: op.date, proof: [...op.proof], request: op.req_id || null, by: nameOf(me), at: new Date().toISOString() };
      const requests = old.requests.map((r) => (r.id === op.req_id ? { ...r, status: 'paid' as const, payment: op.pay_id } : r));
      return setField(s, fieldNote({ ...old, payments: [...old.payments, payment], requests }, me, `Paid ${fmtMoney(op.amount)} to ${old.in_charge} by ${op.method === 'momo' ? 'MoMo' : op.method}${ref ? ` · ref ${ref}` : ''}`));
    }

    case 'fieldPaySet': {
      require(me, 'field_edit');
      const old = getField(s, op.job_id, me);
      const p = old.payments.find((x) => x.id === op.pay_id);
      if (!p) throw new OpError('Payment not found.');
      if (old.status === 'done') throw new OpError('This job is finished and cannot be changed.');
      if (!(op.amount > 0)) throw new OpError('Enter the amount.');
      const note = clean(op.note, 200);
      if (note.length < 3) throw new OpError('Write the reason for the change.');
      if (p.amount === round(op.amount, 2)) return s;
      const payments = old.payments.map((x) => (x.id === p.id ? { ...x, amount: round(op.amount, 2), note } : x));
      return setField(s, fieldNote({ ...old, payments }, me, `Payment changed: ${fmtMoney(p.amount)} → ${fmtMoney(op.amount)} · ${note}`));
    }

    case 'fieldEbm': {
      const old = getField(s, op.job_id, me);
      if (old.ebms.some((e) => e.id === op.ebm_id)) return s;
      if (old.status !== 'approved') throw new OpError('EBM receipts are added once the job is approved.');
      const number = clean(op.number, 60);
      if (!number) throw new OpError('Enter the EBM number.');
      if (!(op.amount > 0)) throw new OpError('Enter the EBM amount.');
      if (!op.date) throw new OpError('Enter the EBM date.');
      if (!op.file) throw new OpError('Add the photo of the EBM.');
      const ebm = { id: op.ebm_id, number, date: op.date, what: clean(op.what, 200), amount: round(op.amount, 2), file: op.file, by: nameOf(me), by_id: me.user_id, at: new Date().toISOString() };
      return setField(s, fieldNote({ ...old, ebms: [...old.ebms, ebm] }, me, `EBM ${number} added: ${fmtMoney(op.amount)}`));
    }

    case 'fieldEbmRemove': {
      const old = getField(s, op.job_id, me);
      const e = old.ebms.find((x) => x.id === op.ebm_id);
      if (!e) return s;
      if (old.status !== 'approved') throw new OpError('This job is finished and cannot be changed.');
      if (e.by_id !== me.user_id && !can(me.role, 'field_edit')) throw new OpError('Only the person who added this EBM, Admin or Boss can remove it.');
      const note = clean(op.note, 200);
      return setField(s, fieldNote({ ...old, ebms: old.ebms.filter((x) => x.id !== e.id) }, me, `EBM ${e.number} removed${note ? ` · ${note}` : ''}`));
    }

    case 'fieldDone': {
      const old = getField(s, op.job_id, me);
      if (old.status === 'done') return s;
      if (old.status !== 'approved') throw new OpError('The job must be approved first.');
      const m = fieldMoney(old);
      if (m.paid < m.cost) throw new OpError(`Not fully paid yet: ${fmtMoney(m.cost - m.paid)} still to pay.`);
      if (m.ebm < m.ebmNeeded) throw new OpError(`EBM still missing: ${fmtMoney(m.ebmNeeded - m.ebm)}.`);
      return setField(s, fieldNote({ ...old, status: 'done', done_at: new Date().toISOString() }, me, 'Finished'));
    }

    case 'cancelField': {
      require(me, 'field');
      const found = s.fieldJobs.find((j) => j.id === op.job_id);
      if (found?.cancelled) return s;
      const old = getField(s, op.job_id, me);
      if (old.status === 'done') throw new OpError('This job is finished and cannot be cancelled.');
      if (!can(me.role, 'field_edit') && !(old.created_by === me.user_id && (old.status === 'pending' || old.status === 'rejected')))
        throw new OpError('Only Admin and Boss can cancel an approved job.');
      const reason = clean(op.reason, 300);
      if (reason.length < 3) throw new OpError('Write why the job is cancelled.');
      return setField(s, { ...old, cancelled: true, cancelled_at: new Date().toISOString(), cancelled_by_name: nameOf(me), cancel_reason: reason });
    }

    case 'savePurchase': {
      require(me, 'stock');
      const f = op.purchase;
      const supplier = clean(f.supplier, 120);
      if (!supplier) throw new OpError('Enter the supplier name.');
      if (f.files.length > 10) throw new OpError('At most 10 files per purchase.');
      if (!f.lines.length) throw new OpError('Add at least one item to buy.');
      if (f.lines.length > 40) throw new OpError('At most 40 items per purchase.');
      const lines = f.lines.map((l) => {
        let base: Pick<Purchase['lines'][number], 'name' | 'size' | 'category' | 'unit'>;
        if (l.item_id) {
          const it = s.items.find((i) => i.id === l.item_id && i.active);
          if (!it) throw new OpError('An item on this purchase is no longer in the stock list.');
          base = { name: it.name, size: it.size, category: it.category, unit: it.unit };
        } else {
          const name = clean(l.name, 100).toUpperCase();
          if (!name) throw new OpError('Every line needs an item name.');
          if (!CATEGORIES.includes(l.category)) throw new OpError(`Choose the category of ${name}.`);
          if (!UNITS.includes(l.unit)) throw new OpError(`Choose the unit of ${name}.`);
          base = { name, size: clean(l.size, 40).toUpperCase(), category: l.category, unit: l.unit };
        }
        if (!(l.qty > 0 && l.qty <= 1e6)) throw new OpError(`Quantity of ${base.name} must be more than 0.`);
        if (!(l.unit_price >= 0 && l.unit_price <= 1e10)) throw new OpError(`Price of ${base.name} is not valid.`);
        return { id: l.id, item_id: l.item_id || null, ...base, gsm: clean(l.gsm, 20), qty: round(l.qty, 3), unit_price: round(l.unit_price, 2), received: null };
      });
      const fields = { supplier, supplier_phone: clean(f.supplier_phone, 40), notes: clean(f.notes, 1000), lines, files: [...f.files] };
      const now = new Date().toISOString();
      const old = s.purchases.find((p) => p.id === op.pr_id);
      if (!old) {
        const pr: Purchase = withPTotals({
          id: op.pr_id, pr_no: `PR-${kigaliDay().slice(0, 4)}-${String(s.purchases.length + 1).padStart(4, '0')}`, ...fields,
          payments: [], ebms: [], cost_total: 0, paid_total: 0, ebm_total: 0, status: 'pending',
          decided_by_name: '', decided_at: null, decide_note: '', received_by_name: '', received_at: null,
          updates: [{ at: now, note: 'Sent for approval', by: nameOf(me) }],
          cancelled: false, cancelled_at: null, cancelled_by_name: '', cancel_reason: '',
          created_by: me.user_id, created_by_name: nameOf(me), created_at: now, updated_at: now,
        });
        return { ...s, purchases: [pr, ...s.purchases] };
      }
      if (old.cancelled) throw new OpError('This purchase was cancelled and cannot be changed.');
      if (old.status === 'received') throw new OpError('This purchase is already received and cannot be changed.');
      const fixer = old.status === 'rejected' && old.created_by === me.user_id;
      if (!fixer && !can(me.role, 'field_edit')) throw new OpError('Only Admin and Boss can change a purchase after it is sent.');
      const diff = [
        ...lines.flatMap((l) => {
          const o = old.lines.find((x) => x.id === l.id);
          if (!o) return [`added ${l.name} ${fmtMoney(l.qty * l.unit_price)}`];
          return o.qty !== l.qty || o.unit_price !== l.unit_price ? [`${l.name} ${o.qty} x ${fmtMoney(o.unit_price)} → ${l.qty} x ${fmtMoney(l.unit_price)}`] : [];
        }),
        ...old.lines.filter((o) => !lines.some((l) => l.id === o.id)).map((o) => `removed ${o.name}`),
      ];
      const reason = clean(op.reason, 300);
      const note = fixer ? `Fixed and sent again${diff.length ? `: ${diff.join('; ')}` : ''}` : diff.length || reason ? `Changed${diff.length ? `: ${diff.join('; ')}` : ''}${reason ? ` · ${reason}` : ''}` : '';
      return setPurchase(s, { ...old, ...fields, status: fixer ? 'pending' : old.status, updates: note ? [...old.updates, { at: now, note, by: nameOf(me) }] : old.updates, updated_at: now });
    }

    case 'purchaseDecide': {
      require(me, 'field_edit');
      const old = getPurchase(s, op.pr_id, me);
      if ((op.approve && (old.status === 'approved' || old.status === 'received')) || (!op.approve && old.status === 'rejected')) return s;
      if (old.status !== 'pending') throw new OpError('This purchase is not waiting for approval.');
      const note = clean(op.note, 300);
      if (!op.approve && note.length < 3) throw new OpError('Write why the purchase is sent back.');
      return setPurchase(s, pNote({ ...old, status: op.approve ? 'approved' : 'rejected', decided_by_name: nameOf(me), decided_at: new Date().toISOString(), decide_note: note }, me, `${op.approve ? 'Approved' : 'Sent back'}${note ? `: ${note}` : ''}`));
    }

    case 'purchasePay': {
      require(me, 'field_pay');
      const old = getPurchase(s, op.pr_id, me);
      if (old.payments.some((p) => p.id === op.pay_id)) return s;
      if (old.status !== 'approved' && old.status !== 'received') throw new OpError('Only approved purchases can be paid.');
      if (!(op.amount > 0)) throw new OpError('Enter the amount paid.');
      const m = purchaseMoney(old);
      if (round(op.amount, 2) > round(m.cost - m.paid, 2)) throw new OpError(`That is more than what is left to pay (${fmtMoney(m.toPay)}).`);
      if (!op.date) throw new OpError('Enter the date of the payment.');
      if (!op.proof.length) throw new OpError('Add the screenshot of the proof of payment.');
      const ref = clean(op.ref, 100);
      const payment = { id: op.pay_id, amount: round(op.amount, 2), method: op.method, ref, date: op.date, proof: [...op.proof], request: null, by: nameOf(me), at: new Date().toISOString() };
      return setPurchase(s, pNote({ ...old, payments: [...old.payments, payment] }, me, `Paid ${fmtMoney(op.amount)} to ${old.supplier} by ${op.method === 'momo' ? 'MoMo' : op.method}${ref ? ` · ref ${ref}` : ''}`));
    }

    case 'purchasePaySet': {
      require(me, 'field_edit');
      const old = getPurchase(s, op.pr_id, me);
      const p = old.payments.find((x) => x.id === op.pay_id);
      if (!p) throw new OpError('Payment not found.');
      if (!(op.amount > 0)) throw new OpError('Enter the amount.');
      const note = clean(op.note, 200);
      if (note.length < 3) throw new OpError('Write the reason for the change.');
      if (p.amount === round(op.amount, 2)) return s;
      return setPurchase(s, pNote({ ...old, payments: old.payments.map((x) => (x.id === p.id ? { ...x, amount: round(op.amount, 2), note } : x)) }, me, `Payment changed: ${fmtMoney(p.amount)} → ${fmtMoney(op.amount)} · ${note}`));
    }

    case 'purchaseReceive': {
      require(me, 'stock');
      const old = getPurchase(s, op.pr_id, me);
      if (old.status === 'received') return s;
      if (old.status !== 'approved') throw new OpError('Only approved purchases can be received.');
      let next = s;
      const got: string[] = [];
      const lines = old.lines.map((l) => {
        const qty = op.received[l.id] ?? 0;
        if (!(qty >= 0 && qty <= 1e6)) throw new OpError(`Quantity received of ${l.name} is not valid.`);
        let itemId = l.item_id;
        if (qty > 0) {
          if (!itemId) {
            const now = new Date().toISOString();
            const gsm = l.gsm ? ` ${l.gsm.toUpperCase()}${/gsm/i.test(l.gsm) ? '' : 'GSM'}` : '';
            const item: Item = { id: `local-${op.id}-${l.id}`, name: `${l.name}${gsm}`.slice(0, 120), size: l.size, category: l.category, unit: l.unit, qty: 0, min_level: 0, note: `Added from ${old.pr_no}`, sort: Math.max(0, ...next.items.map((i) => i.sort)) + 1, active: true, created_at: now, updated_at: now, counts: [] };
            const created = newMove(me, { id: `${op.id}-new-${l.id}`, type: 'created', item_id: item.id, item_name: itemLabel(item), unit: item.unit, delta: 0, balance: 0, note: `Item added from ${old.pr_no}` });
            next = { ...next, items: [...next.items, item], moves: [created, ...next.moves] };
            itemId = item.id;
          }
          next = applyStock(next, me, `${op.id}-in-${l.id}`, itemId, 'in', qty, { client: old.supplier, job: old.pr_no, note: `Bought: ${old.pr_no}` });
          got.push(`${qty} ${l.unit} ${l.name}`);
        }
        return { ...l, received: qty, item_id: itemId };
      });
      if (!got.length) throw new OpError('Nothing received: enter at least one quantity.');
      const note = clean(op.note, 200);
      return setPurchase(next, pNote({ ...old, lines, status: 'received', received_by_name: nameOf(me), received_at: new Date().toISOString() }, me, `Received into stock: ${got.join(', ')}${note ? ` · ${note}` : ''}`));
    }

    case 'purchaseEbm': {
      const old = getPurchase(s, op.pr_id, me);
      if (old.ebms.some((e) => e.id === op.ebm_id)) return s;
      if (old.status !== 'approved' && old.status !== 'received') throw new OpError('EBM receipts are added once the purchase is approved.');
      const number = clean(op.number, 60);
      if (!number) throw new OpError('Enter the EBM number.');
      if (!(op.amount > 0)) throw new OpError('Enter the EBM amount.');
      if (!op.date) throw new OpError('Enter the EBM date.');
      if (!op.file) throw new OpError('Add the photo of the EBM.');
      const ebm = { id: op.ebm_id, number, date: op.date, what: '', amount: round(op.amount, 2), file: op.file, by: nameOf(me), by_id: me.user_id, at: new Date().toISOString() };
      return setPurchase(s, pNote({ ...old, ebms: [...old.ebms, ebm] }, me, `EBM ${number} added: ${fmtMoney(op.amount)}`));
    }

    case 'purchaseEbmRemove': {
      const old = getPurchase(s, op.pr_id, me);
      const e = old.ebms.find((x) => x.id === op.ebm_id);
      if (!e) return s;
      if (e.by_id !== me.user_id && !can(me.role, 'field_edit')) throw new OpError('Only the person who added this EBM, Admin or Boss can remove it.');
      return setPurchase(s, pNote({ ...old, ebms: old.ebms.filter((x) => x.id !== e.id) }, me, `EBM ${e.number} removed`));
    }

    case 'cancelPurchase': {
      if (s.purchases.find((p) => p.id === op.pr_id)?.cancelled) return s;
      const old = getPurchase(s, op.pr_id, me);
      if (old.status === 'received') throw new OpError('This purchase is already in stock and cannot be cancelled.');
      if (!can(me.role, 'field_edit') && !(old.created_by === me.user_id && (old.status === 'pending' || old.status === 'rejected'))) throw new OpError('Only Admin and Boss can cancel an approved purchase.');
      const reason = clean(op.reason, 300);
      if (reason.length < 3) throw new OpError('Write why the purchase is cancelled.');
      return setPurchase(s, { ...old, cancelled: true, cancelled_at: new Date().toISOString(), cancelled_by_name: nameOf(me), cancel_reason: reason });
    }

    case 'import': {
      require(me, 'import');
      let next = s;
      let sort = Math.max(0, ...s.items.map((i) => i.sort));
      op.rows.forEach((row, n) => {
        const name = row.name.trim().toUpperCase();
        const size = row.size.trim().toUpperCase();
        const existing = next.items.find((i) => i.active && i.name === name && i.size === size);
        const now = new Date().toISOString();
        if (existing) {
          const have = new Set(existing.counts.map((c) => c.date));
          const counts = [...existing.counts, ...row.counts.filter((c) => !have.has(c.date))].sort((a, b) => (a.date < b.date ? -1 : 1));
          next = setItem(next, { ...existing, counts });
          return;
        }
        const item: Item = { id: `local-${op.id}-${n}`, ...row, name, size, sort: ++sort, active: true, created_at: now, updated_at: now };
        const move = newMove(me, { id: `${op.id}-${n}`, type: 'created', item_id: item.id, item_name: itemLabel(item), unit: item.unit, delta: item.qty, balance: item.qty, note: 'Imported from Excel' });
        next = { ...next, items: [...next.items, item], moves: [move, ...next.moves] };
      });
      return next;
    }
  }
}

// ---- field jobs ----
export const fmtMoney = (n: number) => Math.round(n).toLocaleString('en-US');
function withTotals(j: FieldJob): FieldJob {
  const m = fieldMoney(j);
  return { ...j, cost_total: m.cost, ebm_needed: m.ebmNeeded, paid_total: m.paid, ebm_total: m.ebm };
}
function getField(s: Snapshot, id: string, me: Member): FieldJob {
  require(me, 'field');
  const j = s.fieldJobs.find((x) => x.id === id);
  if (!j || !(can(me.role, 'field_all') || j.created_by === me.user_id)) throw new OpError('Job not found.');
  if (j.cancelled) throw new OpError('This job was cancelled and cannot be changed.');
  return j;
}
function fieldNote(j: FieldJob, me: Member, note: string): FieldJob {
  const at = new Date().toISOString();
  return { ...j, updates: [...j.updates, { at, note: note.slice(0, 600), by: nameOf(me) }], updated_at: at };
}
function setField(s: Snapshot, j: FieldJob): Snapshot {
  const job = withTotals(j);
  return { ...s, fieldJobs: s.fieldJobs.map((x) => (x.id === job.id ? job : x)) };
}

// ---- stock purchases ----
function withPTotals(p: Purchase): Purchase {
  const m = purchaseMoney(p);
  return { ...p, cost_total: m.cost, paid_total: m.paid, ebm_total: m.ebm };
}
function getPurchase(s: Snapshot, id: string, me: Member): Purchase {
  if (!can(me.role, 'stock') && !can(me.role, 'field_pay')) throw new OpError('Your role is not allowed to do this.');
  const p = s.purchases.find((x) => x.id === id);
  if (!p) throw new OpError('Purchase not found.');
  if (p.cancelled) throw new OpError('This purchase was cancelled and cannot be changed.');
  return p;
}
function pNote(p: Purchase, me: Member, note: string): Purchase {
  const at = new Date().toISOString();
  return { ...p, updates: [...p.updates, { at, note: note.slice(0, 600), by: nameOf(me) }], updated_at: at };
}
function setPurchase(s: Snapshot, p: Purchase): Snapshot {
  const pr = withPTotals(p);
  return { ...s, purchases: s.purchases.map((x) => (x.id === pr.id ? pr : x)) };
}

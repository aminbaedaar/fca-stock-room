import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { FCA_SQM_MATERIALS, type Count, type FieldJob, type Purchase, type Item, type Member, type Move, type Report, type SoJob, type SpecialJob, type SqmMaterial, type StockRequest } from '@fca/core';
import { ServerError, type Backend } from './backend';
import type { Op, Snapshot } from './types';
import { localAssistant } from './localAssistant';

// Real backend: Supabase (database, login, live updates, server functions).

// Trimmed: values pasted into hosting dashboards often carry stray spaces or tabs.
const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();
export const hasSupabase = !!(url && anonKey);

let client: SupabaseClient | null = null;
function sb(): SupabaseClient {
  if (!client) client = createClient(url!, anonKey!, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  return client;
}

const num = (v: unknown) => (v == null ? 0 : Number(v));
const fixField = (j: FieldJob): FieldJob => ({
  ...j,
  pieces: (j.pieces ?? []).map((p) => ({ ...p, qty: num(p.qty) })),
  days: num(j.days), cost_total: num(j.cost_total), ebm_needed: num(j.ebm_needed), paid_total: num(j.paid_total), ebm_total: num(j.ebm_total),
  lines: (j.lines ?? []).map((l) => ({ ...l, qty: num(l.qty), unit_price: num(l.unit_price) })),
  requests: (j.requests ?? []).map((r) => ({ ...r, amount: num(r.amount) })),
  payments: (j.payments ?? []).map((p) => ({ ...p, amount: num(p.amount), proof: p.proof ?? [] })),
  ebms: (j.ebms ?? []).map((e) => ({ ...e, amount: num(e.amount) })),
  files: j.files ?? [], updates: j.updates ?? [],
});
const ME_KEY = 'fca.me.v1';
/** 'claude' uses the ai-assistant server function (needs ANTHROPIC_API_KEY); anything else is the free built-in assistant. */
const aiMode = (import.meta.env.VITE_AI_MODE as string | undefined) ?? 'basic';

/** Reads all rows of a query, 1000 at a time (the API's page size). */
async function all<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, max = 20000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < max; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await sb().rpc(fn, args);
  if (error) {
    // PostgREST errors carry a code; a missing code means the request never arrived.
    if ((error as { code?: string }).code) throw new ServerError(error.message);
    throw new Error(error.message);
  }
  return data;
}

function fixMove(m: Move): Move {
  return { ...m, delta: num(m.delta), balance: m.balance == null ? null : num(m.balance), metres: m.metres == null ? null : num(m.metres) };
}

export const supabaseBackend: Backend = {
  mode: 'supabase',

  async currentMember() {
    const { data } = await sb().auth.getSession();
    const user = data.session?.user;
    if (!user) return null;
    const meta = user.user_metadata ?? {};
    const { data: m, error } = await sb().rpc('touch_member', { p_name: meta.full_name ?? meta.name ?? null, p_photo: meta.avatar_url ?? meta.picture ?? null });
    if (!error && m) {
      localStorage.setItem(ME_KEY, JSON.stringify(m));
      return m as Member;
    }
    // Offline: use the last known profile (role included) for this user.
    try {
      const cached = JSON.parse(localStorage.getItem(ME_KEY) ?? 'null') as Member | null;
      if (cached?.user_id === user.id) return cached;
    } catch {
      /* ignore */
    }
    return { user_id: user.id, name: meta.full_name ?? user.email ?? '', email: user.email ?? '', photo: '', role: 'viewer', last_seen: null };
  },
  onAuthChange(cb) {
    const { data } = sb().auth.onAuthStateChange((event) => {
      if (event !== 'TOKEN_REFRESHED') cb();
    });
    return () => data.subscription.unsubscribe();
  },
  async signIn(email, password) {
    const { error } = await sb().auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message);
  },
  async signUp(email, password, name) {
    const { data, error } = await sb().auth.signUp({ email, password, options: { data: { full_name: name }, emailRedirectTo: location.origin } });
    if (error) throw new Error(error.message);
    return data.session ? 'signed-in' : 'check-email';
  },
  async signInWithGoogle() {
    const { error } = await sb().auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin } });
    if (error) throw new Error(error.message);
  },
  async sendPasswordReset(email) {
    const { error } = await sb().auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/?reset=1` });
    if (error) throw new Error(error.message);
  },
  async updatePassword(password) {
    const { error } = await sb().auth.updateUser({ password });
    if (error) throw new Error(error.message);
  },
  async signOut() {
    await sb().auth.signOut();
  },

  async load() {
    const since = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
    const [items, counts, moves, requests, reports, members, sqm, special, so, field, purchases] = await Promise.all([
      all<Item>((a, b) => sb().from('items').select('*').order('sort').range(a, b)),
      all<Count & { item_id: string }>((a, b) => sb().from('counts').select('*').gte('date', since).order('date').range(a, b)),
      all<Move>((a, b) => sb().from('moves').select('*').order('at', { ascending: false }).range(a, b), 5000),
      all<StockRequest>((a, b) => sb().from('requests').select('*').order('created_at', { ascending: false }).range(a, b), 2000),
      all<Report>((a, b) => sb().from('reports').select('*').order('id', { ascending: false }).range(a, b), 52),
      all<Member>((a, b) => sb().from('members').select('*').order('name').range(a, b)),
      // Until supabase/migrations/0004_sqm.sql is run, use the starting list.
      all<SqmMaterial>((a, b) => sb().from('sqm_materials').select('*').order('sort').range(a, b)).catch(() => FCA_SQM_MATERIALS),
      // Until supabase/migrations/0009_special_jobs.sql is run, there are none.
      all<SpecialJob>((a, b) => sb().from('special_jobs').select('*').order('job_date', { ascending: false }).order('created_at', { ascending: false }).range(a, b), 5000).catch(() => [] as SpecialJob[]),
      // Until 0013_sales_order_jobs.sql is run, there are none.
      all<SoJob>((a, b) => sb().from('so_jobs').select('*').order('created_at', { ascending: false }).range(a, b), 5000).catch(() => [] as SoJob[]),
      // Until 0014_field_jobs.sql is run, there are none.
      all<FieldJob>((a, b) => sb().from('field_jobs').select('*').order('created_at', { ascending: false }).range(a, b), 5000).catch(() => [] as FieldJob[]),
      // Until 0015_stock_purchases.sql is run, there are none.
      all<Purchase>((a, b) => sb().from('purchases').select('*').order('created_at', { ascending: false }).range(a, b), 5000).catch(() => [] as Purchase[]),
    ]);
    const byItem = new Map<string, Count[]>();
    for (const c of counts) {
      const list = byItem.get(c.item_id) ?? [];
      list.push({ date: c.date, qty: num(c.qty) });
      byItem.set(c.item_id, list);
    }
    return {
      items: items.map((i) => ({ ...i, qty: num(i.qty), min_level: num(i.min_level), counts: byItem.get(i.id) ?? [] })),
      moves: moves.map(fixMove),
      requests: requests.map((r) => ({ ...r, qty: num(r.qty) })),
      reports,
      members,
      sqmMaterials: sqm.map((m) => ({ ...m, width: num(m.width), length: num(m.length), bleed: num(m.bleed), overlap: num(m.overlap) })),
      specialJobs: special.map((j) => ({ ...j, sqm: num(j.sqm), lines: (j.lines ?? []).map((l) => ({ ...l, width_cm: num(l.width_cm), height_cm: num(l.height_cm), qty: num(l.qty) })), updates: j.updates ?? [], photos: j.photos ?? [] })),
      soJobs: so.map((j) => ({ ...j, tasks: j.tasks ?? [], files: j.files ?? [], updates: j.updates ?? [] })),
      fieldJobs: field.map(fixField),
      purchases: purchases.map((p) => ({
        ...p, cost_total: num(p.cost_total), paid_total: num(p.paid_total), ebm_total: num(p.ebm_total),
        lines: (p.lines ?? []).map((l) => ({ ...l, qty: num(l.qty), unit_price: num(l.unit_price), received: l.received == null ? null : num(l.received) })),
        payments: (p.payments ?? []).map((x) => ({ ...x, amount: num(x.amount), proof: x.proof ?? [] })),
        ebms: (p.ebms ?? []).map((e) => ({ ...e, amount: num(e.amount) })),
        files: p.files ?? [], updates: p.updates ?? [],
      })),
    } satisfies Snapshot;
  },

  subscribe(onChange) {
    const channel = sb()
      .channel('fca-all')
      .on('postgres_changes', { event: '*', schema: 'public' }, () => onChange())
      .subscribe();
    return () => {
      sb().removeChannel(channel);
    };
  },

  async run(op: Op) {
    switch (op.kind) {
      case 'move':
        return rpc('record_move', { p_id: op.id, p_item: op.item_id, p_type: op.type, p_qty: op.qty, p_metres: op.metres, p_client: op.client, p_job: op.job, p_note: op.note, p_at: op.at });
      case 'stocktake':
        return rpc('save_stock_take', { p_id: op.id, p_date: op.date, p_counts: op.counts });
      case 'saveItem':
        return rpc('upsert_item', {
          p_id: op.id, p_item_id: op.item_id, p_name: op.fields.name, p_size: op.fields.size, p_category: op.fields.category,
          p_unit: op.fields.unit, p_min: op.fields.min_level, p_note: op.fields.note, p_qty: op.qty, p_sort: null,
        });
      case 'removeItem':
        return rpc('remove_item', { p_id: op.id, p_item: op.item_id, p_reason: op.reason });
      case 'void':
        return rpc('void_move', { p_id: op.id, p_move: op.move_id, p_reason: op.reason });
      case 'request':
        return rpc('create_request', { p_id: op.id, p_item: op.item_id, p_qty: op.qty, p_client: op.client, p_job: op.job, p_note: op.note });
      case 'decide':
        return rpc('decide_request', { p_id: op.id, p_request: op.request_id, p_approve: op.approve });
      case 'setRole':
        return rpc('set_role', { p_user: op.user_id, p_role: op.role });
      case 'approveMember':
        return rpc('approve_member', { p_user: op.user_id, p_approve: op.approve });
      case 'import':
        return rpc('import_items', { p_items: op.rows });
      case 'saveSqmMaterials':
        return rpc('save_sqm_materials', { p_materials: op.materials });
      case 'saveSpecial': {
        const f = op.fields;
        return rpc('save_special_job', { p_id: op.job_id, p_kind: f.kind, p_client: f.client, p_job: f.job, p_date: f.job_date, p_lines: f.lines, p_reason: f.reason, p_photos: f.photos });
      }
      case 'specialStage':
        return rpc('update_special_stage', { p_job: op.job_id, p_stage: op.stage, p_note: op.note, p_at: op.at });
      case 'decideSpecial':
        return rpc('decide_special_job', { p_job: op.job_id, p_approve: op.approve, p_note: op.note });
      case 'invoiceSpecial':
        return rpc('set_special_invoiced', { p_job: op.job_id, p_invoiced: op.invoiced, p_invoice_no: op.invoice_no });
      case 'deleteSpecial':
        return rpc('delete_special_job', { p_job: op.job_id, p_reason: op.reason });
      case 'saveSo': {
        const f = op.fields;
        return rpc('save_so_job', { p_id: op.job_id, p_so_number: f.so_number, p_client: f.client, p_job: f.job, p_due: f.due_date || null, p_sample: f.sample, p_tasks: f.tasks, p_files: f.files, p_notes: f.notes });
      }
      case 'soStep':
        return rpc('so_job_step', { p_job: op.job_id, p_step: op.step, p_note: op.note, p_delivery_note: op.delivery_note, p_at: op.at });
      case 'soTask':
        return rpc('so_job_task', { p_job: op.job_id, p_task: op.task, p_done: op.done });
      case 'cancelSo':
        return rpc('cancel_so_job', { p_job: op.job_id, p_reason: op.reason });
      case 'saveField':
        return rpc('save_field_job', { p_id: op.job_id, p_job: op.job, p_reason: op.reason });
      case 'fieldDecide':
        return rpc('field_job_decide', { p_job: op.job_id, p_approve: op.approve, p_note: op.note });
      case 'fieldAsk':
        return rpc('field_job_ask', { p_job: op.job_id, p_req: op.req_id, p_amount: op.amount, p_reason: op.reason });
      case 'fieldAskSet':
        return rpc('field_job_ask_set', { p_job: op.job_id, p_req: op.req_id, p_amount: op.amount, p_refuse: op.refuse, p_note: op.note });
      case 'fieldPay':
        return rpc('field_job_pay', { p_job: op.job_id, p_pay: op.pay_id, p_req: op.req_id, p_amount: op.amount, p_method: op.method, p_ref: op.ref, p_date: op.date, p_proof: op.proof });
      case 'fieldPaySet':
        return rpc('field_job_pay_set', { p_job: op.job_id, p_pay: op.pay_id, p_amount: op.amount, p_note: op.note });
      case 'fieldEbm':
        return rpc('field_job_ebm', { p_job: op.job_id, p_ebm: op.ebm_id, p_number: op.number, p_date: op.date, p_what: op.what, p_amount: op.amount, p_file: op.file });
      case 'fieldEbmRemove':
        return rpc('field_job_ebm_remove', { p_job: op.job_id, p_ebm: op.ebm_id, p_note: op.note });
      case 'fieldDone':
        return rpc('field_job_done', { p_job: op.job_id });
      case 'cancelField':
        return rpc('cancel_field_job', { p_job: op.job_id, p_reason: op.reason });
      case 'savePurchase':
        return rpc('save_purchase', { p_id: op.pr_id, p_purchase: op.purchase, p_reason: op.reason });
      case 'purchaseDecide':
        return rpc('purchase_decide', { p_id: op.pr_id, p_approve: op.approve, p_note: op.note });
      case 'purchasePay':
        return rpc('purchase_pay', { p_id: op.pr_id, p_pay: op.pay_id, p_amount: op.amount, p_method: op.method, p_ref: op.ref, p_date: op.date, p_proof: op.proof });
      case 'purchasePaySet':
        return rpc('purchase_pay_set', { p_id: op.pr_id, p_pay: op.pay_id, p_amount: op.amount, p_note: op.note });
      case 'purchaseReceive':
        return rpc('purchase_receive', { p_id: op.pr_id, p_received: op.received, p_note: op.note });
      case 'purchaseEbm':
        return rpc('purchase_ebm', { p_id: op.pr_id, p_ebm: op.ebm_id, p_number: op.number, p_date: op.date, p_amount: op.amount, p_file: op.file });
      case 'purchaseEbmRemove':
        return rpc('purchase_ebm_remove', { p_id: op.pr_id, p_ebm: op.ebm_id });
      case 'cancelPurchase':
        return rpc('cancel_purchase', { p_id: op.pr_id, p_reason: op.reason });
    }
  },

  async ai(messages, snapshot, me) {
    // Free mode: the built-in assistant runs in the app, no Claude API key needed.
    if (aiMode !== 'claude') return localAssistant(messages, snapshot, me);
    const { data, error } = await sb().functions.invoke('ai-assistant', { body: { messages } });
    // Function not deployed yet (or unreachable while online): use the simple built-in helper.
    if (error && ['FunctionsFetchError', 'FunctionsRelayError'].includes(error.name) && navigator.onLine) {
      const reply = await localAssistant(messages, snapshot, me);
      return { ...reply, text: `${reply.text}\n\n_Basic mode: the full AI assistant is not set up yet._` };
    }
    if (error) {
      const ctx = (error as { context?: Response }).context;
      let msg = error.message;
      try {
        msg = (await ctx?.json())?.error ?? msg;
      } catch {
        /* keep message */
      }
      throw new ServerError(msg);
    }
    return data;
  },

  async writeSummary() {
    const { error } = await sb().functions.invoke('monday-summary', { body: { source: 'manual' } });
    if (error) throw new ServerError(error.message);
  },

  async uploadPhoto(photo, bucket = 'special-jobs') {
    const { data } = await sb().auth.getUser();
    if (!data.user) throw new Error('Please sign in again.');
    const pdf = photo.type === 'application/pdf';
    const path = `${data.user.id}/${crypto.randomUUID()}.${pdf ? 'pdf' : 'jpg'}`;
    const { error } = await sb().storage.from(bucket).upload(path, photo, { contentType: pdf ? 'application/pdf' : 'image/jpeg', upsert: false });
    if (error) throw new Error(/bucket/i.test(error.message) ? 'File storage is not set up yet: run the latest database update.' : error.message);
    return path;
  },

  async photoUrl(path, bucket = 'special-jobs') {
    if (path.startsWith('data:')) return path;
    const { data, error } = await sb().storage.from(bucket).createSignedUrl(path, 3600);
    if (error || !data) throw new Error(error?.message ?? 'Screenshot not found.');
    return data.signedUrl;
  },

  async savePushSubscription(sub) {
    const json = sub.toJSON();
    const { data } = await sb().auth.getUser();
    const { error } = await sb().from('push_subscriptions').upsert({
      endpoint: json.endpoint,
      user_id: data.user?.id,
      p256dh: json.keys?.p256dh,
      auth: json.keys?.auth,
    });
    if (error) throw new Error(error.message);
  },
};

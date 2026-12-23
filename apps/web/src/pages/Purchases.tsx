import { useMemo, useState } from 'react';
import { can, CATEGORIES, fmtDateTime, itemLabel, itemStats, kigaliDay, PAY_METHODS, purchaseMoney, sqmDate, UNITS, type Category, type PayMethod, type Purchase, type Unit } from '@fca/core';
import { newId, useStore } from '../data/store';
import { fmtMoney } from '../data/engine';
import type { PurchaseFields } from '../data/types';
import { Empty, Field, Modal } from '../components/ui';
import { FileThumb, upload } from './FieldJobs';
import { saveFile } from '../lib/save';

type Tab = 'open' | 'pending' | 'topay' | 'receive' | 'ebm' | 'complete' | 'cancelled' | 'all';
const TABS: [Tab, string][] = [
  ['open', 'Remaining'],
  ['pending', 'Waiting for approval'],
  ['topay', 'To pay'],
  ['receive', 'To receive'],
  ['ebm', 'EBM missing'],
  ['complete', 'Complete'],
  ['cancelled', 'Cancelled'],
  ['all', 'All'],
];
const money = fmtMoney;
const B = 'purchases' as const;
const complete = (p: Purchase) => {
  const m = purchaseMoney(p);
  return p.status === 'received' && m.toPay === 0 && m.ebmLeft === 0;
};
function inTab(p: Purchase, t: Tab) {
  if (t === 'all') return true;
  if (t === 'cancelled' || p.cancelled) return t === 'cancelled' && p.cancelled;
  const m = purchaseMoney(p);
  const live = p.status === 'approved' || p.status === 'received';
  if (t === 'open') return !complete(p);
  if (t === 'pending') return p.status === 'pending' || p.status === 'rejected';
  if (t === 'topay') return live && m.toPay > 0;
  if (t === 'receive') return p.status === 'approved';
  if (t === 'ebm') return live && m.ebmLeft > 0;
  return complete(p);
}

// Stock purchases: buy material from outside; approved by Admin / Boss, paid by Finance, received into stock.
export function Purchases() {
  const { data, me } = useStore();
  const [tab, setTab] = useState<Tab>('open');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<{ kind: 'edit'; p: Purchase | null } | { kind: 'decide' | 'pay' | 'receive' | 'ebm' | 'cancel'; p: Purchase } | null>(null);
  const q = search.trim().toLowerCase();
  const found = useMemo(
    () => (q ? data.purchases.filter((p) => [p.pr_no, p.supplier, p.created_by_name, ...p.lines.map((l) => l.name)].some((t) => t.toLowerCase().includes(q))) : data.purchases),
    [data.purchases, q],
  );
  if (!me) return null;
  const list = found.filter((p) => inTab(p, tab));
  const live = found.filter((p) => !p.cancelled && (p.status === 'approved' || p.status === 'received'));
  const tot = live.reduce((t, p) => {
    const m = purchaseMoney(p);
    return { cost: t.cost + m.cost, paid: t.paid + m.paid, toPay: t.toPay + m.toPay, ebmLeft: t.ebmLeft + m.ebmLeft };
  }, { cost: 0, paid: 0, toPay: 0, ebmLeft: 0 });

  return (
    <>
      <div className="page-head">
        <h1>Stock purchases</h1>
        <span className="spacer" />
        <input type="search" placeholder="Search PR number, supplier, item…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 'min(280px, 100%)' }} aria-label="Search purchases" />
        {can(me.role, 'stock') && <button className="btn primary" onClick={() => setForm({ kind: 'edit', p: null })}>+ Ask to buy</button>}
      </div>
      <div className="fj-tiles">
        <div><span>Approved purchases</span><b>{money(tot.cost)}</b></div>
        <div><span>Paid</span><b>{money(tot.paid)}</b></div>
        <div><span>Still to pay</span><b className={tot.toPay ? 'neg' : ''}>{money(tot.toPay)}</b></div>
        <div><span>EBM not received</span><b className={tot.ebmLeft ? 'warn' : ''}>{money(tot.ebmLeft)}</b></div>
      </div>
      <div className="card">
        <div className="card-head">
          <div className="chips" role="group" aria-label="Show">
            {TABS.map(([t, label]) => (
              <button key={t} className={`chip${tab === t ? ' on' : ''}`} onClick={() => setTab(t)} aria-pressed={tab === t}>
                {label} ({found.filter((p) => inTab(p, t)).length})
              </button>
            ))}
          </div>
        </div>
        {list.length === 0 ? (
          <Empty>{data.purchases.length === 0 ? 'No purchases yet. Press “+ Ask to buy” to add the first one.' : 'Nothing here.'}</Empty>
        ) : (
          <div className="sj-list">
            {list.map((p) => <Card key={p.id} p={p} open={(kind) => setForm(kind === 'edit' ? { kind, p } : { kind, p })} />)}
          </div>
        )}
      </div>
      {form?.kind === 'edit' && <PurchaseForm p={form.p} onClose={() => setForm(null)} />}
      {form?.kind === 'decide' && <DecideForm p={form.p} onClose={() => setForm(null)} />}
      {form?.kind === 'pay' && <PayForm p={form.p} onClose={() => setForm(null)} />}
      {form?.kind === 'receive' && <ReceiveForm p={form.p} onClose={() => setForm(null)} />}
      {form?.kind === 'ebm' && <EbmForm p={form.p} onClose={() => setForm(null)} />}
      {form?.kind === 'cancel' && <CancelForm p={form.p} onClose={() => setForm(null)} />}
    </>
  );
}

function Card({ p, open }: { p: Purchase; open: (k: 'edit' | 'decide' | 'pay' | 'receive' | 'ebm' | 'cancel') => void }) {
  const { me, dispatch, toast } = useStore();
  const [editPay, setEditPay] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!me) return null;
  const m = purchaseMoney(p);
  const boss = can(me.role, 'field_edit');
  const mine = p.created_by === me.user_id;
  const live = !p.cancelled;
  const ok = live && (p.status === 'approved' || p.status === 'received');
  const pill: [string, string] = p.cancelled ? ['Cancelled', 'rejected'] : complete(p) ? ['Complete', 'approved'] : p.status === 'received' ? ['In stock', 'approved'] : p.status === 'approved' ? ['Approved', 'approved'] : p.status === 'rejected' ? ['Sent back', 'rejected'] : ['Waiting for approval', 'pending'];
  const pdf = async () => {
    setBusy(true);
    try {
      const { buildPurchasePdf } = await import('../lib/fieldPdf');
      await saveFile(`${p.pr_no}-${p.supplier.replace(/[^\w]+/g, '-')}.pdf`, await buildPurchasePdf(p, me.name || me.email));
    } catch (e) {
      toast(`Could not make the PDF: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className={`sj-card${p.cancelled ? ' gone' : ''}`}>
      {p.cancelled && (
        <div className="sj-deleted small">
          <b>Cancelled</b> by {p.cancelled_by_name}{p.cancelled_at && ` on ${fmtDateTime(p.cancelled_at)}`}
          <div>Reason: {p.cancel_reason}</div>
        </div>
      )}
      <div className="sj-top">
        <span className="pill so-no">{p.pr_no}</span>
        <span className={`pill ${pill[1]}`}>{pill[0]}</span>
        {ok && m.toPay > 0 && <span className="pill rejected">To pay {money(m.toPay)}</span>}
        {ok && m.ebmLeft > 0 && <span className="pill pending">EBM missing {money(m.ebmLeft)}</span>}
      </div>
      <h3 className="sj-client">{p.supplier}{p.supplier_phone && <span className="muted"> · {p.supplier_phone}</span>}</h3>
      {p.status === 'rejected' && p.decide_note && <p className="small neg">Sent back by {p.decided_by_name}: {p.decide_note}</p>}
      <div className="fj-scroll"><table className="table fj-lines small">
        <thead><tr><th>Item</th><th className="hide-sm">GSM</th><th className="hide-sm">Size</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Total</th></tr></thead>
        <tbody>
          {p.lines.map((l) => (
            <tr key={l.id}>
              <td>
                {l.name}{!l.item_id && p.status !== 'received' && <span className="muted"> (new item)</span>}
                {(l.gsm || l.size) && <div className="muted show-sm">{[l.gsm && `${l.gsm} GSM`, l.size].filter(Boolean).join(' · ')}</div>}
              </td>
              <td className="hide-sm">{l.gsm || '–'}</td>
              <td className="hide-sm">{l.size || '–'}</td>
              <td className="num">{l.received != null && l.received !== l.qty ? <><s className="muted">{l.qty}</s> {l.received}</> : l.received ?? l.qty} {l.unit}</td>
              <td className="num">{money(l.unit_price)}</td>
              <td className="num">{money((l.received ?? l.qty) * l.unit_price)}</td>
            </tr>
          ))}
          <tr><td><b>Total</b></td><td className="hide-sm" colSpan={2} /><td colSpan={2} /><td className="num"><b>{money(m.cost)}</b></td></tr>
        </tbody>
      </table></div>
      {p.notes && <p className="small" style={{ margin: '6px 0' }}>{p.notes}</p>}
      {p.files.length > 0 && <div className="sj-photos">{p.files.map((f, i) => <FileThumb key={f} path={f} label={`File ${i + 1}`} bucket={B} />)}</div>}
      {p.payments.length > 0 && (
        <div className="fj-block">
          <h4>Payments to {p.supplier}</h4>
          {p.payments.map((x) => (
            <div key={x.id} className="fj-row small">
              <span>{sqmDate(x.date)}</span>
              <span className="grow">{PAY_METHODS[x.method]}{x.ref && ` · ${x.ref}`} <span className="muted">· {x.by}{x.note ? ` · ${x.note}` : ''}</span></span>
              <b>{money(x.amount)}</b>
              {x.proof.map((f, i) => <FileThumb key={f} path={f} label={`Proof ${i + 1}`} tiny bucket={B} />)}
              {boss && live && <button className="btn small ghost" onClick={() => setEditPay(x.id)}>Change</button>}
            </div>
          ))}
        </div>
      )}
      {p.ebms.length > 0 && (
        <div className="fj-block">
          <h4>EBM receipts</h4>
          {p.ebms.map((e) => (
            <div key={e.id} className="fj-row small">
              <span>{sqmDate(e.date)}</span>
              <span className="grow"><b>{e.number}</b> <span className="muted">· {e.by}</span></span>
              <b>{money(e.amount)}</b>
              <FileThumb path={e.file} label={`EBM ${e.number}`} tiny bucket={B} />
              {live && (e.by_id === me.user_id || boss) && <button className="btn small ghost" onClick={() => confirm(`Remove EBM ${e.number}?`) && dispatch({ kind: 'purchaseEbmRemove', id: newId(), pr_id: p.id, ebm_id: e.id }) && toast('EBM removed')}>Remove</button>}
            </div>
          ))}
        </div>
      )}
      <details className="small">
        <summary className="muted">History ({p.updates.length})</summary>
        <ul className="sj-hist">{[...p.updates].reverse().map((u, i) => <li key={i}>{fmtDateTime(u.at)} · {u.note} <span className="muted">({u.by})</span></li>)}</ul>
      </details>
      <div className="muted small" style={{ marginTop: 4 }}>
        Asked by {p.created_by_name} · {fmtDateTime(p.created_at)}
        {p.decided_at && p.status !== 'pending' && p.status !== 'rejected' && ` · approved by ${p.decided_by_name}`}
        {p.received_at && ` · received by ${p.received_by_name} on ${sqmDate(p.received_at.slice(0, 10))}`}
      </div>
      {live && (
        <div className="sj-actions">
          {p.status === 'pending' && boss && <button className="btn small primary" onClick={() => open('decide')}>Approve / send back</button>}
          {ok && m.toPay > 0 && can(me.role, 'field_pay') && <button className="btn small" onClick={() => open('pay')}>Pay supplier</button>}
          {p.status === 'approved' && can(me.role, 'stock') && <button className="btn small primary" onClick={() => open('receive')}>Mark received</button>}
          {ok && m.ebmLeft > 0 && <button className="btn small" onClick={() => open('ebm')}>Upload EBM</button>}
          {p.status !== 'received' && (boss || (mine && p.status === 'rejected')) && <button className="btn small ghost" onClick={() => open('edit')}>{boss ? 'Edit' : 'Fix and send again'}</button>}
          <button className="btn small ghost" onClick={pdf} disabled={busy}>{busy ? 'Making PDF…' : 'Purchase PDF'}</button>
          {p.status !== 'received' && (boss || (mine && (p.status === 'pending' || p.status === 'rejected'))) && <button className="btn small ghost" onClick={() => open('cancel')}>Cancel</button>}
        </div>
      )}
      {editPay && <PaySetForm p={p} payId={editPay} onClose={() => setEditPay(null)} />}
    </article>
  );
}

type Line = PurchaseFields['lines'][number];
const blank = (): Line => ({ id: newId().slice(0, 12), item_id: null, name: '', gsm: '', size: '', category: 'Print Media', unit: 'Rolls', qty: 1, unit_price: 0 });

function PurchaseForm({ p, onClose }: { p: Purchase | null; onClose: () => void }) {
  const { data, me, dispatch, toast } = useStore();
  const [supplier, setSupplier] = useState(p?.supplier ?? '');
  const [phone, setPhone] = useState(p?.supplier_phone ?? '');
  const [notes, setNotes] = useState(p?.notes ?? '');
  const [lines, setLines] = useState<(Line & { isNew: boolean })[]>((p?.lines ?? []).map((l) => ({ ...l, isNew: !l.item_id })));
  const [tab, setTab] = useState<Category>('Print Media');
  const [q, setQ] = useState('');
  const [files, setFiles] = useState<string[]>(p?.files ?? []);
  const [reason, setReason] = useState('');
  const [uploading, setUploading] = useState(0);
  const items = useMemo(() => data.items.filter((i) => i.active), [data.items]);
  // Stock list of the tab: out / low first (what needs buying), then the rest by name.
  const rank = { out: 0, low: 1, ok: 2 } as const;
  const listed = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items
      .filter((i) => (words.length ? true : i.category === tab))
      .filter((i) => words.every((w) => `${i.name} ${i.size} ${i.category}`.toLowerCase().includes(w)))
      .map((i) => ({ i, st: itemStats(i) }))
      .sort((a, b) => rank[a.st.status] - rank[b.st.status] || a.i.name.localeCompare(b.i.name) || a.i.size.localeCompare(b.i.size));
  }, [items, tab, q]);
  const byItem = new Map(lines.filter((l) => !l.isNew && l.item_id).map((l) => [l.item_id!, l]));
  const tick = (it: (typeof items)[number], suggested: number) => {
    const had = byItem.get(it.id);
    if (had) return setLines((ls) => ls.filter((l) => l.id !== had.id));
    setLines((ls) => [...ls, { ...blank(), isNew: false, item_id: it.id, name: it.name, size: it.size, unit: it.unit, category: it.category, qty: suggested > 0 ? suggested : 1 }]);
  };
  const newLines = lines.filter((l) => l.isNew);
  const picked = (c: Category) => lines.filter((l) => !l.isNew && l.category === c).length;
  const set = (id: string, patch: Partial<Line & { isNew: boolean }>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const total = lines.reduce((t, l) => t + (l.qty || 0) * (l.unit_price || 0), 0);
  const save = () => {
    if (uploading) return toast('Wait: files are still uploading.', 'error');
    if (!lines.length) return toast('Tick at least one item, or add a new item.', 'error');
    const fields: PurchaseFields = { supplier, supplier_phone: phone, notes, files, lines: lines.map(({ isNew, ...l }) => (isNew ? { ...l, item_id: null } : l)) };
    if (dispatch({ kind: 'savePurchase', id: newId(), pr_id: p?.id ?? newId(), purchase: fields, reason })) {
      toast(p ? 'Purchase saved' : 'Sent to Admin / Boss for approval');
      onClose();
    }
  };
  return (
    <Modal
      title={p ? `Edit ${p.pr_no}` : 'Ask to buy for stock'}
      onClose={onClose}
      footer={<><b>{lines.length} item{lines.length === 1 ? '' : 's'} · Total: {money(total)} RWF</b><span className="spacer" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>{p ? 'Save' : 'Send for approval'}</button></>}
    >
      <div className="fields">
        <Field label="Supplier name *"><input value={supplier} onChange={(e) => setSupplier(e.target.value)} maxLength={120} autoFocus /></Field>
        <Field label="Supplier phone"><input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} inputMode="tel" /></Field>
      </div>
      <h3 className="small" style={{ margin: '14px 0 6px' }}>Items to buy <span className="muted">(tick what you need; out of stock and low are on top)</span></h3>
      <div className="pr-tabs">
        <div className="chips" role="tablist" aria-label="Category">
          {CATEGORIES.map((c) => (
            <button key={c} role="tab" aria-selected={tab === c && !q} className={`chip${tab === c && !q ? ' on' : ''}`} onClick={() => { setTab(c); setQ(''); }}>
              {c}{picked(c) ? ` (${picked(c)})` : ''}
            </button>
          ))}
        </div>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search all stock…" aria-label="Search stock items" />
      </div>
      <div className="pr-list" role="list">
        {listed.map(({ i, st }) => {
          const l = byItem.get(i.id);
          return (
            <div key={i.id} role="listitem" className={`pr-row${l ? ' on' : ''}`}>
              <label className="pr-tick">
                <input type="checkbox" checked={!!l} onChange={() => tick(i, st.suggestedOrder)} />
                <span className="pr-name">{i.name}<span className="muted"> {i.size}</span></span>
                <span className={`pr-stock ${st.status}`}>{st.status === 'out' ? 'Out · ' : st.status === 'low' ? 'Low · ' : ''}stock {Number(i.qty.toFixed(2))} {i.unit}</span>
              </label>
              {l && (
                <div className="pr-row-fields">
                  <input value={l.gsm} onChange={(e) => set(l.id, { gsm: e.target.value })} maxLength={20} placeholder="GSM" aria-label={`GSM of ${i.name} ${i.size}`} style={{ width: 70 }} />
                  <input type="number" min="0" step="any" value={l.qty || ''} onChange={(e) => set(l.id, { qty: Number(e.target.value) })} aria-label={`Qty of ${i.name} ${i.size}`} placeholder={`Qty (${i.unit})`} style={{ width: 90 }} />
                  <span className="muted small">×</span>
                  <input type="number" min="0" step="any" value={l.unit_price || ''} onChange={(e) => set(l.id, { unit_price: Number(e.target.value) })} aria-label={`Price each of ${i.name} ${i.size}`} placeholder="Price each" style={{ width: 110 }} />
                  <b className="num small">= {money((l.qty || 0) * (l.unit_price || 0))}</b>
                </div>
              )}
            </div>
          );
        })}
        {!listed.length && <p className="muted small" style={{ padding: 8 }}>No stock item matches. Add it as a new item below.</p>}
      </div>

      <h3 className="small" style={{ margin: '14px 0 6px' }}>New items <span className="muted">(not in the stock list yet; added to stock when received)</span></h3>
      {newLines.map((l, n) => (
        <div key={l.id} className="pr-line">
          <div className="pr-line-head">
            <b className="small">New item {n + 1}</b>
            <span className="spacer" />
            <button className="btn small ghost" onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))} aria-label={`Remove new item ${n + 1}`}>✕</button>
          </div>
          <div className="fields">
            <Field label="Item name *"><input value={l.name} onChange={(e) => set(l.id, { name: e.target.value })} maxLength={100} placeholder="Art paper" /></Field>
            <Field label="Size"><input value={l.size} onChange={(e) => set(l.id, { size: e.target.value })} maxLength={40} placeholder="A3 / 1.27x50m" /></Field>
            <Field label="Category">
              <select value={l.category} onChange={(e) => set(l.id, { category: e.target.value as Category })}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select>
            </Field>
            <Field label="Unit">
              <select value={l.unit} onChange={(e) => set(l.id, { unit: e.target.value as Unit })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select>
            </Field>
            <Field label="GSM"><input value={l.gsm} onChange={(e) => set(l.id, { gsm: e.target.value })} maxLength={20} placeholder="170" /></Field>
            <Field label="Qty *"><input type="number" min="0" step="any" value={l.qty || ''} onChange={(e) => set(l.id, { qty: Number(e.target.value) })} /></Field>
            <Field label="Price each (RWF) *"><input type="number" min="0" step="any" value={l.unit_price || ''} onChange={(e) => set(l.id, { unit_price: Number(e.target.value) })} /></Field>
            <Field label="Total"><input readOnly value={money((l.qty || 0) * (l.unit_price || 0))} /></Field>
          </div>
        </div>
      ))}
      <button className="btn small" onClick={() => setLines((ls) => [...ls, { ...blank(), isNew: true, category: q ? 'Print Media' : tab, name: q.trim().toUpperCase() }])}>+ New item{q.trim() ? ` "${q.trim()}"` : ''}</button>
      <h3 className="small" style={{ margin: '14px 0 6px' }}>Quotation / proforma <span className="muted">(photo or PDF, optional)</span></h3>
      <div className="sj-photos">
        {files.map((f, i) => (
          <span key={f} className="sj-thumb"><FileThumb path={f} label={`File ${i + 1}`} plain bucket={B} /><button className="sj-x" onClick={() => setFiles((ps) => ps.filter((x) => x !== f))} aria-label={`Remove file ${i + 1}`}>✕</button></span>
        ))}
        {uploading > 0 && <span className="sj-thumb sj-wait small muted">Adding…</span>}
        {files.length < 10 && (
          <label className="sj-thumb sj-add small">+ Add photo / PDF<input type="file" accept="image/*,application/pdf" multiple hidden onChange={async (e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; for (const f of fs) { const path = await upload(f, toast, setUploading, B); if (path) setFiles((ps) => [...ps, path]); } }} /></label>
        )}
      </div>
      <Field label="Notes" full><textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={1000} /></Field>
      {p && can(me?.role, 'field_edit') && p.status !== 'pending' && (
        <Field label="Reason for the change (kept in the history)" full><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
      )}
    </Modal>
  );
}

function DecideForm({ p, onClose }: { p: Purchase; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const [note, setNote] = useState('');
  const go = (approve: boolean) => dispatch({ kind: 'purchaseDecide', id: newId(), pr_id: p.id, approve, note }) && (toast(approve ? `${p.pr_no} approved` : `${p.pr_no} sent back`), onClose());
  return (
    <Modal title={`${p.pr_no} · ${p.supplier}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn danger" onClick={() => go(false)}>Send back</button><button className="btn primary" onClick={() => go(true)}>Approve</button></>}>
      <p className="small">Total <b>{money(p.cost_total)} RWF</b> · {p.lines.length} item{p.lines.length > 1 ? 's' : ''} · asked by {p.created_by_name}</p>
      <Field label="Note (needed to send back)" full><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
    </Modal>
  );
}

function PayForm({ p, onClose }: { p: Purchase; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const m = purchaseMoney(p);
  const [amount, setAmount] = useState(String(m.toPay));
  const [method, setMethod] = useState<PayMethod>('bank');
  const [ref, setRef] = useState('');
  const [date, setDate] = useState(kigaliDay());
  const [proof, setProof] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);
  const add = async (fs: File[]) => { for (const f of fs.slice(0, 5 - proof.length)) { const path = await upload(f, toast, setUploading, B); if (path) setProof((ps) => [...ps, path]); } };
  const save = () => {
    if (uploading) return toast('Wait: the proof is still uploading.', 'error');
    if (dispatch({ kind: 'purchasePay', id: newId(), pr_id: p.id, pay_id: newId().slice(0, 12), amount: Number(amount), method, ref, date, proof })) { toast(`Payment saved for ${p.pr_no}`); onClose(); }
  };
  return (
    <Modal title={`Pay ${p.supplier} · ${p.pr_no}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save payment</button></>}>
      <p className="small">Total {money(m.cost)} · paid {money(m.paid)} · <b>left to pay {money(m.toPay)}</b></p>
      <div className="fields" onPaste={(e) => { const fs = [...e.clipboardData.files]; if (fs.length) { e.preventDefault(); add(fs); } }}>
        <Field label="Amount paid (RWF) *"><input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
        <Field label="Paid by *"><select value={method} onChange={(e) => setMethod(e.target.value as PayMethod)}>{(Object.keys(PAY_METHODS) as PayMethod[]).map((k) => <option key={k} value={k}>{PAY_METHODS[k]}</option>)}</select></Field>
        <Field label="Date *"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Reference"><input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={100} /></Field>
      </div>
      <h3 className="small" style={{ margin: '12px 0 6px' }}>Proof of payment (screenshot) *</h3>
      <div className="sj-photos">
        {proof.map((f, i) => <span key={f} className="sj-thumb"><FileThumb path={f} label={`Proof ${i + 1}`} plain bucket={B} /><button className="sj-x" onClick={() => setProof((ps) => ps.filter((x) => x !== f))} aria-label={`Remove proof ${i + 1}`}>✕</button></span>)}
        {uploading > 0 && <span className="sj-thumb sj-wait small muted">Adding…</span>}
        {proof.length < 5 && <label className="sj-thumb sj-add small">+ Add screenshot<input type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ''; }} /></label>}
      </div>
    </Modal>
  );
}

function PaySetForm({ p, payId, onClose }: { p: Purchase; payId: string; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const x = p.payments.find((y) => y.id === payId)!;
  const [amount, setAmount] = useState(String(x.amount));
  const [note, setNote] = useState('');
  return (
    <Modal title={`Change payment · ${p.pr_no}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => dispatch({ kind: 'purchasePaySet', id: newId(), pr_id: p.id, pay_id: x.id, amount: Number(amount), note }) && (toast('Payment changed'), onClose())}>Save</button></>}>
      <div className="fields">
        <Field label="Correct amount (RWF) *"><input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
        <Field label="Reason *"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} /></Field>
      </div>
    </Modal>
  );
}

function ReceiveForm({ p, onClose }: { p: Purchase; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const [got, setGot] = useState<Record<string, string>>(Object.fromEntries(p.lines.map((l) => [l.id, String(l.qty)])));
  const [note, setNote] = useState('');
  const save = () => {
    const received = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, Number(v) || 0]));
    if (dispatch({ kind: 'purchaseReceive', id: newId(), pr_id: p.id, received, note })) { toast(`${p.pr_no} received: stock updated`); onClose(); }
  };
  return (
    <Modal title={`Receive ${p.pr_no} into stock`} onClose={onClose} footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Add to stock</button></>}>
      <p className="small muted" style={{ marginTop: 0 }}>Enter what really arrived. The stock goes up by these amounts; new items are added to the stock list.</p>
      {p.lines.map((l) => (
        <Field key={l.id} label={`${itemLabel(l)}${l.gsm ? ` · ${l.gsm} GSM` : ''} (asked ${l.qty} ${l.unit})${l.item_id ? '' : ' · new item'}`} full>
          <input type="number" min="0" step="any" value={got[l.id]} onChange={(e) => setGot((g) => ({ ...g, [l.id]: e.target.value }))} />
        </Field>
      ))}
      <Field label="Note" full><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="One roll short, comes next week" /></Field>
    </Modal>
  );
}

function EbmForm({ p, onClose }: { p: Purchase; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const m = purchaseMoney(p);
  const [number, setNumber] = useState('');
  const [date, setDate] = useState(kigaliDay());
  const [amount, setAmount] = useState(String(m.ebmLeft));
  const [file, setFile] = useState('');
  const [uploading, setUploading] = useState(0);
  const save = () => {
    if (uploading) return toast('Wait: the photo is still uploading.', 'error');
    if (dispatch({ kind: 'purchaseEbm', id: newId(), pr_id: p.id, ebm_id: newId().slice(0, 12), number, date, amount: Number(amount), file })) { toast(`EBM added to ${p.pr_no}`); onClose(); }
  };
  return (
    <Modal title={`Upload EBM · ${p.pr_no}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save EBM</button></>}>
      <p className="small">{p.supplier} · total {money(m.cost)} · EBM received {money(m.ebm)} · <b>missing {money(m.ebmLeft)}</b></p>
      <div className="fields">
        <Field label="EBM number *"><input value={number} onChange={(e) => setNumber(e.target.value)} maxLength={60} autoFocus /></Field>
        <Field label="EBM date *"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Amount on the EBM (RWF) *"><input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      </div>
      <h3 className="small" style={{ margin: '12px 0 6px' }}>Photo of the EBM *</h3>
      <div className="sj-photos">
        {file && <span className="sj-thumb"><FileThumb path={file} label="EBM photo" plain bucket={B} /><button className="sj-x" onClick={() => setFile('')} aria-label="Remove photo">✕</button></span>}
        {uploading > 0 && <span className="sj-thumb sj-wait small muted">Adding…</span>}
        {!file && !uploading && <label className="sj-thumb sj-add small">+ Add photo / PDF<input type="file" accept="image/*,application/pdf" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setFile((await upload(f, toast, setUploading, B)) || ''); }} /></label>}
      </div>
    </Modal>
  );
}

function CancelForm({ p, onClose }: { p: Purchase; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const [reason, setReason] = useState('');
  return (
    <Modal title={`Cancel ${p.pr_no}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Keep it</button><button className="btn danger" disabled={reason.trim().length < 3} onClick={() => dispatch({ kind: 'cancelPurchase', id: newId(), pr_id: p.id, reason }) && (toast('Purchase cancelled: it is kept under Cancelled'), onClose())}>Cancel purchase</button></>}>
      <Field label="Why is it cancelled? *" full><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus /></Field>
    </Modal>
  );
}


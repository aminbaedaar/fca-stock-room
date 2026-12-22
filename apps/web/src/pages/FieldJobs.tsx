import { Fragment, useEffect, useMemo, useState, type ClipboardEvent } from 'react';
import {
  can, fieldMoney, FIELD_GROUPS, FIELD_KINDS, fieldJobLabel, fieldKinds, fieldKindValue, fieldLinesByPiece, fieldPieceName, fmtDateTime, kigaliDay, PAY_METHODS, sqmDate,
  type FieldGroup, type FieldJob, type FieldKind, type FieldLine, type FieldPiece, type PayMethod,
} from '@fca/core';
import { backend, newId, useStore } from '../data/store';
import { fmtMoney } from '../data/engine';
import type { FieldFields } from '../data/types';
import type { FileBucket } from '../data/backend';
import { Empty, Field, Modal } from '../components/ui';
import { shrinkPhoto } from '../lib/photo';
import { saveFile } from '../lib/save';

type Tab = 'remaining' | 'pending' | 'topay' | 'ebm' | 'done' | 'cancelled' | 'all';
const TABS: [Tab, string][] = [
  ['remaining', 'Remaining'],
  ['pending', 'Waiting for approval'],
  ['topay', 'Payment remaining'],
  ['ebm', 'EBM remaining'],
  ['done', 'Done'],
  ['cancelled', 'Cancelled'],
  ['all', 'All'],
];
const STATUS: Record<FieldJob['status'], [string, string]> = {
  pending: ['Waiting for approval', 'pending'],
  rejected: ['Sent back', 'rejected'],
  approved: ['Approved', 'approved'],
  done: ['Done', 'approved'],
};
const money = (n: number) => fmtMoney(n);

function inTab(j: FieldJob, t: Tab) {
  if (t === 'all') return true;
  if (t === 'cancelled' || j.cancelled) return t === 'cancelled' && j.cancelled;
  const m = fieldMoney(j);
  if (t === 'remaining') return j.status !== 'done';
  if (t === 'pending') return j.status === 'pending' || j.status === 'rejected';
  if (t === 'topay') return j.status === 'approved' && m.toPay > 0;
  if (t === 'ebm') return j.status === 'approved' && m.ebmLeft > 0;
  return j.status === 'done';
}

// Field jobs: work given to an outside person, with its costs, approval, payments (with proof) and EBM receipts.
export function FieldJobs() {
  const { data, me } = useStore();
  const [tab, setTab] = useState<Tab>('remaining');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<{ kind: 'edit'; job: FieldJob | null } | { kind: 'decide' | 'ask' | 'pay' | 'ebm' | 'cancel'; job: FieldJob; req?: string } | null>(null);
  const [report, setReport] = useState(false);

  const jobs = data.fieldJobs;
  const q = search.trim().toLowerCase();
  const found = useMemo(
    () => (q ? jobs.filter((j) => [j.job_no, j.client, j.in_charge, j.created_by_name, j.so_number, j.site, j.details, fieldJobLabel(j), ...(j.pieces ?? []).map(fieldPieceName)].some((t) => t.toLowerCase().includes(q))) : jobs),
    [jobs, q],
  );
  if (!me) return null;
  const sees = can(me.role, 'field_all');
  const list = found.filter((j) => inTab(j, tab));
  const live = found.filter((j) => !j.cancelled);
  const tot = live.reduce(
    (t, j) => {
      const m = fieldMoney(j);
      return { cost: t.cost + m.cost, paid: t.paid + m.paid, toPay: t.toPay + (j.status === 'approved' ? m.toPay : 0), ebmLeft: t.ebmLeft + (j.status === 'approved' ? m.ebmLeft : 0) };
    },
    { cost: 0, paid: 0, toPay: 0, ebmLeft: 0 },
  );
  const waitingAsks = live.flatMap((j) => (j.status === 'approved' ? j.requests.filter((r) => r.status === 'waiting').map((r) => ({ j, r })) : []));
  const byPerson = [...live.filter((j) => j.status === 'approved' && fieldMoney(j).ebmLeft > 0).reduce((map, j) => map.set(j.in_charge, [...(map.get(j.in_charge) ?? []), j]), new Map<string, FieldJob[]>())];

  return (
    <>
      <div className="page-head">
        <h1>Field jobs</h1>
        <span className="spacer" />
        <input type="search" placeholder="Search job number, client, person in charge…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 'min(300px, 100%)' }} aria-label="Search field jobs" />
        {can(me.role, 'field_pay') && (
          <button className="btn" onClick={() => setReport(true)}>
            Monthly report
          </button>
        )}
        <button className="btn primary" onClick={() => setForm({ kind: 'edit', job: null })}>
          + New job
        </button>
      </div>

      <div className="fj-tiles">
        <div><span>Total cost</span><b>{money(tot.cost)}</b></div>
        <div><span>Paid</span><b>{money(tot.paid)}</b></div>
        <div><span>Still to pay</span><b className={tot.toPay ? 'neg' : ''}>{money(tot.toPay)}</b></div>
        <div><span>EBM not received</span><b className={tot.ebmLeft ? 'warn' : ''}>{money(tot.ebmLeft)}</b></div>
      </div>
      {!sees && <p className="muted small" style={{ marginTop: -6 }}>These are the jobs you made. Amounts are in RWF.</p>}

      {can(me.role, 'field_pay') && waitingAsks.length > 0 && (
        <div className="card">
          <div className="card-head"><h2>Money asked, waiting for payment ({waitingAsks.length})</h2></div>
          <table className="table">
            <thead><tr><th>Job</th><th>Person in charge</th><th>For</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>
              {waitingAsks.map(({ j, r }) => (
                <tr key={r.id}>
                  <td><b>{j.job_no}</b> <span className="muted">{j.client}</span></td>
                  <td>{j.in_charge}{j.in_charge_phone && <span className="muted"> · {j.in_charge_phone}</span>}</td>
                  <td>{r.reason} <span className="muted small">({r.by}, {sqmDate(r.at.slice(0, 10))})</span></td>
                  <td className="num"><b>{money(r.amount)}</b></td>
                  <td className="num"><button className="btn small primary" onClick={() => setForm({ kind: 'pay', job: j, req: r.id })}>Pay</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <div className="chips" role="group" aria-label="Show">
            {TABS.map(([t, label]) => (
              <button key={t} className={`chip${tab === t ? ' on' : ''}`} onClick={() => setTab(t)} aria-pressed={tab === t}>
                {label} ({found.filter((j) => inTab(j, t)).length})
              </button>
            ))}
          </div>
        </div>

        {tab === 'ebm' && byPerson.length > 0 && (
          <div className="fj-people">
            <h3 className="small">EBM to collect, by person in charge</h3>
            {byPerson.map(([name, js]) => (
              <div key={name} className="small">
                <b>{name}</b>: {money(js.reduce((t, j) => t + fieldMoney(j).ebmLeft, 0))}{' '}
                <span className="muted">({js.map((j) => `${j.job_no} ${money(fieldMoney(j).ebmLeft)}`).join(' · ')})</span>
              </div>
            ))}
          </div>
        )}

        {list.length === 0 ? (
          <Empty>{jobs.length === 0 ? 'No field jobs yet. Press “+ New job” to add the first one.' : 'No jobs here.'}</Empty>
        ) : (
          <div className="sj-list">
            {list.map((j) => (
              <JobCard key={j.id} j={j} open={(kind, req) => setForm(kind === 'edit' ? { kind, job: j } : { kind, job: j, req })} />
            ))}
          </div>
        )}
      </div>

      {form?.kind === 'edit' && <JobForm job={form.job} onClose={() => setForm(null)} />}
      {form?.kind === 'decide' && <DecideForm job={form.job} onClose={() => setForm(null)} />}
      {form?.kind === 'ask' && <AskForm job={form.job} reqId={form.req} onClose={() => setForm(null)} />}
      {form?.kind === 'pay' && <PayForm job={form.job} reqId={form.req} onClose={() => setForm(null)} />}
      {form?.kind === 'ebm' && <EbmForm job={form.job} onClose={() => setForm(null)} />}
      {form?.kind === 'cancel' && <CancelForm job={form.job} onClose={() => setForm(null)} />}
      {report && <ReportForm onClose={() => setReport(false)} />}
    </>
  );
}

type Open = (kind: 'edit' | 'decide' | 'ask' | 'pay' | 'ebm' | 'cancel', req?: string) => void;

function JobCard({ j, open }: { j: FieldJob; open: Open }) {
  const { me, dispatch, toast } = useStore();
  const [editPay, setEditPay] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  if (!me) return null;
  const m = fieldMoney(j);
  const mine = j.created_by === me.user_id;
  const boss = can(me.role, 'field_edit');
  const live = !j.cancelled;
  const approved = live && j.status === 'approved';
  const end = new Date(`${j.start_date}T12:00:00Z`);
  end.setUTCDate(end.getUTCDate() + j.days - 1);
  const canFinish = approved && m.toPay === 0 && m.ebmLeft === 0;

  const contract = async () => {
    setPdfBusy(true);
    try {
      const { buildFieldContract } = await import('../lib/fieldPdf');
      await saveFile(`${j.job_no}-${j.client.replace(/[^\w]+/g, '-')}.pdf`, await buildFieldContract(j, me.name || me.email, (p) => backend.photoUrl(p, 'field-jobs')));
    } catch (e) {
      toast(`Could not make the PDF: ${(e as Error).message}`, 'error');
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <article className={`sj-card${j.cancelled ? ' gone' : ''}`}>
      {j.cancelled && (
        <div className="sj-deleted small">
          <b>Cancelled</b> by {j.cancelled_by_name || 'someone'}
          {j.cancelled_at && ` on ${fmtDateTime(j.cancelled_at)}`}
          <div>Reason: {j.cancel_reason}</div>
        </div>
      )}
      <div className="sj-top">
        <span className="pill so-no">{j.job_no}</span>
        <span className="pill">{fieldJobLabel(j)}</span>
        <span className={`pill ${STATUS[j.status][1]}`}>{STATUS[j.status][0]}</span>
        {approved && m.toPay > 0 && <span className="pill rejected">To pay {money(m.toPay)}</span>}
        {approved && m.ebmLeft > 0 && <span className="pill pending">EBM missing {money(m.ebmLeft)}</span>}
        {j.requests.some((r) => r.status === 'waiting') && live && <span className="pill pending">Money asked</span>}
      </div>
      <h3 className="sj-client">
        {j.client}
        {j.site && <span className="muted"> · {j.site}</span>}
      </h3>
      <div className="small muted">
        Person in charge: <b className="fj-ink">{j.in_charge}</b>
        {j.in_charge_phone && ` · ${j.in_charge_phone}`} · {j.days} day{j.days > 1 ? 's' : ''}: {sqmDate(j.start_date)}
        {j.days > 1 && ` to ${sqmDate(end.toISOString().slice(0, 10))}`}
        {j.so_number && ` · ${j.so_number}`}
      </div>
      {j.details && <p className="small" style={{ margin: '6px 0' }}>{j.details}</p>}
      {j.status === 'rejected' && j.decide_note && <p className="small neg">Sent back by {j.decided_by_name}: {j.decide_note}</p>}

      <div className="fj-tiles small-tiles">
        <div><span>Total cost</span><b>{money(m.cost)}</b></div>
        <div><span>Paid</span><b>{money(m.paid)}</b></div>
        <div><span>Still to pay</span><b className={m.toPay && live ? 'neg' : ''}>{money(m.toPay)}</b></div>
        <div><span>EBM received / needed</span><b className={m.ebmLeft && live ? 'warn' : ''}>{money(m.ebm)} / {money(m.ebmNeeded)}</b></div>
      </div>

      <details className="small">
        <summary className="muted">{(j.pieces ?? []).length > 0 ? `Pieces (${j.pieces.length}) and cost lines (${j.lines.length})` : `Cost lines (${j.lines.length})`}</summary>
        <div className="fj-scroll"><table className="table fj-lines">
          <thead><tr><th>Line</th><th className="num">Qty / sqm / days</th><th className="num">Price</th><th className="num">Total</th><th>EBM</th></tr></thead>
          <tbody>
            {fieldLinesByPiece(j).map((part, n, all) => (
              <Fragment key={part.piece?.id ?? 'job'}>
                {(j.pieces ?? []).length > 0 && (
                  <tr className="fj-piece-row"><td colSpan={3}><b>{part.piece ? `${n + 1}. ${fieldPieceName(part.piece)}` : 'For the whole job'}</b></td><td className="num"><b>{money(part.total)}</b></td><td /></tr>
                )}
                {part.lines.map((l) => (
                  <tr key={l.id}>
                    <td><span className="muted">{FIELD_GROUPS[l.group]}:</span> {l.what}</td>
                    <td className="num">{l.qty}{l.group === 'pasting' ? ' sqm' : ''}</td>
                    <td className="num">{money(l.unit_price)}</td>
                    <td className="num">{money(l.qty * l.unit_price)}</td>
                    <td>{l.ebm === 'needed' ? 'Needed' : <span className="muted">Not needed</span>}</td>
                  </tr>
                ))}
                {part.piece && !part.lines.length && all.length > 0 && <tr><td colSpan={5} className="muted">No lines yet.</td></tr>}
              </Fragment>
            ))}
          </tbody>
        </table></div>
      </details>

      {j.files.length > 0 && (
        <div className="sj-photos">
          {j.files.map((f, i) => <FileThumb key={f} path={f} label={`Picture ${i + 1} of ${j.job_no}`} />)}
        </div>
      )}

      {j.requests.length > 0 && (
        <div className="fj-block">
          <h4>Money asked</h4>
          {j.requests.map((r) => (
            <div key={r.id} className="fj-row small">
              <span>{sqmDate(r.at.slice(0, 10))}</span>
              <span className="grow">{r.reason} <span className="muted">· {r.by}{r.note ? ` · ${r.note}` : ''}</span></span>
              <b>{money(r.amount)}</b>
              <span className={`pill ${r.status === 'paid' ? 'approved' : r.status === 'refused' ? 'rejected' : 'pending'}`}>{r.status === 'paid' ? 'Paid' : r.status === 'refused' ? 'Refused' : 'Waiting for Finance'}</span>
              {approved && r.status === 'waiting' && can(me.role, 'field_pay') && <button className="btn small primary" onClick={() => open('pay', r.id)}>Pay</button>}
              {approved && r.status === 'waiting' && boss && <button className="btn small ghost" onClick={() => open('ask', r.id)}>Change</button>}
            </div>
          ))}
        </div>
      )}

      {j.payments.length > 0 && (
        <div className="fj-block">
          <h4>Payments</h4>
          {j.payments.map((p) => (
            <div key={p.id} className="fj-row small">
              <span>{sqmDate(p.date)}</span>
              <span className="grow">{PAY_METHODS[p.method]}{p.ref && ` · ${p.ref}`} <span className="muted">· {p.by}{p.note ? ` · ${p.note}` : ''}</span></span>
              <b>{money(p.amount)}</b>
              {p.proof.map((f, i) => <FileThumb key={f} path={f} label={`Proof ${i + 1}`} tiny />)}
              {boss && live && j.status !== 'done' && <button className="btn small ghost" onClick={() => setEditPay(p.id)}>Change</button>}
            </div>
          ))}
        </div>
      )}

      {j.ebms.length > 0 && (
        <div className="fj-block">
          <h4>EBM receipts</h4>
          {j.ebms.map((e) => (
            <div key={e.id} className="fj-row small">
              <span>{sqmDate(e.date)}</span>
              <span className="grow"><b>{e.number}</b>{e.what && ` · ${e.what}`} <span className="muted">· {e.by}</span></span>
              <b>{money(e.amount)}</b>
              <FileThumb path={e.file} label={`EBM ${e.number}`} tiny />
              {approved && (e.by_id === me.user_id || boss) && (
                <button className="btn small ghost" onClick={() => confirm(`Remove EBM ${e.number}?`) && dispatch({ kind: 'fieldEbmRemove', id: newId(), job_id: j.id, ebm_id: e.id, note: '' }) && toast('EBM removed')}>
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {approved && m.ebmLeft > 0 && m.paid > 0 && <p className="small warn-box">EBM still to collect from {j.in_charge}: {money(m.ebmLeft)}</p>}

      <details className="small">
        <summary className="muted">History ({j.updates.length})</summary>
        <ul className="sj-hist">
          {[...j.updates].reverse().map((u, i) => (
            <li key={i}>
              {fmtDateTime(u.at)} · {u.note} <span className="muted">({u.by})</span>
            </li>
          ))}
        </ul>
      </details>
      <div className="muted small" style={{ marginTop: 4 }}>
        Made by {j.created_by_name || 'someone'} · {fmtDateTime(j.created_at)}
        {j.decided_at && j.status !== 'rejected' && j.status !== 'pending' && ` · approved by ${j.decided_by_name} on ${sqmDate(j.decided_at.slice(0, 10))}`}
      </div>

      {live && (
        <div className="sj-actions">
          {j.status === 'pending' && can(me.role, 'approve') && <button className="btn small primary" onClick={() => open('decide')}>Approve / send back</button>}
          {approved && (mine || boss) && <button className="btn small" onClick={() => open('ask')}>Ask for money</button>}
          {approved && can(me.role, 'field_pay') && m.toPay > 0 && <button className="btn small" onClick={() => open('pay')}>Add payment</button>}
          {approved && (mine || can(me.role, 'field_all')) && <button className="btn small" onClick={() => open('ebm')}>Upload EBM</button>}
          {j.status !== 'done' && (boss || (mine && j.status === 'rejected')) && <button className="btn small ghost" onClick={() => open('edit')}>{boss ? 'Edit prices / job' : 'Fix and send again'}</button>}
          <button className="btn small ghost" onClick={contract} disabled={pdfBusy}>{pdfBusy ? 'Making PDF…' : 'Contract PDF'}</button>
          {approved && (mine || can(me.role, 'field_all')) && (
            <button
              className={`btn small${canFinish ? ' primary' : ' ghost'}`}
              title={canFinish ? 'Mark the job as done' : 'Locked until everything is paid and the EBM is received'}
              onClick={() =>
                canFinish
                  ? dispatch({ kind: 'fieldDone', id: newId(), job_id: j.id }) && toast(`${j.job_no} is done`)
                  : toast(`Not yet: ${m.toPay ? `${money(m.toPay)} still to pay` : ''}${m.toPay && m.ebmLeft ? ' and ' : ''}${m.ebmLeft ? `EBM missing ${money(m.ebmLeft)}` : ''}.`, 'error')
              }
            >
              {canFinish ? 'Finish job' : 'Finish job (locked)'}
            </button>
          )}
          {j.status !== 'done' && (boss || (mine && (j.status === 'pending' || j.status === 'rejected'))) && <button className="btn small ghost" onClick={() => open('cancel')}>Cancel job</button>}
        </div>
      )}
      {editPay && <PaySetForm job={j} payId={editPay} onClose={() => setEditPay(null)} />}
    </article>
  );
}

const blankLine = (group: FieldGroup, piece: string | null = null): FieldLine => ({ id: newId().slice(0, 12), group, what: '', qty: 1, unit_price: 0, ebm: group === 'item' ? 'needed' : 'not_needed', piece });
const QTY_LABEL: Record<FieldGroup, string> = { item: 'Qty', pasting: 'SQM', labour: 'Days', transport: 'Trips' };
const WHAT_HINT: Record<FieldGroup, string> = { item: 'Item (e.g. aluminium profile 6 m)', pasting: 'What is pasted (e.g. backlit film)', labour: 'Who (e.g. 2 fitters)', transport: 'Transport (e.g. truck to site)' };

function JobForm({ job, onClose }: { job: FieldJob | null; onClose: () => void }) {
  const { me, dispatch, toast } = useStore();
  // Jobs made before pieces open as one piece holding their lines (transport stays for the whole job).
  const start0 = useMemo(() => {
    if (job?.pieces?.length) return { pieces: job.pieces, lines: job.lines };
    const first: FieldPiece = { id: newId().slice(0, 12), kind: job ? (fieldKinds(job.kind)[0] ?? 'other') : 'lightbox', size: '', qty: 1 };
    if (!job) return { pieces: [first], lines: [blankLine('item', first.id)] };
    return { pieces: [first], lines: job.lines.map((l) => (l.group === 'transport' ? { ...l, piece: null } : { ...l, piece: first.id })) };
  }, [job]);
  const [pieces, setPieces] = useState<FieldPiece[]>(start0.pieces);
  const [client, setClient] = useState(job?.client ?? '');
  const [inCharge, setInCharge] = useState(job?.in_charge ?? '');
  const [phone, setPhone] = useState(job?.in_charge_phone ?? '');
  const [start, setStart] = useState(job?.start_date ?? kigaliDay());
  const [days, setDays] = useState(String(job?.days ?? 1));
  const [site, setSite] = useState(job?.site ?? '');
  const [so, setSo] = useState(job?.so_number ?? '');
  const [details, setDetails] = useState(job?.details ?? '');
  const [lines, setLines] = useState<FieldLine[]>(start0.lines);
  const [files, setFiles] = useState<string[]>(job?.files ?? []);
  const [reason, setReason] = useState('');
  const [uploading, setUploading] = useState(0);
  const total = lines.reduce((t, l) => t + (l.qty || 0) * (l.unit_price || 0), 0);
  const isBossEdit = !!job && can(me?.role, 'field_edit') && job.status !== 'rejected';

  const setLine = (id: string, patch: Partial<FieldLine>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const add = async (picked: File[]) => {
    for (const f of picked.slice(0, Math.max(0, 20 - files.length))) {
      const path = await upload(f, toast, setUploading);
      if (path) setFiles((ps) => [...ps, path]);
    }
  };
  const onPaste = (e: ClipboardEvent) => {
    const picked = [...e.clipboardData.files];
    if (picked.length) {
      e.preventDefault();
      add(picked);
    }
  };
  const save = () => {
    if (uploading) return toast('Wait: pictures are still uploading.', 'error');
    if (!pieces.length) return toast('Add at least one piece (lightbox, banner frame…).', 'error');
    const fields: FieldFields = { kind: fieldKindValue(pieces.map((p) => p.kind)), pieces, client, in_charge: inCharge, in_charge_phone: phone, start_date: start, days: Number(days), site, so_number: so, details, lines: lines.filter((l) => l.what.trim() || l.unit_price), files };
    if (dispatch({ kind: 'saveField', id: newId(), job_id: job?.id ?? newId(), job: fields, reason })) {
      toast(job ? 'Job saved' : 'Job sent for approval');
      onClose();
    }
  };

  const setPiece = (id: string, patch: Partial<FieldPiece>) => setPieces((ps) => ps.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const removePiece = (pc: FieldPiece, n: number) => {
    const has = lines.some((l) => l.piece === pc.id && (l.what.trim() || l.unit_price));
    if (has && !confirm(`Remove piece ${n} (${fieldPieceName(pc)}) and its lines?`)) return;
    setPieces((ps) => ps.filter((x) => x.id !== pc.id));
    setLines((ls) => ls.filter((l) => l.piece !== pc.id));
  };
  const lineRow = (l: FieldLine) => (
    <div key={l.id} className="fj-line">
      <select value={l.group} onChange={(e) => setLine(l.id, { group: e.target.value as FieldGroup })} aria-label="Kind of line" style={{ width: 'auto' }}>
        {(Object.keys(FIELD_GROUPS) as FieldGroup[]).map((g) => <option key={g} value={g}>{FIELD_GROUPS[g]}</option>)}
      </select>
      <input className="grow" value={l.what} onChange={(e) => setLine(l.id, { what: e.target.value })} maxLength={160} placeholder={WHAT_HINT[l.group]} aria-label="What" />
      <input type="number" min="0" step="any" value={l.qty || ''} onChange={(e) => setLine(l.id, { qty: Number(e.target.value) })} aria-label={QTY_LABEL[l.group]} placeholder={QTY_LABEL[l.group]} style={{ width: 80 }} />
      <input type="number" min="0" step="any" value={l.unit_price || ''} onChange={(e) => setLine(l.id, { unit_price: Number(e.target.value) })} aria-label={l.group === 'pasting' ? 'Price / sqm' : 'Price'} placeholder={l.group === 'pasting' ? 'Price / sqm' : 'Price'} style={{ width: 110 }} />
      <span className="num fj-sum">{money((l.qty || 0) * (l.unit_price || 0))}</span>
      <select value={l.ebm} onChange={(e) => setLine(l.id, { ebm: e.target.value as FieldLine['ebm'] })} aria-label="EBM" style={{ width: 'auto' }}>
        <option value="needed">EBM needed</option>
        <option value="not_needed">No EBM</option>
      </select>
      <button className="btn small ghost" onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))} aria-label="Remove line">✕</button>
    </div>
  );
  const addButtons = (piece: string | null, groups: FieldGroup[]) => (
    <div className="fj-adds">
      {groups.map((g) => <button key={g} className="btn small ghost" onClick={() => setLines((ls) => [...ls, blankLine(g, piece)])}>+ {g === 'item' ? 'Item' : FIELD_GROUPS[g]}</button>)}
    </div>
  );
  const sumOf = (ls: FieldLine[]) => ls.reduce((t, l) => t + (l.qty || 0) * (l.unit_price || 0), 0);
  const known = new Set(pieces.map((p) => p.id));
  const jobLines = lines.filter((l) => !l.piece || !known.has(l.piece));

  return (
    <Modal
      title={job ? `Edit ${job.job_no}` : 'New field job'}
      onClose={onClose}
      footer={
        <>
          <b>Total cost: {money(total)} RWF</b>
          <span className="spacer" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={save}>{job ? (job.status === 'rejected' && !isBossEdit ? 'Send again' : 'Save') : 'Send for approval'}</button>
        </>
      }
    >
      <div className="fields" onPaste={onPaste}>
        <Field label="Client of the job *"><input value={client} onChange={(e) => setClient(e.target.value)} maxLength={120} autoFocus /></Field>
        <Field label="Person in charge (who does the job) *"><input value={inCharge} onChange={(e) => setInCharge(e.target.value)} maxLength={120} /></Field>
        <Field label="Phone of the person in charge"><input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} inputMode="tel" /></Field>
        <Field label="Start date *"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Days of the job *"><input type="number" min="1" max="365" value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        <Field label="Site / location"><input value={site} onChange={(e) => setSite(e.target.value)} maxLength={200} /></Field>
        <Field label="SO number (if any)"><input value={so} onChange={(e) => setSo(e.target.value)} maxLength={60} /></Field>
      </div>
      <Field label="Job details" full>
        <textarea value={details} onChange={(e) => setDetails(e.target.value)} rows={2} maxLength={1000} placeholder="Double-sided lightbox 2 m x 1 m, aluminium frame, LED inside, fixed on the shop front" />
      </Field>
      <p className="muted small" style={{ margin: '6px 0 0' }}>Person making the job: <b>{job?.created_by_name ?? me?.name}</b>. Prices are in RWF.</p>

      <h3 className="small" style={{ margin: '14px 0 6px' }}>Pieces of the job <span className="muted">(each with its own materials, pasting and labour)</span></h3>
      {pieces.map((pc, n) => {
        const ls = lines.filter((l) => l.piece === pc.id);
        return (
          <section key={pc.id} className="fj-piece" aria-label={`Piece ${n + 1}`}>
            <div className="fj-piece-head">
              <b>Piece {n + 1}</b>
              <select value={pc.kind} onChange={(e) => setPiece(pc.id, { kind: e.target.value as FieldKind })} aria-label={`Type of piece ${n + 1}`} style={{ width: 'auto' }}>
                {(Object.keys(FIELD_KINDS) as FieldKind[]).map((k) => <option key={k} value={k}>{FIELD_KINDS[k]}</option>)}
              </select>
              <input className="grow" value={pc.size} onChange={(e) => setPiece(pc.id, { size: e.target.value })} maxLength={80} placeholder="Size (e.g. 3 m x 2 m)" aria-label={`Size of piece ${n + 1}`} />
              <label className="small muted fj-pqty">How many <input type="number" min="1" max="1000" value={pc.qty || ''} onChange={(e) => setPiece(pc.id, { qty: Number(e.target.value) })} aria-label={`How many of piece ${n + 1}`} style={{ width: 64 }} /></label>
              {pieces.length > 1 && <button className="btn small ghost" onClick={() => removePiece(pc, n + 1)} aria-label={`Remove piece ${n + 1}`}>✕</button>}
            </div>
            {ls.map(lineRow)}
            <div className="fj-piece-foot">
              {addButtons(pc.id, ['item', 'pasting', 'labour', 'transport'])}
              <span className="small">Piece total <b>{money(sumOf(ls))}</b></span>
            </div>
          </section>
        );
      })}
      <button className="btn small" onClick={() => setPieces((ps) => [...ps, { id: newId().slice(0, 12), kind: 'banner_frame', size: '', qty: 1 }])}>+ Add piece</button>

      <h3 className="small" style={{ margin: '14px 0 6px' }}>For the whole job <span className="muted">(e.g. transport to site)</span></h3>
      {jobLines.map(lineRow)}
      {addButtons(null, ['transport', 'labour', 'item'])}

      <h3 className="small" style={{ margin: '14px 0 6px' }}>Pictures and screenshots of the job <span className="muted">(up to 20)</span></h3>
      <div className="sj-photos" onPaste={onPaste}>
        {files.map((f, i) => (
          <span key={f} className="sj-thumb">
            <FileThumb path={f} label={`Picture ${i + 1}`} plain />
            <button className="sj-x" onClick={() => setFiles((ps) => ps.filter((x) => x !== f))} aria-label={`Remove picture ${i + 1}`}>✕</button>
          </span>
        ))}
        {uploading > 0 && <span className="sj-thumb sj-wait small muted">Adding…</span>}
        {files.length < 20 && (
          <label className="sj-thumb sj-add small">
            + Add photo / PDF
            <input type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ''; }} />
          </label>
        )}
      </div>
      {isBossEdit && job?.status !== 'pending' && (
        <Field label="Reason for the change (kept in the history)" full>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Market price is lower" />
        </Field>
      )}
    </Modal>
  );
}

function DecideForm({ job, onClose }: { job: FieldJob; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const [note, setNote] = useState('');
  const go = (approve: boolean) => dispatch({ kind: 'fieldDecide', id: newId(), job_id: job.id, approve, note }) && (toast(approve ? `${job.job_no} approved` : `${job.job_no} sent back`), onClose());
  return (
    <Modal title={`${job.job_no} · ${job.client}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn danger" onClick={() => go(false)}>Send back</button><button className="btn primary" onClick={() => go(true)}>Approve</button></>}>
      <p className="small">Total cost <b>{money(job.cost_total)} RWF</b> · person in charge <b>{job.in_charge}</b> · {job.days} day{job.days > 1 ? 's' : ''}</p>
      <Field label="Note (needed to send back)" full>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Aluminium is too expensive, ask another price" />
      </Field>
    </Modal>
  );
}

function AskForm({ job, reqId, onClose }: { job: FieldJob; reqId?: string; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const req = job.requests.find((r) => r.id === reqId);
  const m = fieldMoney(job);
  const [amount, setAmount] = useState(String(req?.amount ?? Math.max(0, m.toPay - m.asked) ?? ''));
  const [text, setText] = useState('');
  const save = (refuse = false) => {
    const ok = req
      ? dispatch({ kind: 'fieldAskSet', id: newId(), job_id: job.id, req_id: req.id, amount: Number(amount), refuse, note: text })
      : dispatch({ kind: 'fieldAsk', id: newId(), job_id: job.id, req_id: newId().slice(0, 12), amount: Number(amount), reason: text });
    if (ok) {
      toast(req ? (refuse ? 'Money asked refused' : 'Amount changed') : 'Money asked: Finance will see it');
      onClose();
    }
  };
  return (
    <Modal
      title={req ? `Change money asked · ${job.job_no}` : `Ask for money · ${job.job_no}`}
      onClose={onClose}
      footer={<><span className="spacer" />{req && <button className="btn danger" onClick={() => save(true)}>Refuse</button>}<button className="btn primary" onClick={() => save()}>{req ? 'Save amount' : 'Ask Finance'}</button></>}
    >
      <p className="small">Left to pay: <b>{money(m.toPay)}</b>{m.asked > 0 && <> · already asked and waiting: <b>{money(m.asked)}</b></>}</p>
      {req && <p className="small muted">Asked: {money(req.amount)} for “{req.reason}” by {req.by}</p>}
      <div className="fields">
        <Field label="Amount (RWF) *"><input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
        <Field label={req ? 'Reason for the change *' : 'What is it for? *'}>
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder={req ? 'Advance is 40%' : 'Advance for items'} />
        </Field>
      </div>
    </Modal>
  );
}

function PayForm({ job, reqId, onClose }: { job: FieldJob; reqId?: string; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const req = job.requests.find((r) => r.id === reqId && r.status === 'waiting');
  const m = fieldMoney(job);
  const [amount, setAmount] = useState(String(req?.amount ?? m.toPay));
  const [method, setMethod] = useState<PayMethod>('momo');
  const [ref, setRef] = useState('');
  const [date, setDate] = useState(kigaliDay());
  const [proof, setProof] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);
  const add = async (picked: File[]) => {
    for (const f of picked.slice(0, 5 - proof.length)) {
      const path = await upload(f, toast, setUploading);
      if (path) setProof((ps) => [...ps, path]);
    }
  };
  const save = () => {
    if (uploading) return toast('Wait: the proof is still uploading.', 'error');
    if (dispatch({ kind: 'fieldPay', id: newId(), job_id: job.id, pay_id: newId().slice(0, 12), req_id: req?.id ?? null, amount: Number(amount), method, ref, date, proof })) {
      toast(`Payment saved for ${job.job_no}`);
      onClose();
    }
  };
  return (
    <Modal title={`Pay ${job.in_charge} · ${job.job_no}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save payment</button></>}>
      <p className="small">{job.client} · total {money(m.cost)} · paid {money(m.paid)} · <b>left to pay {money(m.toPay)}</b>{req && <> · money asked: “{req.reason}”</>}</p>
      <div className="fields" onPaste={(e) => { const p = [...e.clipboardData.files]; if (p.length) { e.preventDefault(); add(p); } }}>
        <Field label="Amount paid (RWF) *"><input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
        <Field label="Paid by *">
          <select value={method} onChange={(e) => setMethod(e.target.value as PayMethod)}>
            {(Object.keys(PAY_METHODS) as PayMethod[]).map((k) => <option key={k} value={k}>{PAY_METHODS[k]}</option>)}
          </select>
        </Field>
        <Field label="Date *"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Reference"><input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={100} placeholder="MoMo ref 7781 2290" /></Field>
      </div>
      <h3 className="small" style={{ margin: '12px 0 6px' }}>Proof of payment (screenshot) *</h3>
      <div className="sj-photos">
        {proof.map((f, i) => (
          <span key={f} className="sj-thumb">
            <FileThumb path={f} label={`Proof ${i + 1}`} plain />
            <button className="sj-x" onClick={() => setProof((ps) => ps.filter((x) => x !== f))} aria-label={`Remove proof ${i + 1}`}>✕</button>
          </span>
        ))}
        {uploading > 0 && <span className="sj-thumb sj-wait small muted">Adding…</span>}
        {proof.length < 5 && (
          <label className="sj-thumb sj-add small">
            + Add screenshot
            <input type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ''; }} />
          </label>
        )}
      </div>
      <p className="muted small">You can also paste a screenshot here (Ctrl+V / ⌘V).</p>
    </Modal>
  );
}

function PaySetForm({ job, payId, onClose }: { job: FieldJob; payId: string; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const p = job.payments.find((x) => x.id === payId)!;
  const [amount, setAmount] = useState(String(p.amount));
  const [note, setNote] = useState('');
  return (
    <Modal
      title={`Change payment · ${job.job_no}`}
      onClose={onClose}
      footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => dispatch({ kind: 'fieldPaySet', id: newId(), job_id: job.id, pay_id: p.id, amount: Number(amount), note }) && (toast('Payment changed'), onClose())}>Save</button></>}
    >
      <p className="small">{sqmDate(p.date)} · {PAY_METHODS[p.method]} · {money(p.amount)} by {p.by}</p>
      <div className="fields">
        <Field label="Correct amount (RWF) *"><input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
        <Field label="Reason *"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} /></Field>
      </div>
    </Modal>
  );
}

function EbmForm({ job, onClose }: { job: FieldJob; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const m = fieldMoney(job);
  const [number, setNumber] = useState('');
  const [date, setDate] = useState(kigaliDay());
  const [what, setWhat] = useState('');
  const [amount, setAmount] = useState('');
  const [file, setFile] = useState('');
  const [uploading, setUploading] = useState(0);
  const save = () => {
    if (uploading) return toast('Wait: the photo is still uploading.', 'error');
    if (dispatch({ kind: 'fieldEbm', id: newId(), job_id: job.id, ebm_id: newId().slice(0, 12), number, date, what, amount: Number(amount), file })) {
      toast(`EBM added to ${job.job_no}`);
      onClose();
    }
  };
  return (
    <Modal title={`Upload EBM · ${job.job_no}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save EBM</button></>}>
      <p className="small">{job.client} · {job.in_charge} · EBM needed {money(m.ebmNeeded)} · received {money(m.ebm)} · <b>missing {money(m.ebmLeft)}</b></p>
      <div className="fields">
        <Field label="EBM number *"><input value={number} onChange={(e) => setNumber(e.target.value)} maxLength={60} autoFocus /></Field>
        <Field label="EBM date *"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Amount on the EBM (RWF) *"><input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="For (items)"><input value={what} onChange={(e) => setWhat(e.target.value)} maxLength={200} placeholder="Aluminium profiles" /></Field>
      </div>
      <h3 className="small" style={{ margin: '12px 0 6px' }}>Photo of the EBM *</h3>
      <div className="sj-photos" onPaste={async (e) => { const f = e.clipboardData.files[0]; if (f) { e.preventDefault(); setFile((await upload(f, toast, setUploading)) || file); } }}>
        {file && (
          <span className="sj-thumb">
            <FileThumb path={file} label="EBM photo" plain />
            <button className="sj-x" onClick={() => setFile('')} aria-label="Remove photo">✕</button>
          </span>
        )}
        {uploading > 0 && <span className="sj-thumb sj-wait small muted">Adding…</span>}
        {!file && !uploading && (
          <label className="sj-thumb sj-add small">
            + Add photo / PDF
            <input type="file" accept="image/*,application/pdf" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setFile((await upload(f, toast, setUploading)) || ''); }} />
          </label>
        )}
      </div>
    </Modal>
  );
}

function CancelForm({ job, onClose }: { job: FieldJob; onClose: () => void }) {
  const { dispatch, toast } = useStore();
  const [reason, setReason] = useState('');
  return (
    <Modal
      title={`Cancel ${job.job_no}`}
      onClose={onClose}
      footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Keep job</button><button className="btn danger" disabled={reason.trim().length < 3} onClick={() => dispatch({ kind: 'cancelField', id: newId(), job_id: job.id, reason }) && (toast('Job cancelled: it is kept under Cancelled'), onClose())}>Cancel job</button></>}
    >
      <Field label="Why is this job cancelled? *" full><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus /></Field>
    </Modal>
  );
}

function ReportForm({ onClose }: { onClose: () => void }) {
  const { data, me, toast } = useStore();
  const [month, setMonth] = useState(kigaliDay().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      const { buildFieldMonthly } = await import('../lib/fieldPdf');
      await saveFile(`Field-jobs-${month}.pdf`, await buildFieldMonthly(data.fieldJobs, month, me?.name || me?.email || ''));
      onClose();
    } catch (e) {
      toast(`Could not make the report: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Monthly field jobs report" onClose={onClose} footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={make} disabled={busy}>{busy ? 'Making PDF…' : 'Download PDF'}</button></>}>
      <Field label="Month" full><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
      <p className="small muted">Summary of the month, money by person in charge, every job made that month, and what is still to pay and the EBM still missing on all jobs.</p>
    </Modal>
  );
}

export async function upload(f: File, toast: (m: string, k?: 'error') => void, setUploading: (fn: (n: number) => number) => void, bucket: FileBucket = 'field-jobs'): Promise<string | null> {
  const pdf = f.type === 'application/pdf';
  if (!pdf && !f.type.startsWith('image/')) {
    toast(`${f.name}: only pictures and PDFs can be added.`, 'error');
    return null;
  }
  if (pdf && f.size > 10 * 1024 * 1024) {
    toast(`${f.name} is bigger than 10 MB.`, 'error');
    return null;
  }
  setUploading((n) => n + 1);
  try {
    return await backend.uploadPhoto(pdf ? f : await shrinkPhoto(f), bucket);
  } catch (e) {
    toast(`Could not add ${f.name}: ${(e as Error).message}`, 'error');
    return null;
  } finally {
    setUploading((n) => n - 1);
  }
}

/** A picture thumbnail or a PDF tile; opens full size in a new tab. */
export function FileThumb({ path, label, plain, tiny, bucket = 'field-jobs' }: { path: string; label: string; plain?: boolean; tiny?: boolean; bucket?: FileBucket }) {
  const pdf = path.endsWith('.pdf') || path.startsWith('data:application/pdf');
  const [url, setUrl] = useState(path.startsWith('data:') ? path : '');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (url) return;
    let live = true;
    backend.photoUrl(path, bucket).then((u) => live && setUrl(u), () => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [path, url, bucket]);
  const inner = failed ? <span className="small muted">Not available</span> : !url ? <span className="small muted">…</span> : pdf ? <span className="so-pdf">PDF</span> : <img src={url} alt="" loading="lazy" />;
  if (plain) return inner;
  const cls = `sj-thumb${tiny ? ' tiny' : ''}`;
  return url && !failed ? (
    <a className={cls} href={url} target="_blank" rel="noreferrer" aria-label={`Open ${label}`}>{inner}</a>
  ) : (
    <span className={cls}>{inner}</span>
  );
}

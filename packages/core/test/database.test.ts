// Runs the real Supabase migrations in an in-memory Postgres (PGlite) with a
// small stand-in for Supabase's auth schema, then checks permissions and the
// stock flows end to end.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const SHIM = `
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}');
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon nologin;
  create role authenticated nologin;
  create publication supabase_realtime;
`;

const migration = (f: string) =>
  readFileSync(new URL(`../../../supabase/migrations/${f}`, import.meta.url), 'utf8').replace(/create extension[^;]*;/g, '');

let db: PGlite;
const users: Record<string, string> = {};

async function signUp(name: string) {
  const id = randomUUID();
  users[name] = id;
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${name}@fca.rw`, { full_name: name }]);
  return id;
}

/** Run SQL as a signed-in user, through the same role the API uses. */
async function as<T = any>(name: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [users[name]]);
  await db.exec('set role authenticated');
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec('reset role');
  }
}

const qtyOf = async (id: string) => Number((await db.query<{ qty: string }>('select qty from items where id = $1', [id])).rows[0].qty);

let glossy: string;
let mesh: string;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SHIM);
  for (const f of ['0001_schema.sql', '0002_functions.sql', '0003_rls.sql', '0004_sqm.sql', '0005_calculator_role.sql', '0006_viewer_calculator_only.sql', '0007_team_and_reverse.sql', '0008_new_users_viewer.sql', '0009_special_jobs.sql', '0010_special_jobs_deleted.sql', '0011_approve_new_members.sql', '0012_catch_up_live.sql', '0013_sales_order_jobs.sql', '0014_field_jobs.sql', '0015_stock_purchases.sql', '0016_field_job_types.sql', '0017_field_job_pieces.sql']) await db.exec(migration(f));
  await db.exec('grant usage on schema public, auth to authenticated; grant select on all tables in schema public to authenticated;');
  for (const n of ['amin', 'stella', 'boss', 'mary', 'eric', 'carl', 'fina']) await signUp(n);
  for (const n of ['stella', 'boss', 'mary', 'eric', 'carl', 'fina']) await as('amin', 'select approve_member($1, true)', [users[n]]);
  await db.query(`update members set role = 'staff' where user_id = $1`, [users.stella]);
  await db.query(`update members set role = 'boss' where user_id = $1`, [users.boss]);
  await db.query(`update members set role = 'manager' where user_id = $1`, [users.mary]);
  await db.query(`update members set role = 'viewer' where user_id = $1`, [users.eric]);
  await db.query(`update members set role = 'finance' where user_id = $1`, [users.fina]);

  glossy = (await as('mary', `select (upsert_item($1, null, 'Glossy sticker', '1.27x50m', 'Print Media', 'Rolls', 5, '', 10)).id`, [randomUUID()]))[0].id;
  mesh = (await as('mary', `select (upsert_item($1, null, 'Mesh banner', '3.2X50M', 'Flexi Banner', 'Rolls', 0, '', 2)).id`, [randomUUID()]))[0].id;
}, 60_000);

describe('sign up and roles', () => {
  it('first user is Admin, later users start as Viewer', async () => {
    const rows = (await db.query<{ name: string; role: string }>('select name, role from members order by created_at')).rows;
    expect(rows[0]).toMatchObject({ name: 'amin', role: 'admin' });
    const fresh = await signUp('newbie');
    expect((await db.query<{ role: string }>('select role from members where user_id = $1', [fresh])).rows[0].role).toBe('viewer');
  });

  it('a new account waits for the Admin: it can sign in but sees and changes nothing', async () => {
    await signUp('stranger');
    expect((await db.query<{ approved: boolean }>('select approved from members where user_id = $1', [users.stranger])).rows[0].approved).toBe(false);
    expect((await as('stranger', 'select count(*)::int as n from sqm_materials'))[0].n).toBe(0);
    expect((await as('stranger', 'select approved from members'))).toEqual([{ approved: false }]); // only itself
    await expect(as('stranger', `select save_special_job($1, 'complimentary', 'X', 'Y', current_date, '[]', 'test')`, [randomUUID()])).rejects.toThrow(/not allowed/);
    await expect(as('stranger', 'select approve_member($1, true)', [users.stranger])).rejects.toThrow(/not allowed/);
    await expect(as('mary', 'select approve_member($1, true)', [users.stranger])).rejects.toThrow(/not allowed/);
    await as('amin', 'select approve_member($1, true)', [users.stranger]);
    expect((await as('stranger', 'select count(*)::int as n from sqm_materials'))[0].n).toBeGreaterThan(0);
    await as('amin', 'select approve_member($1, false)', [users.stranger]); // blocked again
    expect((await as('stranger', 'select count(*)::int as n from sqm_materials'))[0].n).toBe(0);
    await expect(as('amin', 'select approve_member($1, false)', [users.amin])).rejects.toThrow(/block yourself/);
  });

  it('only Admin can change roles, and the last Admin cannot be demoted', async () => {
    await expect(as('mary', `select set_role($1, 'admin')`, [users.mary])).rejects.toThrow(/not allowed/);
    await expect(as('amin', `select set_role($1, 'staff')`, [users.amin])).rejects.toThrow(/at least one Admin/);
  });
});

describe('row-level security', () => {
  it('signed-in users can read but not write tables directly', async () => {
    expect((await as('eric', 'select count(*)::int as n from items'))[0].n).toBe(0); // viewers: calculator only
    await expect(as('amin', `update items set qty = 999`)).rejects.toThrow(/permission denied/);
    await expect(as('amin', `delete from moves`)).rejects.toThrow(/permission denied/);
    await expect(as('amin', `insert into moves (id, type) values (gen_random_uuid(), 'in')`)).rejects.toThrow(/permission denied/);
  });

  it('the internal move function cannot be called from the API', async () => {
    await expect(
      as('amin', `select fca_apply_move(gen_random_uuid(), $1, 'in', 5, null, '', '', '', null)`, [glossy]),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('stock in / out', () => {
  it('Staff can stock in and out; movement records who and the balance', async () => {
    await as('stella', `select record_move($1, $2, 'in', 4, null, '', '', 'Delivery')`, [randomUUID(), glossy]);
    const [m] = await as('stella', `select * from record_move($1, $2, 'out', 3, 150, 'MTN', 'Billboard')`, [randomUUID(), glossy]);
    expect(Number(m.delta)).toBe(-3);
    expect(Number(m.balance)).toBe(11);
    expect(Number(m.metres)).toBe(150);
    expect(m.user_name).toBe('stella');
    expect(m.item_name).toBe('GLOSSY STICKER 1.27X50M');
    expect(await qtyOf(glossy)).toBe(11);
  });

  it('a change sent twice (offline retry) is saved once', async () => {
    const id = randomUUID();
    await as('stella', `select record_move($1, $2, 'out', 1)`, [id, glossy]);
    await as('stella', `select record_move($1, $2, 'out', 1)`, [id, glossy]);
    expect(await qtyOf(glossy)).toBe(10);
    expect((await db.query<{ n: number }>('select count(*)::int as n from moves where id = $1', [id])).rows[0].n).toBe(1);
  });

  it('cannot take out more than is in stock', async () => {
    await expect(as('stella', `select record_move($1, $2, 'out', 3)`, [randomUUID(), mesh])).rejects.toThrow(/Not enough stock/);
  });

  it('Staff cannot adjust, edit items or remove items; Viewers cannot stock out', async () => {
    await expect(as('stella', `select record_move($1, $2, 'adjust', -1, null, '', '', 'damaged')`, [randomUUID(), glossy])).rejects.toThrow(/not allowed/);
    await expect(as('stella', `select upsert_item($1, null, 'X', '', 'Print Media', 'Rolls', 0, '')`, [randomUUID()])).rejects.toThrow(/not allowed/);
    await expect(as('stella', `select remove_item($1, $2)`, [randomUUID(), mesh])).rejects.toThrow(/not allowed/);
    await expect(as('eric', `select record_move($1, $2, 'out', 1)`, [randomUUID(), glossy])).rejects.toThrow(/not allowed/);
  });

  it('Boss can do what a Manager can', async () => {
    await as('boss', `select record_move($1, $2, 'adjust', 0.5, null, '', '', 'Found half roll')`, [randomUUID(), glossy]);
    expect(await qtyOf(glossy)).toBe(10.5);
  });
});

describe('void', () => {
  it('Managers can reverse with a reason; Staff cannot; stock is reversed and the original kept', async () => {
    const id = randomUUID();
    await as('stella', `select record_move($1, $2, 'out', 2, null, 'Bank', 'Banner')`, [id, glossy]);
    expect(await qtyOf(glossy)).toBe(8.5);
    await expect(as('stella', `select void_move($1, $2, 'typo')`, [randomUUID(), id])).rejects.toThrow(/not allowed/);
    await expect(as('mary', `select void_move($1, $2, '  ')`, [randomUUID(), id])).rejects.toThrow(/reason/);
    const rid = randomUUID();
    await as('mary', `select void_move($1, $2, 'Wrong item chosen')`, [rid, id]);
    expect(await qtyOf(glossy)).toBe(10.5);
    const orig = (await db.query<any>('select voided, voided_by from moves where id = $1', [id])).rows[0];
    expect(orig.voided).toBe(true);
    expect(orig.voided_by).toBe(users.mary);
    const rev = (await db.query<any>('select note, user_name from moves where id = $1', [rid])).rows[0];
    expect(rev.note).toMatch(/Reason: Wrong item chosen$/);
    await expect(as('amin', `select void_move($1, $2, 'again')`, [randomUUID(), id])).rejects.toThrow(/already reversed/);
  });
});

describe('requests', () => {
  it('Staff request, Manager approves, and the stock-out is created', async () => {
    const reqId = randomUUID();
    await as('stella', `select create_request($1, $2, 2, 'MTN', 'Shop front', 'urgent')`, [reqId, glossy]);
    await expect(as('stella', `select decide_request($1, $2, true)`, [randomUUID(), reqId])).rejects.toThrow(/not allowed/);
    const decision = randomUUID();
    const [r] = await as('mary', `select * from decide_request($1, $2, true)`, [decision, reqId]);
    expect(r.status).toBe('approved');
    expect(r.move_id).toBe(decision);
    expect(await qtyOf(glossy)).toBe(8.5);
    // Retried approval does nothing more.
    await as('mary', `select decide_request($1, $2, true)`, [decision, reqId]);
    expect(await qtyOf(glossy)).toBe(8.5);
  });

  it('rejecting leaves stock unchanged', async () => {
    const reqId = randomUUID();
    await as('stella', `select create_request($1, $2, 1)`, [reqId, mesh]);
    const [r] = await as('mary', `select * from decide_request($1, $2, false)`, [randomUUID(), reqId]);
    expect(r.status).toBe('rejected');
    expect(await qtyOf(mesh)).toBe(2);
  });
});

describe('weekly stock take', () => {
  it('records a count for every item and logs a count movement only for changes', async () => {
    const id = randomUUID();
    const counts = [
      { item_id: glossy, qty: 8 },
      { item_id: mesh, qty: 2 },
    ];
    await expect(as('stella', `select save_stock_take($1, '2026-11-02', $2)`, [id, JSON.stringify(counts)])).rejects.toThrow(/not allowed/);

    const [{ save_stock_take: changed }] = await as('mary', `select save_stock_take($1, '2026-11-02', $2)`, [id, JSON.stringify(counts)]);
    expect(changed).toBe(1);
    expect(await qtyOf(glossy)).toBe(8);
    const c = (await db.query<any>(`select item_id, qty from counts where date = '2026-11-02' order by qty`)).rows;
    expect(c.map((x) => Number(x.qty))).toEqual([2, 8]);
    const m = (await db.query<any>(`select * from moves where type = 'count'`)).rows;
    expect(m).toHaveLength(1);
    expect(Number(m[0].delta)).toBe(-0.5);
    expect(m[0].note).toBe('Stock take 2 Nov 2026');

    // Sent again (offline retry): no change.
    await as('stella', `select record_move($1, $2, 'out', 1)`, [randomUUID(), glossy]);
    await as('mary', `select save_stock_take($1, '2026-11-02', $2)`, [id, JSON.stringify(counts)]);
    expect(await qtyOf(glossy)).toBe(7);
  });
});

describe('items', () => {
  it('edits and removals are logged, never deleted', async () => {
    await as('mary', `select upsert_item($1, $2, 'Mesh banner', '3.2X50M', 'Flexi Banner', 'Rolls', 3, 'outdoor')`, [randomUUID(), mesh]);
    await as('mary', `select remove_item($1, $2, 'Not stocked any more')`, [randomUUID(), mesh]);
    const m = (await db.query<any>(`select type, note from moves where item_id = $1 order by at`, [mesh])).rows;
    expect(m.map((x) => x.type)).toEqual(['created', 'edit', 'removed']);
    expect(m[1].note).toContain('minimum 0 → 3');
    expect((await db.query<any>('select active from items where id = $1', [mesh])).rows[0].active).toBe(false);
  });

  it('Admin import adds new items with history and merges existing ones', async () => {
    const payload = [
      { name: 'Foam board', size: '5mm', category: 'Print Media', unit: 'Sheets', qty: 133, min_level: 0, note: '', counts: [{ date: '2026-10-19', qty: 152 }, { date: '2026-10-26', qty: 133 }] },
      { name: 'GLOSSY STICKER', size: '1.27X50M', category: 'Print Media', unit: 'Rolls', qty: 1, counts: [{ date: '2026-10-26', qty: 195 }] },
    ];
    await expect(as('mary', 'select import_items($1)', [JSON.stringify(payload)])).rejects.toThrow(/not allowed/);
    const [{ import_items: res }] = await as('amin', 'select import_items($1)', [JSON.stringify(payload)]);
    expect(res).toEqual({ added: 1, merged: 1 });
    expect(await qtyOf(glossy)).toBe(7); // existing qty untouched
  });
});

describe('job calculator materials', () => {
  it('everyone can read the starting list; only managers can save it', async () => {
    const rows = await as('eric', 'select id, name, widths from sqm_materials order by sort');
    expect(rows.length).toBe(27);
    expect(rows[0]).toMatchObject({ name: 'Glossy Sticker', widths: '152, 127, 107' });
    const list = JSON.stringify([{ id: 'm3', name: 'Glossy Sticker', kind: 'roll', widths: '127', width: 127, length: 0, bleed: 3, overlap: 2, links: { '127': glossy } }]);
    await expect(as('stella', 'select save_sqm_materials($1)', [list])).rejects.toThrow(/not allowed/);
    await expect(as('mary', `select save_sqm_materials('[]')`)).rejects.toThrow(/cannot be empty/);
    await as('mary', 'select save_sqm_materials($1)', [list]);
    const after = await as('eric', 'select id, widths, links from sqm_materials');
    expect(after).toEqual([{ id: 'm3', widths: '127', links: { '127': glossy } }]);
  });
});

describe('Viewer: job calculator only', () => {
  it('a Viewer sees only the calculator materials', async () => {
    await as('amin', `select set_role($1, 'viewer')`, [users.carl]);
    expect((await as('carl', 'select user_id from members')).length).toBe(1); // only their own row, not the team
    for (const t of ['items', 'counts', 'moves', 'requests', 'reports', 'stock_takes'])
      expect(await as('carl', `select * from ${t}`), t).toEqual([]);
    expect((await as('carl', 'select id from sqm_materials')).length).toBeGreaterThan(0);
    // touch_member still returns their own record, so the app knows their role
    const [me] = await as('carl', `select (touch_member('Carl', null)).role`);
    expect(me.role).toBe('viewer');
  });
  it('cannot change stock, ask for material or edit materials', async () => {
    await expect(as('carl', `select record_move($1, $2, 'out', 1, null, '', '', '', now())`, [randomUUID(), glossy])).rejects.toThrow(/not allowed/);
    await expect(as('carl', `select create_request($1, $2, 1, '', '', '')`, [randomUUID(), glossy])).rejects.toThrow(/not allowed/);
    await expect(as('carl', `select save_sqm_materials('[{"id":"x","name":"X","kind":"roll","widths":"100","width":100,"length":0,"bleed":0,"overlap":2}]')`)).rejects.toThrow(/not allowed/);
  });
});

describe('team list: Admin only', () => {
  it('the Admin sees everyone; others see only themselves', async () => {
    expect((await as('amin', 'select user_id from members')).length).toBeGreaterThan(3);
    for (const n of ['mary', 'boss', 'stella']) {
      const rows = await as<{ user_id: string }>(n, 'select user_id from members');
      expect(rows.map((r) => r.user_id), n).toEqual([users[n]]);
    }
  });
});

describe('complimentary / no sales order jobs', () => {
  const LINES = JSON.stringify([{ material: 'Glossy Sticker', width_cm: 90, height_cm: 120, qty: 4 }]);
  const save = (who: string, id: string, client = 'Bralirwa', lines = LINES) =>
    as(who, `select (save_special_job($1, 'complimentary', $2, 'Shop front', '2026-11-20', $3::jsonb, 'Free sample')).*`, [id, client, lines]);
  let job: string;

  it('anyone, a Viewer too, can enter one; SQM is worked out', async () => {
    job = randomUUID();
    const [row] = await save('eric', job);
    expect(row).toMatchObject({ status: 'pending', created_by_name: 'eric', stage: 'not_started' });
    expect(Number(row.sqm)).toBe(4.32);
  });

  it('people see only their own; the Boss and Admin see all', async () => {
    await save('stella', randomUUID(), 'MTN');
    expect((await as('eric', 'select client from special_jobs')).map((r: any) => r.client)).toEqual(['Bralirwa']);
    expect((await as('mary', 'select id from special_jobs')).length).toBe(0); // a Manager sees only their own
    expect((await as('boss', 'select id from special_jobs')).length).toBe(2);
    expect((await as('amin', 'select id from special_jobs')).length).toBe(2);
  });

  it('only the person who made it can change it or its job status', async () => {
    await expect(save('stella', job, 'Changed')).rejects.toThrow(/Only the person who made/);
    await expect(save('boss', job, 'Changed')).rejects.toThrow(/Only the person who made/);
    await expect(as('boss', `select update_special_stage($1, 'printing', '', now())`, [job])).rejects.toThrow(/Only the person who made/);
    const [r] = await as('eric', `select (update_special_stage($1, 'printing', 'On the printer', now())).*`, [job]);
    expect(r.stage).toBe('printing');
    expect(r.updates[0]).toMatchObject({ stage: 'printing', note: 'On the printer', by: 'eric' });
  });

  it('only the Boss or Admin approve; Managers cannot', async () => {
    await expect(as('mary', `select decide_special_job($1, true, '')`, [job])).rejects.toThrow(/not allowed/);
    await expect(as('eric', `select decide_special_job($1, true, '')`, [job])).rejects.toThrow(/not allowed/);
    await expect(as('boss', `select set_special_invoiced($1, true, 'INV-1')`, [job])).rejects.toThrow(/Only approved/);
    const [r] = await as('boss', `select (decide_special_job($1, true, '')).*`, [job]);
    expect(r).toMatchObject({ status: 'approved', decided_by_name: 'boss' });
  });

  it('a job status update keeps the approval', async () => {
    const [r] = await as('eric', `select (update_special_stage($1, 'delivered', '', now())).*`, [job]);
    expect(r).toMatchObject({ stage: 'delivered', status: 'approved' });
  });

  it('the Boss ticks invoiced; editing the details sends it back for approval', async () => {
    const [inv] = await as('amin', `select (set_special_invoiced($1, true, 'INV-77')).*`, [job]);
    expect(inv).toMatchObject({ invoiced: true, invoice_no: 'INV-77', invoiced_by_name: 'amin' });
    const [same] = await save('eric', job); // sent twice: nothing changes
    expect(same.status).toBe('approved');
    const [edited] = await save('eric', job, 'Bralirwa Ltd');
    expect(edited).toMatchObject({ status: 'pending', client: 'Bralirwa Ltd', decided_by_name: '' });
  });

  it('rejecting needs a reason; approved jobs cannot be deleted', async () => {
    await expect(as('boss', `select decide_special_job($1, false, '')`, [job])).rejects.toThrow(/why it is rejected/);
    await as('boss', `select decide_special_job($1, true, '')`, [job]);
    await expect(as('eric', `select delete_special_job($1, 'No longer needed')`, [job])).rejects.toThrow(/cannot be deleted/);
    const other = randomUUID();
    await save('eric', other, 'Temp');
    await expect(as('stella', `select delete_special_job($1, 'Mistake')`, [other])).rejects.toThrow(/Only the person/);
    await expect(as('eric', `select delete_special_job($1, '')`, [other])).rejects.toThrow(/why the job is deleted/);
    const [d] = await as('eric', `select (delete_special_job($1, 'Entered twice')).*`, [other]);
    expect(d).toMatchObject({ deleted: true, deleted_by_name: 'eric', delete_reason: 'Entered twice', client: 'Temp' });
    // kept, with its details, for the person and the Boss
    expect((await as('eric', 'select client from special_jobs where id = $1', [other]))[0].client).toBe('Temp');
    expect((await as('boss', 'select delete_reason from special_jobs where id = $1', [other]))[0].delete_reason).toBe('Entered twice');
    // a deleted job cannot be changed, approved or removed for real
    await expect(save('eric', other, 'Back again')).rejects.toThrow(/deleted/);
    await expect(as('boss', `select decide_special_job($1, true, '')`, [other])).rejects.toThrow(/deleted/);
    await expect(as('eric', `select update_special_stage($1, 'printing', '', now())`, [other])).rejects.toThrow(/deleted/);
    await expect(db.query('delete from special_jobs where id = $1', [other])).rejects.toThrow(/deleted/);
  });

  it('keeps up to 6 screenshots; changing them needs a new approval', async () => {
    const id = randomUUID();
    const sql = `select (save_special_job($1, 'no_sales_order', 'Inyange', '', '2026-11-21', $2::jsonb, 'SO next week', $3::jsonb)).*`;
    const [r] = await as('stella', sql, [id, LINES, JSON.stringify(['u/a.jpg', 'u/b.jpg'])]);
    expect(r.photos).toEqual(['u/a.jpg', 'u/b.jpg']);
    await as('boss', `select decide_special_job($1, true, '')`, [id]);
    const [r2] = await as('stella', sql, [id, LINES, JSON.stringify(['u/a.jpg'])]);
    expect(r2.status).toBe('pending');
    await expect(as('stella', sql, [id, LINES, JSON.stringify(['1', '2', '3', '4', '5', '6', '7'])])).rejects.toThrow(/At most 6/);
  });

  it('nobody can write the table directly', async () => {
    await expect(as('amin', `update special_jobs set invoiced = false`)).rejects.toThrow(/permission denied/);
  });
});

describe('sales order jobs', () => {
  const save = (who: string, id: string, sample = true, tasks = '["printing","cutting"]', client = 'Bralirwa') =>
    as(who, `select * from save_so_job($1, 'SO-1042', $2, 'Shop front', '2026-12-01', $3, $4::jsonb, '[]', '')`, [id, client, sample, tasks]);
  const step = (who: string, id: string, s: string, dn = '') =>
    as(who, `select * from so_job_step($1, $2, '', $3, clock_timestamp())`, [id, s, dn]);
  let job: string;

  it('anyone, a Viewer too, adds a job; it starts at Artwork shared; everyone sees it', async () => {
    job = randomUUID();
    const [row] = await save('eric', job);
    expect(row).toMatchObject({ step: 'artwork', so_number: 'SO-1042', created_by_name: 'eric' });
    expect(row.tasks.map((t: any) => t.task)).toEqual(['printing', 'cutting']);
    expect((await as('stella', 'select id from so_jobs')).length).toBe(1);
    await expect(as('eric', `select save_so_job($1, '', 'X', '', null, true, '[]', '[]', '')`, [randomUUID()])).rejects.toThrow(/sales order number/);
  });

  it('anyone moves it on and ticks production tasks; history keeps who', async () => {
    await step('stella', job, 'sample');
    await step('mary', job, 'sample_ok');
    await step('stella', job, 'production');
    const [t] = await as('stella', `select * from so_job_task($1, 'printing', true)`, [job]);
    expect(t.tasks[0]).toMatchObject({ task: 'printing', done: true, by: 'stella' });
    await expect(as('stella', `select so_job_task($1, 'plotting', true)`, [job])).rejects.toThrow(/no such task/);
    const [r] = await step('stella', job, 'delivery');
    expect(r.updates.map((u: any) => u.step)).toEqual(['artwork', 'sample', 'sample_ok', 'production', 'delivery']);
    expect(r.updates[2].by).toBe('mary');
  });

  it('finishing needs the delivery note number', async () => {
    await expect(step('stella', job, 'done')).rejects.toThrow(/delivery note/);
    const [r] = await step('stella', job, 'done', 'DN-889');
    expect(r).toMatchObject({ step: 'done', delivery_note: 'DN-889' });
  });

  it('straight-to-printing jobs skip the sample steps', async () => {
    const id = randomUUID();
    await save('stella', id, false);
    await expect(step('stella', id, 'sample')).rejects.toThrow(/straight to printing/);
    expect((await step('stella', id, 'production'))[0].step).toBe('production');
  });

  it('only the maker or a Manager edits details or cancels; editing keeps ticked tasks', async () => {
    await expect(save('stella', job, true, '["printing","cutting"]', 'Changed')).rejects.toThrow(/Only the person who made/);
    const [r] = await save('mary', job, true, '["printing","lamination"]', 'Bralirwa Ltd');
    expect(r.client).toBe('Bralirwa Ltd');
    expect(r.tasks).toEqual([expect.objectContaining({ task: 'printing', done: true }), expect.objectContaining({ task: 'lamination', done: false })]);
    await expect(as('stella', `select cancel_so_job($1, 'wrong')`, [job])).rejects.toThrow(/Only the person who made/);
    await expect(as('eric', `select cancel_so_job($1, '')`, [job])).rejects.toThrow(/why/);
    const [c] = await as('eric', `select * from cancel_so_job($1, 'Client cancelled')`, [job]);
    expect(c).toMatchObject({ cancelled: true, cancel_reason: 'Client cancelled', cancelled_by_name: 'eric' });
    await expect(step('eric', job, 'production')).rejects.toThrow(/cancelled/);
  });

  it('new accounts waiting for approval see nothing; nobody writes the table directly', async () => {
    await signUp('so_stranger');
    expect((await as('so_stranger', 'select count(*)::int n from so_jobs'))[0].n).toBe(0);
    await expect(as('amin', `update so_jobs set step = 'done'`)).rejects.toThrow(/permission denied/);
  });
});

describe('field jobs', () => {
  const lines = (price = 18000) => [
    { id: 'a', group: 'item', what: 'Aluminium profile', qty: 4, unit_price: price, ebm: 'needed' },
    { id: 'b', group: 'pasting', what: 'Backlit film', qty: 4, unit_price: 3000, ebm: 'not_needed' },
    { id: 'c', group: 'labour', what: '2 fitters', qty: 2, unit_price: 20000, ebm: 'not_needed' },
  ];
  const body = (l: object[] = lines()) => ({ kind: 'lightbox', client: 'MTN', details: 'Lightbox 2x1', site: 'Kigali', so_number: '', in_charge: 'Jean Claude', in_charge_phone: '078', start_date: '2026-12-22', days: 3, lines: l, files: [] });
  const save = (who: string, id: string, b: object = body(), reason = '') => as(who, 'select * from save_field_job($1, $2::jsonb, $3)', [id, JSON.stringify(b), reason]);
  const pay = (who: string, id: string, pid: string, amount: number, req: string | null = null, proof = '["p/1.jpg"]') =>
    as(who, `select * from field_job_pay($1, $2, $3, $4, 'momo', 'ref 1', current_date, $5::jsonb)`, [id, pid, req, amount, proof]);
  let job: string;

  it('staff make a job with a number; totals are worked out; only the maker and managers / finance see it', async () => {
    job = randomUUID();
    const [r] = await save('stella', job);
    expect(r.job_no).toMatch(/^FJ-\d{4}-0001$/);
    expect(r).toMatchObject({ status: 'pending', created_by_name: 'stella' });
    expect(Number(r.cost_total)).toBe(72000 + 12000 + 40000);
    expect(Number(r.ebm_needed)).toBe(72000);
    expect((await as('eric', 'select id from field_jobs')).length).toBe(0);
    for (const n of ['mary', 'fina', 'boss']) expect((await as(n, 'select id from field_jobs')).length).toBe(1);
    await expect(save('stella', randomUUID(), { ...body(), in_charge: '' })).rejects.toThrow(/person in charge/);
  });

  it('a job is made of pieces; each line points to its piece or to the whole job', async () => {
    const pieces = [
      { id: 'p1', kind: 'lightbox', size: '2 m x 1 m', qty: 1 },
      { id: 'p2', kind: 'banner_frame', size: '3 m x 2 m', qty: 1 },
      { id: 'p3', kind: 'banner_frame', size: '5 m x 1 m', qty: 2 },
    ];
    const l = [
      { id: 'a', group: 'item', what: 'Aluminium profile', qty: 4, unit_price: 18000, ebm: 'needed', piece: 'p1' },
      { id: 'b', group: 'item', what: 'Square tube', qty: 6, unit_price: 12000, ebm: 'needed', piece: 'p2' },
      { id: 'c', group: 'item', what: 'Square tube', qty: 8, unit_price: 12000, ebm: 'needed', piece: 'p3' },
      { id: 'd', group: 'transport', what: 'Truck', qty: 1, unit_price: 30000, ebm: 'not_needed' },
    ];
    const id = randomUUID();
    const [r] = await save('stella', id, { ...body(l), kind: 'other', pieces });
    expect(r.kind).toBe('lightbox,banner_frame');
    expect(r.pieces).toHaveLength(3);
    expect(r.lines.find((x: { id: string }) => x.id === 'c').piece).toBe('p3');
    expect(r.lines.find((x: { id: string }) => x.id === 'd').piece).toBeUndefined();
    expect(Number(r.cost_total)).toBe(72000 + 72000 + 96000 + 30000);
    await expect(save('stella', randomUUID(), { ...body([{ ...l[0], piece: 'nope' }]), pieces })).rejects.toThrow(/Lines are not valid/);
    await expect(save('stella', randomUUID(), { ...body(l), pieces: [...pieces, { id: 'p4', kind: 'rocket', size: '', qty: 1 }] })).rejects.toThrow(/type of every piece/);
    const [e] = await save('boss', id, { ...body(l.slice(0, 2)), pieces: pieces.slice(0, 2) }, 'one frame less');
    expect(e.updates.at(-1).note).toMatch(/removed piece Banner frame 5 m x 1 m x 2/);
    await db.exec(`delete from field_jobs where id <> '${job}'`);
  });

  it('a job can be several types at once; repeats are dropped and the order is fixed', async () => {
    const [r] = await save('stella', randomUUID(), { ...body(), kind: 'pasting, lightbox,banner_frame,pasting' });
    expect(r.kind).toBe('lightbox,banner_frame,pasting');
    await expect(save('stella', randomUUID(), { ...body(), kind: 'lightbox,rocket' })).rejects.toThrow(/type of job/);
    await expect(save('stella', randomUUID(), { ...body(), kind: '' })).rejects.toThrow(/type of job/);
    await db.exec(`delete from field_jobs where id <> '${job}'`);
  });

  it('only Admin and Boss change a sent job; the change is kept in the history', async () => {
    await expect(save('stella', job, body(lines(15000)))).rejects.toThrow(/Only Admin and Boss/);
    await expect(save('mary', job, body(lines(15000)))).rejects.toThrow(/Only Admin and Boss/);
    const [r] = await save('boss', job, body(lines(15000)), 'market price is lower');
    expect(Number(r.cost_total)).toBe(60000 + 12000 + 40000);
    expect(r.updates.at(-1).note).toMatch(/Aluminium profile 72,000 → 60,000 · market price is lower/);
  });

  it('a job sent back is fixed by its maker and waits again; Finance cannot approve', async () => {
    await expect(as('fina', `select field_job_decide($1, true, '')`, [job])).rejects.toThrow(/not allowed/);
    await expect(as('mary', `select field_job_decide($1, false, '')`, [job])).rejects.toThrow(/why/);
    await as('mary', `select field_job_decide($1, false, 'too expensive')`, [job]);
    const [r] = await save('stella', job, body(lines(14000)));
    expect(r.status).toBe('pending');
    const [a] = await as('mary', `select * from field_job_decide($1, true, '')`, [job]);
    expect(a).toMatchObject({ status: 'approved', decided_by_name: 'mary' });
  });

  it('money is asked from the job; Finance pays with proof; Admin / Boss change amounts', async () => {
    await expect(as('fina', `select field_job_ask($1, 'r1', 50000, 'Advance')`, [job])).rejects.toThrow(/Only the person who made/);
    await as('stella', `select field_job_ask($1, 'r1', 50000, 'Advance')`, [job]);
    await expect(as('stella', `select field_job_ask($1, 'r2', 90000, 'Rest')`, [job])).rejects.toThrow(/more than what is left/);
    await expect(as('mary', `select field_job_ask_set($1, 'r1', 40000, false, 'less')`, [job])).rejects.toThrow(/not allowed/);
    await as('boss', `select field_job_ask_set($1, 'r1', 40000, false, 'advance is 40k')`, [job]);
    await expect(pay('stella', job, 'p1', 40000, 'r1')).rejects.toThrow(/not allowed/);
    await expect(pay('fina', job, 'p1', 40000, 'r1', '[]')).rejects.toThrow(/proof/);
    const [r] = await pay('fina', job, 'p1', 40000, 'r1');
    expect(Number(r.paid_total)).toBe(40000);
    expect(r.requests[0]).toMatchObject({ status: 'paid', payment: 'p1', amount: 40000 });
    await expect(pay('fina', job, 'p2', 99999)).rejects.toThrow(/more than what is left/);
    const [c] = await as('boss', `select * from field_job_pay_set($1, 'p1', 45000, 'MoMo fee added')`, [job]);
    expect(Number(c.paid_total)).toBe(45000);
  });

  it('finishing needs everything paid and the EBM; EBM is uploaded with number and amount', async () => {
    await expect(as('stella', 'select field_job_done($1)', [job])).rejects.toThrow(/still to pay/);
    await pay('fina', job, 'p2', 108000 - 45000);
    await expect(as('stella', 'select field_job_done($1)', [job])).rejects.toThrow(/EBM still missing: 56,000/);
    await expect(as('stella', `select field_job_ebm($1, 'e1', '', current_date, 'Profiles', 56000, 'x/e.jpg')`, [job])).rejects.toThrow(/EBM number/);
    const [e] = await as('stella', `select * from field_job_ebm($1, 'e1', 'EBM 0041', current_date, 'Profiles', 56000, 'x/e.jpg')`, [job]);
    expect(Number(e.ebm_total)).toBe(56000);
    const [d] = await as('stella', 'select * from field_job_done($1)', [job]);
    expect(d.status).toBe('done');
    await expect(save('boss', job)).rejects.toThrow(/finished/);
  });

  it('cancelling: the maker before approval, Admin / Boss any time; nobody writes the table directly', async () => {
    const id = randomUUID();
    await save('stella', id);
    await expect(as('stella', `select cancel_field_job($1, '')`, [id])).rejects.toThrow(/why/);
    const [c] = await as('stella', `select * from cancel_field_job($1, 'client said no')`, [id]);
    expect(c.cancelled).toBe(true);
    await expect(as('amin', `update field_jobs set status = 'done'`)).rejects.toThrow(/permission denied/);
  });
});

describe('stock purchases', () => {
  const body = (qty = 5, price = 95000) => ({
    supplier: 'Kigali Paper', supplier_phone: '', notes: '', files: [],
    lines: [
      { id: 'g', item_id: glossy, qty, unit_price: price },
      { id: 'n', item_id: null, name: 'Art paper', gsm: '170', size: 'A3', category: 'Print Media', unit: 'Boxes', qty: 10, unit_price: 28000 },
    ],
  });
  const save = (who: string, id: string, b: object = body(), reason = '') => as(who, 'select * from save_purchase($1, $2::jsonb, $3)', [id, JSON.stringify(b), reason]);
  let pr: string;

  it('stock staff ask to buy; Viewers cannot; Finance sees it', async () => {
    pr = randomUUID();
    const [r] = await save('stella', pr);
    expect(r.pr_no).toMatch(/^PR-\d{4}-0001$/);
    expect(Number(r.cost_total)).toBe(5 * 95000 + 280000);
    expect(r.lines[0].name).toBe('GLOSSY STICKER');
    await expect(save('eric', randomUUID())).rejects.toThrow(/not allowed/);
    expect((await as('fina', 'select id from purchases')).length).toBe(1);
    expect((await as('eric', 'select id from purchases')).length).toBe(0);
  });

  it('only Admin and Boss approve and change it; changes are kept', async () => {
    await expect(as('mary', `select purchase_decide($1, true, '')`, [pr])).rejects.toThrow(/not allowed/);
    await expect(save('mary', pr, body(4))).rejects.toThrow(/Only Admin and Boss/);
    const [c] = await save('boss', pr, body(4, 90000), 'supplier gave a discount');
    expect(c.updates.at(-1).note).toMatch(/GLOSSY STICKER 5 x 95,000 → 4 x 90,000 · supplier gave a discount/);
    await expect(as('stella', `select purchase_receive($1, '{"g": 4}', '')`, [pr])).rejects.toThrow(/Only approved/);
    await as('boss', `select purchase_decide($1, true, '')`, [pr]);
  });

  it('Finance pays with proof; receiving puts it into stock and adds new items', async () => {
    await expect(as('stella', `select purchase_pay($1, 'p1', 100, 'momo', '', current_date, '["x"]')`, [pr])).rejects.toThrow(/not allowed/);
    await expect(as('fina', `select purchase_pay($1, 'p1', 100, 'momo', '', current_date, '[]')`, [pr])).rejects.toThrow(/proof/);
    await as('fina', `select purchase_pay($1, 'p1', 300000, 'bank', 'TT 55', current_date, '["f/p.jpg"]')`, [pr]);
    const before = await qtyOf(glossy);
    const [r] = await as('stella', `select * from purchase_receive($1, '{"g": 3, "n": 10}', 'one roll short')`, [pr]);
    expect(r.status).toBe('received');
    expect(await qtyOf(glossy)).toBe(before + 3);
    expect(Number(r.cost_total)).toBe(3 * 90000 + 280000);
    const art = (await db.query<{ name: string; qty: string; unit: string }>(`select name, qty, unit from items where note like 'Added from PR-%'`)).rows;
    expect(art).toEqual([{ name: 'ART PAPER 170GSM', qty: '10.000', unit: 'Boxes' }]);
    const moves = (await db.query<{ type: string; job: string }>(`select type, job from moves where job = $1 order by type`, [r.pr_no])).rows;
    expect(moves.map((m) => m.type)).toEqual(['in', 'in']);
    const [again] = await as('stella', `select * from purchase_receive($1, '{"g": 3}', '')`, [pr]);
    expect(again.status).toBe('received');
    expect(await qtyOf(glossy)).toBe(before + 3);
    await expect(save('boss', pr)).rejects.toThrow(/already received/);
  });

  it('EBM is uploaded with its amount; cancelled purchases are kept', async () => {
    const [e] = await as('stella', `select * from purchase_ebm($1, 'e1', 'EBM 77', current_date, 550000, 'x/e.jpg')`, [pr]);
    expect(Number(e.ebm_total)).toBe(550000);
    const id = randomUUID();
    await save('stella', id);
    const [c] = await as('stella', `select * from cancel_purchase($1, 'not needed now')`, [id]);
    expect(c.cancelled).toBe(true);
    await expect(as('amin', `update purchases set status = 'received'`)).rejects.toThrow(/permission denied/);
  });
});

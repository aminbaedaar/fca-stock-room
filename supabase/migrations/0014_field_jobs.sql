-- Field jobs: the cost breakdown for work we give to an outside person (lightbox, banner frame, 3D, pasting …).
--   1. Staff make the job: client, person in charge (the outside person), days of the job, the lines
--      (items, pasting by sqm, labour, transport, each with "EBM needed" or not), pictures and screenshots.
--   2. Admin, Boss or Manager approve it, or send it back with a reason (the maker fixes it and sends it again).
--   3. Money is asked for from the job; Finance pays and adds the proof of payment (screenshot).
--   4. EBM receipts are uploaded to the job with their number and amount.
--   5. The job is finished when everything is paid and the EBM received covers the lines that need EBM.
-- Only Admin and Boss change a job after it is sent (prices, payments, money asked); every change is kept
-- in the job's history. A job is seen by the person who made it and by Admin, Boss, Manager and Finance.
-- Also adds the Finance role. Run with: supabase db query -f (after 0013).

alter type public.fca_role add value if not exists 'finance';

-- Must match packages/core/src/roles.ts (a test checks this).
create or replace function public.fca_can(perm text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.fca_my_role()::text = any (
    case perm
      -- PERMISSIONS START
      when 'view' then array['admin', 'boss', 'manager', 'staff']
      when 'calculator' then array['admin', 'boss', 'manager', 'staff', 'viewer', 'finance']
      when 'special' then array['admin', 'boss', 'manager', 'staff', 'viewer', 'finance']
      when 'approve_special' then array['admin', 'boss']
      when 'field' then array['admin', 'boss', 'manager', 'staff', 'viewer', 'finance']
      when 'field_all' then array['admin', 'boss', 'manager', 'finance']
      when 'field_edit' then array['admin', 'boss']
      when 'field_pay' then array['admin', 'boss', 'finance']
      when 'request' then array['admin', 'boss', 'manager', 'staff']
      when 'stock' then array['admin', 'boss', 'manager', 'staff']
      when 'adjust' then array['admin', 'boss', 'manager']
      when 'items' then array['admin', 'boss', 'manager']
      when 'approve' then array['admin', 'boss', 'manager']
      when 'stocktake' then array['admin', 'boss', 'manager']
      when 'summary' then array['admin', 'boss', 'manager']
      when 'void' then array['admin', 'boss', 'manager']
      when 'import' then array['admin']
      when 'roles' then array['admin']
      when 'backup' then array['admin']
      -- PERMISSIONS END
      else array[]::text[]
    end
  ), false)
$$;

create sequence if not exists public.field_job_seq;

create table if not exists public.field_jobs (
  id              uuid primary key,
  job_no          text not null unique,
  kind            text not null check (kind in ('lightbox', 'banner_frame', '3d', 'pasting', 'other')),
  client          text not null check (length(client) between 1 and 120),
  details         text not null default '' check (length(details) <= 1000),
  site            text not null default '' check (length(site) <= 200),
  so_number       text not null default '' check (length(so_number) <= 60),
  in_charge       text not null check (length(in_charge) between 1 and 120),
  in_charge_phone text not null default '' check (length(in_charge_phone) <= 40),
  start_date      date not null,
  days            integer not null check (days between 1 and 365),
  lines           jsonb not null default '[]'::jsonb,  -- [{"id","group","what","qty","unit_price","ebm"}]
  files           jsonb not null default '[]'::jsonb,  -- pictures and screenshots of the job
  requests        jsonb not null default '[]'::jsonb,  -- money asked: [{"id","amount","reason","status","by","at","payment"}]
  payments        jsonb not null default '[]'::jsonb,  -- [{"id","amount","method","ref","date","proof":[…],"request","by","at"}]
  ebms            jsonb not null default '[]'::jsonb,  -- [{"id","number","date","what","amount","file","by","by_id","at"}]
  cost_total      numeric(16, 2) not null default 0,   -- the four totals are worked out by a trigger
  ebm_needed      numeric(16, 2) not null default 0,
  paid_total      numeric(16, 2) not null default 0,
  ebm_total       numeric(16, 2) not null default 0,
  status          text not null default 'pending' check (status in ('pending', 'rejected', 'approved', 'done')),
  decided_by_name text not null default '',
  decided_at      timestamptz,
  decide_note     text not null default '' check (length(decide_note) <= 300),
  done_at         timestamptz,
  updates         jsonb not null default '[]'::jsonb,  -- history: [{"at","note","by"}], newest last
  cancelled       boolean not null default false,
  cancelled_at    timestamptz,
  cancelled_by_name text not null default '',
  cancel_reason   text not null default '' check (length(cancel_reason) <= 300),
  created_by      uuid references auth.users (id) on delete set null,
  created_by_name text not null default '',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists field_jobs_created_idx on public.field_jobs (created_at desc);

alter table public.field_jobs enable row level security;
drop policy if exists "maker, managers and finance see field jobs" on public.field_jobs;
create policy "maker, managers and finance see field jobs" on public.field_jobs
  for select to authenticated
  using (public.fca_can('field_all') or (created_by = auth.uid() and public.fca_can('field')));
revoke insert, update, delete on public.field_jobs from anon, authenticated;
do $$ begin
  alter publication supabase_realtime add table public.field_jobs;
exception when duplicate_object then null; end $$;

create or replace function public.field_jobs_keep_cancelled() returns trigger
language plpgsql as $$
begin
  if old.cancelled then raise exception 'This job was cancelled and cannot be changed.'; end if;
  return new;
end $$;
drop trigger if exists field_jobs_keep_cancelled on public.field_jobs;
create trigger field_jobs_keep_cancelled before update or delete on public.field_jobs
  for each row execute function public.field_jobs_keep_cancelled();

create or replace function public.field_jobs_totals() returns trigger
language plpgsql as $$
begin
  new.cost_total := coalesce((select round(sum((e ->> 'qty')::numeric * (e ->> 'unit_price')::numeric), 2) from jsonb_array_elements(new.lines) e), 0);
  new.ebm_needed := coalesce((select round(sum((e ->> 'qty')::numeric * (e ->> 'unit_price')::numeric), 2) from jsonb_array_elements(new.lines) e where e ->> 'ebm' = 'needed'), 0);
  new.paid_total := coalesce((select round(sum((e ->> 'amount')::numeric), 2) from jsonb_array_elements(new.payments) e), 0);
  new.ebm_total := coalesce((select round(sum((e ->> 'amount')::numeric), 2) from jsonb_array_elements(new.ebms) e), 0);
  return new;
end $$;
drop trigger if exists field_jobs_totals on public.field_jobs;
create trigger field_jobs_totals before insert or update on public.field_jobs
  for each row execute function public.field_jobs_totals();

create or replace function public.fca_money(n numeric) returns text
language sql immutable as $$ select trim(to_char(round(n), 'FM999,999,999,999,990')) $$;

-- History line: who did what and when.
create or replace function public.fca_field_note(p_updates jsonb, p_note text) returns jsonb
language sql stable security definer set search_path = public as $$
  select p_updates || jsonb_build_array(jsonb_build_object(
    'at', public.fca_iso(clock_timestamp()), 'note', left(p_note, 600), 'by', coalesce(public.fca_my_name(), '')))
$$;

-- Load a job to change it (locks the row).
create or replace function public.fca_field_get(p_job uuid) returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare v public.field_jobs;
begin
  perform public.fca_require('field');
  select * into v from public.field_jobs where id = p_job for update;
  if not found or not (public.fca_can('field_all') or v.created_by = auth.uid()) then raise exception 'Job not found.'; end if;
  if v.cancelled then raise exception 'This job was cancelled and cannot be changed.'; end if;
  return v;
end $$;

create or replace function public.fca_num(p jsonb, p_key text, p_label text) returns numeric
language plpgsql immutable as $$
declare n numeric;
begin
  begin
    n := (p ->> p_key)::numeric;
  exception when others then
    raise exception '% must be a number.', p_label;
  end;
  if n is null then raise exception '% must be a number.', p_label; end if;
  return n;
end $$;

-- Add a job, or change it. New jobs wait for approval. A job sent back can be fixed by its maker
-- (it then waits again); otherwise only Admin and Boss change a job, and the changes go into its history.
create or replace function public.save_field_job(p_id uuid, p_job jsonb, p_reason text)
returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare
  v_old public.field_jobs;
  v public.field_jobs;
  v_kind text := coalesce(p_job ->> 'kind', '');
  v_client text := public.fca_clean(p_job ->> 'client', 120);
  v_in text := public.fca_clean(p_job ->> 'in_charge', 120);
  v_start date;
  v_days integer;
  v_files jsonb := coalesce(p_job -> 'files', '[]'::jsonb);
  v_lines jsonb := '[]'::jsonb;
  v_l jsonb;
  v_p jsonb;
  v_id text;
  v_what text;
  v_qty numeric;
  v_price numeric;
  v_ids text[] := '{}';
  v_diff text[] := '{}';
  v_reason text := public.fca_clean(p_reason, 300);
  v_fixer boolean;
begin
  perform public.fca_require('field');
  if v_kind not in ('lightbox', 'banner_frame', '3d', 'pasting', 'other') then raise exception 'Choose the type of job.'; end if;
  if v_client = '' then raise exception 'Enter the client of the job.'; end if;
  if v_in = '' then raise exception 'Enter the person in charge (who does the job).'; end if;
  begin
    v_start := (p_job ->> 'start_date')::date;
    v_days := (p_job ->> 'days')::integer;
  exception when others then
    raise exception 'Enter the start date and the days of the job.';
  end;
  if v_start is null then raise exception 'Enter the start date of the job.'; end if;
  if v_days is null or v_days < 1 or v_days > 365 then raise exception 'Days of the job must be 1 to 365.'; end if;
  if jsonb_typeof(v_files) <> 'array' or jsonb_array_length(v_files) > 20 then raise exception 'At most 20 pictures per job.'; end if;
  if exists (select 1 from jsonb_array_elements(v_files) x where jsonb_typeof(x) <> 'string' or length(x #>> '{}') > 300) then
    raise exception 'Picture list is not valid.';
  end if;
  if jsonb_typeof(coalesce(p_job -> 'lines', 'null'::jsonb)) <> 'array' or jsonb_array_length(p_job -> 'lines') = 0 then
    raise exception 'Add at least one line (item, pasting, labour or transport).';
  end if;
  if jsonb_array_length(p_job -> 'lines') > 60 then raise exception 'At most 60 lines per job.'; end if;

  select * into v_old from public.field_jobs where id = p_id for update;
  if found then
    if v_old.cancelled then raise exception 'This job was cancelled and cannot be changed.'; end if;
    if v_old.status = 'done' then raise exception 'This job is finished and cannot be changed.'; end if;
    v_fixer := v_old.status = 'rejected' and v_old.created_by = auth.uid();
    if not v_fixer and not public.fca_can('field_edit') then
      raise exception 'Only Admin and Boss can change a job after it is sent.';
    end if;
  end if;

  for v_l in select x from jsonb_array_elements(p_job -> 'lines') x loop
    v_id := left(coalesce(v_l ->> 'id', ''), 40);
    if v_id = '' or v_id = any(v_ids) then raise exception 'Lines are not valid.'; end if;
    v_ids := v_ids || v_id;
    if coalesce(v_l ->> 'group', '') not in ('item', 'pasting', 'labour', 'transport') then raise exception 'Lines are not valid.'; end if;
    if coalesce(v_l ->> 'ebm', '') not in ('needed', 'not_needed') then raise exception 'Lines are not valid.'; end if;
    v_what := public.fca_clean(v_l ->> 'what', 160);
    if v_what = '' then raise exception 'Every line needs a name (what it is for).'; end if;
    v_qty := public.fca_num(v_l, 'qty', 'Quantity of ' || v_what);
    v_price := public.fca_num(v_l, 'unit_price', 'Price of ' || v_what);
    if v_qty <= 0 or v_qty > 1000000 then raise exception 'Quantity of % must be more than 0.', v_what; end if;
    if v_price < 0 or v_price > 10000000000 then raise exception 'Price of % is not valid.', v_what; end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'id', v_id, 'group', v_l ->> 'group', 'what', v_what, 'qty', round(v_qty, 2), 'unit_price', round(v_price, 2), 'ebm', v_l ->> 'ebm'));
    if v_old.id is not null then
      v_p := (select e from jsonb_array_elements(v_old.lines) e where e ->> 'id' = v_id limit 1);
      if v_p is null then
        v_diff := v_diff || ('added ' || v_what || ' ' || public.fca_money(v_qty * v_price));
      elsif (v_p ->> 'qty')::numeric <> round(v_qty, 2) or (v_p ->> 'unit_price')::numeric <> round(v_price, 2) then
        v_diff := v_diff || (v_what || ' ' || public.fca_money((v_p ->> 'qty')::numeric * (v_p ->> 'unit_price')::numeric)
                             || ' → ' || public.fca_money(v_qty * v_price));
      end if;
    end if;
  end loop;
  if v_old.id is not null then
    select v_diff || coalesce(array_agg('removed ' || (e ->> 'what')), '{}') into v_diff
    from jsonb_array_elements(v_old.lines) e where not (e ->> 'id' = any(v_ids));
  end if;

  if v_old.id is null then
    insert into public.field_jobs (id, job_no, kind, client, details, site, so_number, in_charge, in_charge_phone, start_date, days,
                                   lines, files, status, updates, created_by, created_by_name)
    values (p_id, 'FJ-' || to_char(now() at time zone 'Africa/Kigali', 'YYYY') || '-' || lpad(nextval('public.field_job_seq')::text, 4, '0'),
            v_kind, v_client, public.fca_clean(p_job ->> 'details', 1000), public.fca_clean(p_job ->> 'site', 200),
            public.fca_clean(p_job ->> 'so_number', 60), v_in, public.fca_clean(p_job ->> 'in_charge_phone', 40), v_start, v_days,
            v_lines, v_files, 'pending', public.fca_field_note('[]'::jsonb, 'Job sent for approval'),
            auth.uid(), coalesce(public.fca_my_name(), ''))
    returning * into v;
    return v;
  end if;

  update public.field_jobs set
    kind = v_kind, client = v_client, details = public.fca_clean(p_job ->> 'details', 1000), site = public.fca_clean(p_job ->> 'site', 200),
    so_number = public.fca_clean(p_job ->> 'so_number', 60), in_charge = v_in, in_charge_phone = public.fca_clean(p_job ->> 'in_charge_phone', 40),
    start_date = v_start, days = v_days, lines = v_lines, files = v_files,
    status = case when v_fixer then 'pending' else v_old.status end,
    updates = case
      when v_fixer then public.fca_field_note(v_old.updates, 'Fixed and sent again' || case when cardinality(v_diff) > 0 then ': ' || array_to_string(v_diff, '; ') else '' end)
      when cardinality(v_diff) > 0 or v_reason <> '' then
        public.fca_field_note(v_old.updates, 'Changed' || case when cardinality(v_diff) > 0 then ': ' || array_to_string(v_diff, '; ') else '' end
                                             || case when v_reason <> '' then ' · ' || v_reason else '' end)
      else v_old.updates end,
    updated_at = now()
  where id = p_id
  returning * into v;
  return v;
end $$;

-- Admin, Boss or Manager approve the job, or send it back with a reason.
create or replace function public.field_job_decide(p_job uuid, p_approve boolean, p_note text)
returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare
  v public.field_jobs;
  v_note text := public.fca_clean(p_note, 300);
begin
  perform public.fca_require('approve');
  v := public.fca_field_get(p_job);
  if (p_approve and v.status = 'approved') or (not p_approve and v.status = 'rejected') then return v; end if; -- sent twice
  if v.status <> 'pending' then raise exception 'This job is not waiting for approval.'; end if;
  if not p_approve and length(v_note) < 3 then raise exception 'Write why the job is sent back.'; end if;
  update public.field_jobs set
    status = case when p_approve then 'approved' else 'rejected' end,
    decided_by_name = coalesce(public.fca_my_name(), ''), decided_at = now(), decide_note = v_note,
    updates = public.fca_field_note(v.updates, case when p_approve then 'Approved' else 'Sent back' end || case when v_note <> '' then ': ' || v_note else '' end),
    updated_at = now()
  where id = p_job
  returning * into v;
  return v;
end $$;

-- Ask Finance for money for an approved job (the maker of the job, Admin or Boss).
create or replace function public.field_job_ask(p_job uuid, p_req text, p_amount numeric, p_reason text)
returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare
  v public.field_jobs;
  v_reason text := public.fca_clean(p_reason, 200);
  v_open numeric;
begin
  v := public.fca_field_get(p_job);
  if exists (select 1 from jsonb_array_elements(v.requests) e where e ->> 'id' = p_req) then return v; end if; -- sent twice
  if v.created_by is distinct from auth.uid() and not public.fca_can('field_edit') then
    raise exception 'Only the person who made this job, Admin or Boss can ask for money.';
  end if;
  if v.status <> 'approved' then raise exception 'Money can be asked for once the job is approved.'; end if;
  if coalesce(p_req, '') = '' or length(p_req) > 40 then raise exception 'Request is not valid.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount.'; end if;
  if v_reason = '' then raise exception 'Write what the money is for.'; end if;
  v_open := v.cost_total - v.paid_total - coalesce((select sum((e ->> 'amount')::numeric) from jsonb_array_elements(v.requests) e where e ->> 'status' = 'waiting'), 0);
  if round(p_amount, 2) > v_open then raise exception 'That is more than what is left to pay (%).', public.fca_money(greatest(v_open, 0)); end if;
  update public.field_jobs set
    requests = v.requests || jsonb_build_array(jsonb_build_object('id', p_req, 'amount', round(p_amount, 2), 'reason', v_reason,
                 'status', 'waiting', 'by', coalesce(public.fca_my_name(), ''), 'at', public.fca_iso(now()), 'payment', null)),
    updates = public.fca_field_note(v.updates, 'Money asked: ' || public.fca_money(p_amount) || ' · ' || v_reason),
    updated_at = now()
  where id = p_job
  returning * into v;
  return v;
end $$;

-- Admin or Boss change the amount of money asked, or refuse it (p_refuse).
create or replace function public.field_job_ask_set(p_job uuid, p_req text, p_amount numeric, p_refuse boolean, p_note text)
returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare
  v public.field_jobs;
  r jsonb;
  v_note text := public.fca_clean(p_note, 200);
begin
  perform public.fca_require('field_edit');
  v := public.fca_field_get(p_job);
  r := (select e from jsonb_array_elements(v.requests) e where e ->> 'id' = p_req);
  if r is null then raise exception 'Request not found.'; end if;
  if r ->> 'status' <> 'waiting' then raise exception 'This request is already %.', r ->> 'status'; end if;
  if not coalesce(p_refuse, false) and (p_amount is null or p_amount <= 0) then raise exception 'Enter the amount.'; end if;
  if length(v_note) < 3 then raise exception 'Write the reason for the change.'; end if;
  update public.field_jobs set
    requests = (select jsonb_agg(case when e ->> 'id' = p_req
                  then e || case when coalesce(p_refuse, false) then jsonb_build_object('status', 'refused', 'note', v_note)
                                 else jsonb_build_object('amount', round(p_amount, 2), 'note', v_note) end
                  else e end order by n) from jsonb_array_elements(v.requests) with ordinality a(e, n)),
    updates = public.fca_field_note(v.updates, case when coalesce(p_refuse, false) then 'Money asked refused: ' || public.fca_money((r ->> 'amount')::numeric)
                  else 'Money asked changed: ' || public.fca_money((r ->> 'amount')::numeric) || ' → ' || public.fca_money(p_amount) end || ' · ' || v_note),
    updated_at = now()
  where id = p_job
  returning * into v;
  return v;
end $$;

-- Finance (or Admin / Boss) pays the person in charge, with the proof of payment.
create or replace function public.field_job_pay(
  p_job uuid, p_pay text, p_req text, p_amount numeric, p_method text, p_ref text, p_date date, p_proof jsonb
) returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare
  v public.field_jobs;
  r jsonb;
  v_proof jsonb := coalesce(p_proof, '[]'::jsonb);
begin
  perform public.fca_require('field_pay');
  v := public.fca_field_get(p_job);
  if exists (select 1 from jsonb_array_elements(v.payments) e where e ->> 'id' = p_pay) then return v; end if; -- sent twice
  if v.status <> 'approved' then raise exception 'Only approved jobs can be paid.'; end if;
  if coalesce(p_pay, '') = '' or length(p_pay) > 40 then raise exception 'Payment is not valid.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount paid.'; end if;
  if round(p_amount, 2) > v.cost_total - v.paid_total then
    raise exception 'That is more than what is left to pay (%).', public.fca_money(greatest(v.cost_total - v.paid_total, 0));
  end if;
  if coalesce(p_method, '') not in ('momo', 'cash', 'bank') then raise exception 'Choose how it was paid.'; end if;
  if p_date is null or p_date > (now() at time zone 'Africa/Kigali')::date + 1 then raise exception 'Enter the date of the payment.'; end if;
  if jsonb_typeof(v_proof) <> 'array' or jsonb_array_length(v_proof) = 0 then raise exception 'Add the screenshot of the proof of payment.'; end if;
  if jsonb_array_length(v_proof) > 5 or exists (select 1 from jsonb_array_elements(v_proof) x where jsonb_typeof(x) <> 'string' or length(x #>> '{}') > 300) then
    raise exception 'Proof files are not valid.';
  end if;
  if p_req is not null and p_req <> '' then
    r := (select e from jsonb_array_elements(v.requests) e where e ->> 'id' = p_req);
    if r is null or r ->> 'status' <> 'waiting' then raise exception 'This money request is not waiting.'; end if;
  end if;
  update public.field_jobs set
    payments = v.payments || jsonb_build_array(jsonb_build_object('id', p_pay, 'amount', round(p_amount, 2), 'method', p_method,
                 'ref', public.fca_clean(p_ref, 100), 'date', p_date, 'proof', v_proof, 'request', nullif(p_req, ''),
                 'by', coalesce(public.fca_my_name(), ''), 'at', public.fca_iso(now()))),
    requests = case when r is null then v.requests else
                 (select jsonb_agg(case when e ->> 'id' = p_req then e || jsonb_build_object('status', 'paid', 'payment', p_pay) else e end order by n)
                  from jsonb_array_elements(v.requests) with ordinality a(e, n)) end,
    updates = public.fca_field_note(v.updates, 'Paid ' || public.fca_money(p_amount) || ' to ' || v.in_charge || ' by '
                 || case p_method when 'momo' then 'MoMo' when 'cash' then 'cash' else 'bank' end
                 || case when public.fca_clean(p_ref, 100) <> '' then ' · ref ' || public.fca_clean(p_ref, 100) else '' end),
    updated_at = now()
  where id = p_job
  returning * into v;
  return v;
end $$;

-- Admin or Boss correct the amount of a payment (with a reason).
create or replace function public.field_job_pay_set(p_job uuid, p_pay text, p_amount numeric, p_note text)
returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare
  v public.field_jobs;
  r jsonb;
  v_note text := public.fca_clean(p_note, 200);
begin
  perform public.fca_require('field_edit');
  v := public.fca_field_get(p_job);
  r := (select e from jsonb_array_elements(v.payments) e where e ->> 'id' = p_pay);
  if r is null then raise exception 'Payment not found.'; end if;
  if v.status = 'done' then raise exception 'This job is finished and cannot be changed.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount.'; end if;
  if length(v_note) < 3 then raise exception 'Write the reason for the change.'; end if;
  if (r ->> 'amount')::numeric = round(p_amount, 2) then return v; end if;
  update public.field_jobs set
    payments = (select jsonb_agg(case when e ->> 'id' = p_pay then e || jsonb_build_object('amount', round(p_amount, 2), 'note', v_note) else e end order by n)
                from jsonb_array_elements(v.payments) with ordinality a(e, n)),
    updates = public.fca_field_note(v.updates, 'Payment changed: ' || public.fca_money((r ->> 'amount')::numeric) || ' → ' || public.fca_money(p_amount) || ' · ' || v_note),
    updated_at = now()
  where id = p_job
  returning * into v;
  return v;
end $$;

-- Upload an EBM receipt to the job (the maker, Admin, Boss, Manager or Finance).
create or replace function public.field_job_ebm(p_job uuid, p_ebm text, p_number text, p_date date, p_what text, p_amount numeric, p_file text)
returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare
  v public.field_jobs;
  v_no text := public.fca_clean(p_number, 60);
begin
  v := public.fca_field_get(p_job);
  if exists (select 1 from jsonb_array_elements(v.ebms) e where e ->> 'id' = p_ebm) then return v; end if; -- sent twice
  if v.status <> 'approved' then raise exception 'EBM receipts are added once the job is approved.'; end if;
  if coalesce(p_ebm, '') = '' or length(p_ebm) > 40 then raise exception 'EBM is not valid.'; end if;
  if v_no = '' then raise exception 'Enter the EBM number.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the EBM amount.'; end if;
  if p_date is null then raise exception 'Enter the EBM date.'; end if;
  if coalesce(p_file, '') = '' or length(p_file) > 300 then raise exception 'Add the photo of the EBM.'; end if;
  update public.field_jobs set
    ebms = v.ebms || jsonb_build_array(jsonb_build_object('id', p_ebm, 'number', v_no, 'date', p_date, 'what', public.fca_clean(p_what, 200),
             'amount', round(p_amount, 2), 'file', p_file, 'by', coalesce(public.fca_my_name(), ''), 'by_id', auth.uid(), 'at', public.fca_iso(now()))),
    updates = public.fca_field_note(v.updates, 'EBM ' || v_no || ' added: ' || public.fca_money(p_amount)),
    updated_at = now()
  where id = p_job
  returning * into v;
  return v;
end $$;

-- Remove an EBM added by mistake (whoever added it, Admin or Boss).
create or replace function public.field_job_ebm_remove(p_job uuid, p_ebm text, p_note text)
returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare
  v public.field_jobs;
  r jsonb;
begin
  v := public.fca_field_get(p_job);
  r := (select e from jsonb_array_elements(v.ebms) e where e ->> 'id' = p_ebm);
  if r is null then return v; end if; -- sent twice
  if v.status <> 'approved' then raise exception 'This job is finished and cannot be changed.'; end if;
  if (r ->> 'by_id') is distinct from auth.uid()::text and not public.fca_can('field_edit') then
    raise exception 'Only the person who added this EBM, Admin or Boss can remove it.';
  end if;
  update public.field_jobs set
    ebms = coalesce((select jsonb_agg(e order by n) from jsonb_array_elements(v.ebms) with ordinality a(e, n) where e ->> 'id' <> p_ebm), '[]'::jsonb),
    updates = public.fca_field_note(v.updates, 'EBM ' || (r ->> 'number') || ' removed' || case when public.fca_clean(p_note, 200) <> '' then ' · ' || public.fca_clean(p_note, 200) else '' end),
    updated_at = now()
  where id = p_job
  returning * into v;
  return v;
end $$;

-- Finish the job: everything paid and the EBM received covers the lines that need EBM.
create or replace function public.field_job_done(p_job uuid)
returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare v public.field_jobs;
begin
  v := public.fca_field_get(p_job);
  if v.status = 'done' then return v; end if;
  if v.status <> 'approved' then raise exception 'The job must be approved first.'; end if;
  if v.paid_total < v.cost_total then raise exception 'Not fully paid yet: % still to pay.', public.fca_money(v.cost_total - v.paid_total); end if;
  if v.ebm_total < v.ebm_needed then raise exception 'EBM still missing: %.', public.fca_money(v.ebm_needed - v.ebm_total); end if;
  update public.field_jobs set status = 'done', done_at = now(), updates = public.fca_field_note(v.updates, 'Finished'), updated_at = now()
  where id = p_job
  returning * into v;
  return v;
end $$;

-- Cancel a job (kept, with who, when and why): Admin or Boss, or its maker before it is approved.
create or replace function public.cancel_field_job(p_job uuid, p_reason text)
returns public.field_jobs
language plpgsql security definer set search_path = public as $$
declare
  v public.field_jobs;
  v_reason text := public.fca_clean(p_reason, 300);
begin
  perform public.fca_require('field');
  select * into v from public.field_jobs where id = p_job;
  if found and v.cancelled then return v; end if; -- sent twice
  v := public.fca_field_get(p_job);
  if v.status = 'done' then raise exception 'This job is finished and cannot be cancelled.'; end if;
  if not public.fca_can('field_edit') and not (v.created_by = auth.uid() and v.status in ('pending', 'rejected')) then
    raise exception 'Only Admin and Boss can cancel an approved job.';
  end if;
  if length(v_reason) < 3 then raise exception 'Write why the job is cancelled.'; end if;
  update public.field_jobs set
    cancelled = true, cancelled_at = now(), cancelled_by_name = coalesce(public.fca_my_name(), ''), cancel_reason = v_reason, updated_at = now()
  where id = p_job
  returning * into v;
  return v;
end $$;

do $$
declare f text;
begin
  foreach f in array array['fca_field_note(jsonb, text)', 'fca_field_get(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  foreach f in array array[
    'save_field_job(uuid, jsonb, text)',
    'field_job_decide(uuid, boolean, text)',
    'field_job_ask(uuid, text, numeric, text)',
    'field_job_ask_set(uuid, text, numeric, boolean, text)',
    'field_job_pay(uuid, text, text, numeric, text, text, date, jsonb)',
    'field_job_pay_set(uuid, text, numeric, text)',
    'field_job_ebm(uuid, text, text, date, text, numeric, text)',
    'field_job_ebm_remove(uuid, text, text)',
    'field_job_done(uuid)',
    'cancel_field_job(uuid, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- Files (pictures, proofs of payment, EBM photos): a private bucket. People upload into their own folder.
-- A file is seen by whoever uploaded it, by Admin / Boss / Manager / Finance, and by the maker of its job.
do $$
begin
  if to_regclass('storage.objects') is null then return; end if; -- not on Supabase (tests)
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('field-jobs', 'field-jobs', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
  on conflict (id) do nothing;

  drop policy if exists "field jobs: upload own files" on storage.objects;
  create policy "field jobs: upload own files" on storage.objects for insert to authenticated
    with check (bucket_id = 'field-jobs' and public.fca_can('field') and (storage.foldername(name))[1] = auth.uid()::text);

  drop policy if exists "field jobs: see files" on storage.objects;
  create policy "field jobs: see files" on storage.objects for select to authenticated
    using (bucket_id = 'field-jobs' and (
      public.fca_can('field_all')
      or ((storage.foldername(name))[1] = auth.uid()::text and public.fca_can('field'))
      or exists (select 1 from public.field_jobs j
                 where j.created_by = auth.uid()
                   and (j.files ? name
                        or exists (select 1 from jsonb_array_elements(j.payments) p where p -> 'proof' ? name)
                        or exists (select 1 from jsonb_array_elements(j.ebms) e where e ->> 'file' = name)))));

  drop policy if exists "field jobs: delete own files" on storage.objects;
  create policy "field jobs: delete own files" on storage.objects for delete to authenticated
    using (bucket_id = 'field-jobs' and (storage.foldername(name))[1] = auth.uid()::text);
end $$;

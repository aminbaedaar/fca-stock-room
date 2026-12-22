-- Stock purchases: buying material from outside for the stock room.
--   1. Stock staff or a Manager ask to buy: supplier, and for each line the item (one already in stock,
--      or a new one with name, GSM, size, category and unit), qty and price.
--   2. Admin or Boss approve it, or send it back with a reason (the maker fixes it and sends it again).
--   3. Finance pays the supplier and adds the proof of payment.
--   4. When the material arrives, stock staff press Received (with the qty that really came): the stock
--      goes up by itself (an "in" movement per line) and new items are added to the stock list.
--   5. The supplier's EBM is uploaded. A purchase is complete when received, fully paid and the EBM covers it.
-- Only Admin and Boss change a purchase after it is sent; every change is kept in its history.
-- Run with: supabase db query -f (after 0014).

create sequence if not exists public.purchase_seq;

create table if not exists public.purchases (
  id              uuid primary key,
  pr_no           text not null unique,
  supplier        text not null check (length(supplier) between 1 and 120),
  supplier_phone  text not null default '' check (length(supplier_phone) <= 40),
  notes           text not null default '' check (length(notes) <= 1000),
  lines           jsonb not null default '[]'::jsonb,  -- [{"id","item_id","name","gsm","size","category","unit","qty","unit_price","received"}]
  files           jsonb not null default '[]'::jsonb,  -- quotation / proforma pictures
  payments        jsonb not null default '[]'::jsonb,
  ebms            jsonb not null default '[]'::jsonb,
  cost_total      numeric(16, 2) not null default 0,
  paid_total      numeric(16, 2) not null default 0,
  ebm_total       numeric(16, 2) not null default 0,
  status          text not null default 'pending' check (status in ('pending', 'rejected', 'approved', 'received')),
  decided_by_name text not null default '',
  decided_at      timestamptz,
  decide_note     text not null default '' check (length(decide_note) <= 300),
  received_by_name text not null default '',
  received_at     timestamptz,
  updates         jsonb not null default '[]'::jsonb,
  cancelled       boolean not null default false,
  cancelled_at    timestamptz,
  cancelled_by_name text not null default '',
  cancel_reason   text not null default '' check (length(cancel_reason) <= 300),
  created_by      uuid references auth.users (id) on delete set null,
  created_by_name text not null default '',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists purchases_created_idx on public.purchases (created_at desc);

alter table public.purchases enable row level security;
drop policy if exists "stock people and finance see purchases" on public.purchases;
create policy "stock people and finance see purchases" on public.purchases
  for select to authenticated using (public.fca_can('stock') or public.fca_can('field_pay'));
revoke insert, update, delete on public.purchases from anon, authenticated;
do $$ begin
  alter publication supabase_realtime add table public.purchases;
exception when duplicate_object then null; end $$;

create or replace function public.purchases_keep_cancelled() returns trigger
language plpgsql as $$
begin
  if old.cancelled then raise exception 'This purchase was cancelled and cannot be changed.'; end if;
  return new;
end $$;
drop trigger if exists purchases_keep_cancelled on public.purchases;
create trigger purchases_keep_cancelled before update or delete on public.purchases
  for each row execute function public.purchases_keep_cancelled();

-- Totals: the cost is the received qty once received, else the qty asked.
create or replace function public.purchases_totals() returns trigger
language plpgsql as $$
begin
  new.cost_total := coalesce((select round(sum(coalesce((e ->> 'received')::numeric, (e ->> 'qty')::numeric) * (e ->> 'unit_price')::numeric), 2) from jsonb_array_elements(new.lines) e), 0);
  new.paid_total := coalesce((select round(sum((e ->> 'amount')::numeric), 2) from jsonb_array_elements(new.payments) e), 0);
  new.ebm_total := coalesce((select round(sum((e ->> 'amount')::numeric), 2) from jsonb_array_elements(new.ebms) e), 0);
  return new;
end $$;
drop trigger if exists purchases_totals on public.purchases;
create trigger purchases_totals before insert or update on public.purchases
  for each row execute function public.purchases_totals();

create or replace function public.fca_purchase_get(p_id uuid) returns public.purchases
language plpgsql security definer set search_path = public as $$
declare v public.purchases;
begin
  if not (public.fca_can('stock') or public.fca_can('field_pay')) then raise exception 'Your role is not allowed to do this.'; end if;
  select * into v from public.purchases where id = p_id for update;
  if not found then raise exception 'Purchase not found.'; end if;
  if v.cancelled then raise exception 'This purchase was cancelled and cannot be changed.'; end if;
  return v;
end $$;

-- Ask to buy, or change a purchase (its maker while sent back; Admin / Boss until received).
create or replace function public.save_purchase(p_id uuid, p_purchase jsonb, p_reason text)
returns public.purchases
language plpgsql security definer set search_path = public as $$
declare
  v_old public.purchases;
  v public.purchases;
  v_supplier text := public.fca_clean(p_purchase ->> 'supplier', 120);
  v_files jsonb := coalesce(p_purchase -> 'files', '[]'::jsonb);
  v_lines jsonb := '[]'::jsonb;
  v_l jsonb;
  v_p jsonb;
  v_item public.items;
  v_id text;
  v_name text;
  v_size text;
  v_cat text;
  v_unit text;
  v_qty numeric;
  v_price numeric;
  v_ids text[] := '{}';
  v_diff text[] := '{}';
  v_reason text := public.fca_clean(p_reason, 300);
  v_fixer boolean;
begin
  perform public.fca_require('stock');
  if v_supplier = '' then raise exception 'Enter the supplier name.'; end if;
  if jsonb_typeof(v_files) <> 'array' or jsonb_array_length(v_files) > 10 then raise exception 'At most 10 files per purchase.'; end if;
  if exists (select 1 from jsonb_array_elements(v_files) x where jsonb_typeof(x) <> 'string' or length(x #>> '{}') > 300) then
    raise exception 'File list is not valid.';
  end if;
  if jsonb_typeof(coalesce(p_purchase -> 'lines', 'null'::jsonb)) <> 'array' or jsonb_array_length(p_purchase -> 'lines') = 0 then
    raise exception 'Add at least one item to buy.';
  end if;
  if jsonb_array_length(p_purchase -> 'lines') > 40 then raise exception 'At most 40 items per purchase.'; end if;

  select * into v_old from public.purchases where id = p_id for update;
  if found then
    if v_old.cancelled then raise exception 'This purchase was cancelled and cannot be changed.'; end if;
    if v_old.status = 'received' then raise exception 'This purchase is already received and cannot be changed.'; end if;
    v_fixer := v_old.status = 'rejected' and v_old.created_by = auth.uid();
    if not v_fixer and not public.fca_can('field_edit') then
      raise exception 'Only Admin and Boss can change a purchase after it is sent.';
    end if;
  end if;

  for v_l in select x from jsonb_array_elements(p_purchase -> 'lines') x loop
    v_id := left(coalesce(v_l ->> 'id', ''), 40);
    if v_id = '' or v_id = any(v_ids) then raise exception 'Lines are not valid.'; end if;
    v_ids := v_ids || v_id;
    if nullif(v_l ->> 'item_id', '') is not null then
      select * into v_item from public.items where id = (v_l ->> 'item_id')::uuid and active;
      if not found then raise exception 'An item on this purchase is no longer in the stock list.'; end if;
      v_name := v_item.name; v_size := v_item.size; v_cat := v_item.category; v_unit := v_item.unit;
    else
      v_name := upper(public.fca_clean(v_l ->> 'name', 100));
      v_size := upper(public.fca_clean(v_l ->> 'size', 40));
      v_cat := v_l ->> 'category';
      v_unit := v_l ->> 'unit';
      if v_name = '' then raise exception 'Every line needs an item name.'; end if;
      if coalesce(v_cat, '') not in ('Print Media', 'Flexi Banner', 'Stands & Frames', 'Ink & Solvent') then raise exception 'Choose the category of %.', v_name; end if;
      if coalesce(v_unit, '') not in ('Rolls', 'Sheets', 'Pcs', 'Boxes', 'Bags', 'Litres', 'Metres') then raise exception 'Choose the unit of %.', v_name; end if;
    end if;
    v_qty := public.fca_num(v_l, 'qty', 'Quantity of ' || v_name);
    v_price := public.fca_num(v_l, 'unit_price', 'Price of ' || v_name);
    if v_qty <= 0 or v_qty > 1000000 then raise exception 'Quantity of % must be more than 0.', v_name; end if;
    if v_price < 0 or v_price > 10000000000 then raise exception 'Price of % is not valid.', v_name; end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'id', v_id, 'item_id', nullif(v_l ->> 'item_id', ''), 'name', v_name, 'gsm', public.fca_clean(v_l ->> 'gsm', 20), 'size', v_size,
      'category', v_cat, 'unit', v_unit, 'qty', round(v_qty, 3), 'unit_price', round(v_price, 2), 'received', null));
    if v_old.id is not null then
      v_p := (select e from jsonb_array_elements(v_old.lines) e where e ->> 'id' = v_id limit 1);
      if v_p is null then
        v_diff := v_diff || ('added ' || v_name || ' ' || public.fca_money(v_qty * v_price));
      elsif (v_p ->> 'qty')::numeric <> round(v_qty, 3) or (v_p ->> 'unit_price')::numeric <> round(v_price, 2) then
        v_diff := v_diff || (v_name || ' ' || trim_scale((v_p ->> 'qty')::numeric) || ' x ' || public.fca_money((v_p ->> 'unit_price')::numeric)
                             || ' → ' || trim_scale(round(v_qty, 3)) || ' x ' || public.fca_money(v_price));
      end if;
    end if;
  end loop;
  if v_old.id is not null then
    select v_diff || coalesce(array_agg('removed ' || (e ->> 'name')), '{}') into v_diff
    from jsonb_array_elements(v_old.lines) e where not (e ->> 'id' = any(v_ids));
  end if;

  if v_old.id is null then
    insert into public.purchases (id, pr_no, supplier, supplier_phone, notes, lines, files, status, updates, created_by, created_by_name)
    values (p_id, 'PR-' || to_char(now() at time zone 'Africa/Kigali', 'YYYY') || '-' || lpad(nextval('public.purchase_seq')::text, 4, '0'),
            v_supplier, public.fca_clean(p_purchase ->> 'supplier_phone', 40), public.fca_clean(p_purchase ->> 'notes', 1000),
            v_lines, v_files, 'pending', public.fca_field_note('[]'::jsonb, 'Sent for approval'), auth.uid(), coalesce(public.fca_my_name(), ''))
    returning * into v;
    return v;
  end if;

  update public.purchases set
    supplier = v_supplier, supplier_phone = public.fca_clean(p_purchase ->> 'supplier_phone', 40), notes = public.fca_clean(p_purchase ->> 'notes', 1000),
    lines = v_lines, files = v_files,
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

-- Admin or Boss approve, or send back with a reason.
create or replace function public.purchase_decide(p_id uuid, p_approve boolean, p_note text)
returns public.purchases
language plpgsql security definer set search_path = public as $$
declare
  v public.purchases;
  v_note text := public.fca_clean(p_note, 300);
begin
  perform public.fca_require('field_edit');
  v := public.fca_purchase_get(p_id);
  if (p_approve and v.status in ('approved', 'received')) or (not p_approve and v.status = 'rejected') then return v; end if;
  if v.status <> 'pending' then raise exception 'This purchase is not waiting for approval.'; end if;
  if not p_approve and length(v_note) < 3 then raise exception 'Write why the purchase is sent back.'; end if;
  update public.purchases set
    status = case when p_approve then 'approved' else 'rejected' end,
    decided_by_name = coalesce(public.fca_my_name(), ''), decided_at = now(), decide_note = v_note,
    updates = public.fca_field_note(v.updates, case when p_approve then 'Approved' else 'Sent back' end || case when v_note <> '' then ': ' || v_note else '' end),
    updated_at = now()
  where id = p_id
  returning * into v;
  return v;
end $$;

-- Finance (or Admin / Boss) pays the supplier, with the proof of payment.
create or replace function public.purchase_pay(p_id uuid, p_pay text, p_amount numeric, p_method text, p_ref text, p_date date, p_proof jsonb)
returns public.purchases
language plpgsql security definer set search_path = public as $$
declare
  v public.purchases;
  v_proof jsonb := coalesce(p_proof, '[]'::jsonb);
begin
  perform public.fca_require('field_pay');
  v := public.fca_purchase_get(p_id);
  if exists (select 1 from jsonb_array_elements(v.payments) e where e ->> 'id' = p_pay) then return v; end if;
  if v.status not in ('approved', 'received') then raise exception 'Only approved purchases can be paid.'; end if;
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
  update public.purchases set
    payments = v.payments || jsonb_build_array(jsonb_build_object('id', p_pay, 'amount', round(p_amount, 2), 'method', p_method,
                 'ref', public.fca_clean(p_ref, 100), 'date', p_date, 'proof', v_proof, 'request', null,
                 'by', coalesce(public.fca_my_name(), ''), 'at', public.fca_iso(now()))),
    updates = public.fca_field_note(v.updates, 'Paid ' || public.fca_money(p_amount) || ' to ' || v.supplier || ' by '
                 || case p_method when 'momo' then 'MoMo' when 'cash' then 'cash' else 'bank' end
                 || case when public.fca_clean(p_ref, 100) <> '' then ' · ref ' || public.fca_clean(p_ref, 100) else '' end),
    updated_at = now()
  where id = p_id
  returning * into v;
  return v;
end $$;

-- Admin or Boss correct a payment amount (with a reason).
create or replace function public.purchase_pay_set(p_id uuid, p_pay text, p_amount numeric, p_note text)
returns public.purchases
language plpgsql security definer set search_path = public as $$
declare
  v public.purchases;
  r jsonb;
  v_note text := public.fca_clean(p_note, 200);
begin
  perform public.fca_require('field_edit');
  v := public.fca_purchase_get(p_id);
  r := (select e from jsonb_array_elements(v.payments) e where e ->> 'id' = p_pay);
  if r is null then raise exception 'Payment not found.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount.'; end if;
  if length(v_note) < 3 then raise exception 'Write the reason for the change.'; end if;
  if (r ->> 'amount')::numeric = round(p_amount, 2) then return v; end if;
  update public.purchases set
    payments = (select jsonb_agg(case when e ->> 'id' = p_pay then e || jsonb_build_object('amount', round(p_amount, 2), 'note', v_note) else e end order by n)
                from jsonb_array_elements(v.payments) with ordinality a(e, n)),
    updates = public.fca_field_note(v.updates, 'Payment changed: ' || public.fca_money((r ->> 'amount')::numeric) || ' → ' || public.fca_money(p_amount) || ' · ' || v_note),
    updated_at = now()
  where id = p_id
  returning * into v;
  return v;
end $$;

-- The material arrived: p_received = {"<line id>": qty, …} (0 = nothing came). The stock goes up by itself;
-- new items are added to the stock list first.
create or replace function public.purchase_receive(p_id uuid, p_received jsonb, p_note text)
returns public.purchases
language plpgsql security definer set search_path = public as $$
declare
  v public.purchases;
  v_l jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_qty numeric;
  v_item public.items;
  v_item_id uuid;
  v_got text[] := '{}';
begin
  perform public.fca_require('stock');
  v := public.fca_purchase_get(p_id);
  if v.status = 'received' then return v; end if; -- sent twice
  if v.status <> 'approved' then raise exception 'Only approved purchases can be received.'; end if;
  if jsonb_typeof(coalesce(p_received, 'null'::jsonb)) <> 'object' then raise exception 'Enter the quantities received.'; end if;

  for v_l in select e from jsonb_array_elements(v.lines) with ordinality a(e, n) order by n loop
    v_qty := case when p_received ? (v_l ->> 'id') then public.fca_num(p_received, v_l ->> 'id', 'Quantity received of ' || (v_l ->> 'name')) else 0 end;
    if v_qty < 0 or v_qty > 1000000 then raise exception 'Quantity received of % is not valid.', v_l ->> 'name'; end if;
    v_item_id := nullif(v_l ->> 'item_id', '')::uuid;
    if v_qty > 0 then
      if v_item_id is null then
        insert into public.items (name, size, category, unit, qty, min_level, note, sort)
        values (left(v_l ->> 'name' || case when coalesce(v_l ->> 'gsm', '') <> '' then ' ' || upper(v_l ->> 'gsm') || case when v_l ->> 'gsm' ~* 'gsm' then '' else 'GSM' end else '' end, 120),
                v_l ->> 'size', v_l ->> 'category', v_l ->> 'unit', 0, 0, 'Added from ' || v.pr_no,
                (select coalesce(max(sort), 0) + 1 from public.items))
        returning * into v_item;
        v_item_id := v_item.id;
        insert into public.moves (id, type, item_id, item_name, unit, delta, balance, note, user_id, user_name)
        values (public.fca_sub_id(p_id, 'new:' || (v_l ->> 'id')), 'created', v_item.id, public.fca_label(v_item), v_item.unit, 0, 0,
                'Item added from ' || v.pr_no, auth.uid(), coalesce(public.fca_my_name(), ''));
      end if;
      perform public.fca_apply_move(public.fca_sub_id(p_id, 'in:' || (v_l ->> 'id')), v_item_id, 'in', v_qty, null,
                                    v.supplier, v.pr_no, 'Bought: ' || v.pr_no, now());
      v_got := v_got || (trim_scale(v_qty) || ' ' || (v_l ->> 'unit') || ' ' || (v_l ->> 'name'));
    end if;
    v_lines := v_lines || jsonb_build_array(v_l || jsonb_build_object('received', v_qty, 'item_id', v_item_id));
  end loop;
  if cardinality(v_got) = 0 then raise exception 'Nothing received: enter at least one quantity.'; end if;

  update public.purchases set
    lines = v_lines, status = 'received', received_by_name = coalesce(public.fca_my_name(), ''), received_at = now(),
    updates = public.fca_field_note(v.updates, 'Received into stock: ' || array_to_string(v_got, ', ')
                 || case when public.fca_clean(p_note, 200) <> '' then ' · ' || public.fca_clean(p_note, 200) else '' end),
    updated_at = now()
  where id = p_id
  returning * into v;
  return v;
end $$;

-- Upload the supplier's EBM (stock staff, Managers, Finance, Admin, Boss).
create or replace function public.purchase_ebm(p_id uuid, p_ebm text, p_number text, p_date date, p_amount numeric, p_file text)
returns public.purchases
language plpgsql security definer set search_path = public as $$
declare
  v public.purchases;
  v_no text := public.fca_clean(p_number, 60);
begin
  v := public.fca_purchase_get(p_id);
  if exists (select 1 from jsonb_array_elements(v.ebms) e where e ->> 'id' = p_ebm) then return v; end if;
  if v.status not in ('approved', 'received') then raise exception 'EBM receipts are added once the purchase is approved.'; end if;
  if coalesce(p_ebm, '') = '' or length(p_ebm) > 40 then raise exception 'EBM is not valid.'; end if;
  if v_no = '' then raise exception 'Enter the EBM number.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the EBM amount.'; end if;
  if p_date is null then raise exception 'Enter the EBM date.'; end if;
  if coalesce(p_file, '') = '' or length(p_file) > 300 then raise exception 'Add the photo of the EBM.'; end if;
  update public.purchases set
    ebms = v.ebms || jsonb_build_array(jsonb_build_object('id', p_ebm, 'number', v_no, 'date', p_date, 'what', '',
             'amount', round(p_amount, 2), 'file', p_file, 'by', coalesce(public.fca_my_name(), ''), 'by_id', auth.uid(), 'at', public.fca_iso(now()))),
    updates = public.fca_field_note(v.updates, 'EBM ' || v_no || ' added: ' || public.fca_money(p_amount)),
    updated_at = now()
  where id = p_id
  returning * into v;
  return v;
end $$;

-- Remove an EBM added by mistake (whoever added it, Admin or Boss).
create or replace function public.purchase_ebm_remove(p_id uuid, p_ebm text)
returns public.purchases
language plpgsql security definer set search_path = public as $$
declare
  v public.purchases;
  r jsonb;
begin
  v := public.fca_purchase_get(p_id);
  r := (select e from jsonb_array_elements(v.ebms) e where e ->> 'id' = p_ebm);
  if r is null then return v; end if;
  if (r ->> 'by_id') is distinct from auth.uid()::text and not public.fca_can('field_edit') then
    raise exception 'Only the person who added this EBM, Admin or Boss can remove it.';
  end if;
  update public.purchases set
    ebms = coalesce((select jsonb_agg(e order by n) from jsonb_array_elements(v.ebms) with ordinality a(e, n) where e ->> 'id' <> p_ebm), '[]'::jsonb),
    updates = public.fca_field_note(v.updates, 'EBM ' || (r ->> 'number') || ' removed'),
    updated_at = now()
  where id = p_id
  returning * into v;
  return v;
end $$;

-- Cancel (kept, with who, when and why): Admin or Boss before it is received, or its maker before approval.
create or replace function public.cancel_purchase(p_id uuid, p_reason text)
returns public.purchases
language plpgsql security definer set search_path = public as $$
declare
  v public.purchases;
  v_reason text := public.fca_clean(p_reason, 300);
begin
  select * into v from public.purchases where id = p_id;
  if found and v.cancelled then return v; end if;
  v := public.fca_purchase_get(p_id);
  if v.status = 'received' then raise exception 'This purchase is already in stock and cannot be cancelled.'; end if;
  if not public.fca_can('field_edit') and not (v.created_by = auth.uid() and v.status in ('pending', 'rejected')) then
    raise exception 'Only Admin and Boss can cancel an approved purchase.';
  end if;
  if length(v_reason) < 3 then raise exception 'Write why the purchase is cancelled.'; end if;
  update public.purchases set
    cancelled = true, cancelled_at = now(), cancelled_by_name = coalesce(public.fca_my_name(), ''), cancel_reason = v_reason, updated_at = now()
  where id = p_id
  returning * into v;
  return v;
end $$;

do $$
declare f text;
begin
  execute 'revoke all on function public.fca_purchase_get(uuid) from public, anon, authenticated';
  foreach f in array array[
    'save_purchase(uuid, jsonb, text)',
    'purchase_decide(uuid, boolean, text)',
    'purchase_pay(uuid, text, numeric, text, text, date, jsonb)',
    'purchase_pay_set(uuid, text, numeric, text)',
    'purchase_receive(uuid, jsonb, text)',
    'purchase_ebm(uuid, text, text, date, numeric, text)',
    'purchase_ebm_remove(uuid, text)',
    'cancel_purchase(uuid, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- Files (quotations, proofs of payment, EBM photos): a private bucket for stock people and Finance.
do $$
begin
  if to_regclass('storage.objects') is null then return; end if; -- not on Supabase (tests)
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('purchases', 'purchases', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
  on conflict (id) do nothing;

  drop policy if exists "purchases: upload own files" on storage.objects;
  create policy "purchases: upload own files" on storage.objects for insert to authenticated
    with check (bucket_id = 'purchases' and (public.fca_can('stock') or public.fca_can('field_pay')) and (storage.foldername(name))[1] = auth.uid()::text);

  drop policy if exists "purchases: see files" on storage.objects;
  create policy "purchases: see files" on storage.objects for select to authenticated
    using (bucket_id = 'purchases' and (public.fca_can('stock') or public.fca_can('field_pay')));

  drop policy if exists "purchases: delete own files" on storage.objects;
  create policy "purchases: delete own files" on storage.objects for delete to authenticated
    using (bucket_id = 'purchases' and (storage.foldername(name))[1] = auth.uid()::text);
end $$;

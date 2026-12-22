-- 0017: a field job is made of pieces (e.g. a lightbox, a 3 m x 2 m banner frame, a 5 m x 1 m banner frame x 2).
-- Each piece has a type, a size and how many; each cost line can point to its piece ("piece": id) or to the whole job (no piece).
-- field_jobs.kind is now worked out from the pieces. Jobs made before keep pieces = [] and their old type.

alter table public.field_jobs add column if not exists pieces jsonb not null default '[]'::jsonb;

create or replace function public.fca_piece_name(p jsonb) returns text
language sql immutable set search_path = public as $$
  select case p ->> 'kind' when 'lightbox' then 'Lightbox' when 'banner_frame' then 'Banner frame' when '3d' then '3D letters / signage'
                           when 'pasting' then 'Pasting' else 'Other' end
         || case when coalesce(p ->> 'size', '') <> '' then ' ' || (p ->> 'size') else '' end
         || case when coalesce((p ->> 'qty')::int, 1) > 1 then ' x ' || (p ->> 'qty') else '' end
$$;

-- Same as 0016 plus pieces.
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
  v_pieces jsonb := '[]'::jsonb;
  v_pc jsonb;
  v_pids text[] := '{}';
  v_pkind text;
  v_psize text;
  v_pqty integer;
  v_piece text;
begin
  perform public.fca_require('field');
  -- Pieces (e.g. a lightbox, a 3 m x 2 m banner frame); when given, the job type comes from them.
  if p_job ? 'pieces' and jsonb_typeof(p_job -> 'pieces') = 'array' and jsonb_array_length(p_job -> 'pieces') > 0 then
    if jsonb_array_length(p_job -> 'pieces') > 20 then raise exception 'At most 20 pieces per job.'; end if;
    for v_pc in select x from jsonb_array_elements(p_job -> 'pieces') x loop
      v_id := left(coalesce(v_pc ->> 'id', ''), 40);
      if v_id = '' or v_id = any(v_pids) then raise exception 'Pieces are not valid.'; end if;
      v_pids := v_pids || v_id;
      v_pkind := coalesce(v_pc ->> 'kind', '');
      if v_pkind not in ('lightbox', 'banner_frame', '3d', 'pasting', 'other') then raise exception 'Choose the type of every piece.'; end if;
      v_psize := public.fca_clean(v_pc ->> 'size', 80);
      begin
        v_pqty := round(coalesce((v_pc ->> 'qty')::numeric, 1));
      exception when others then
        raise exception 'Number of pieces must be 1 to 1000.';
      end;
      if v_pqty < 1 or v_pqty > 1000 then raise exception 'Number of pieces must be 1 to 1000.'; end if;
      v_pieces := v_pieces || jsonb_build_array(jsonb_build_object('id', v_id, 'kind', v_pkind, 'size', v_psize, 'qty', v_pqty));
    end loop;
    select string_agg(k, ',' order by array_position(array['lightbox', 'banner_frame', '3d', 'pasting', 'other'], k))
      into v_kind from (select distinct e ->> 'kind' k from jsonb_array_elements(v_pieces) e) s;
  end if;
  if exists (select 1 from unnest(string_to_array(v_kind, ',')) k where trim(k) not in ('lightbox', 'banner_frame', '3d', 'pasting', 'other')) then
    raise exception 'Choose the type of job.';
  end if;
  select string_agg(k, ',' order by array_position(array['lightbox', 'banner_frame', '3d', 'pasting', 'other'], k))
    into v_kind from (select distinct trim(x) k from unnest(string_to_array(v_kind, ',')) x where trim(x) <> '') s;
  if v_kind is null then raise exception 'Choose the type of job.'; end if;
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
    v_piece := nullif(left(coalesce(v_l ->> 'piece', ''), 40), '');
    if v_piece is not null and not (v_piece = any(v_pids)) then raise exception 'Lines are not valid.'; end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'id', v_id, 'group', v_l ->> 'group', 'what', v_what, 'qty', round(v_qty, 2), 'unit_price', round(v_price, 2), 'ebm', v_l ->> 'ebm')
      || case when v_piece is null then '{}'::jsonb else jsonb_build_object('piece', v_piece) end);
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
    select v_diff || coalesce(array_agg('added piece ' || public.fca_piece_name(e)), '{}') into v_diff
    from jsonb_array_elements(v_pieces) e where not exists (select 1 from jsonb_array_elements(v_old.pieces) o where o ->> 'id' = e ->> 'id');
    select v_diff || coalesce(array_agg('removed piece ' || public.fca_piece_name(e)), '{}') into v_diff
    from jsonb_array_elements(v_old.pieces) e where not (e ->> 'id' = any(v_pids));
  end if;

  if v_old.id is null then
    insert into public.field_jobs (id, job_no, kind, pieces, client, details, site, so_number, in_charge, in_charge_phone, start_date, days,
                                   lines, files, status, updates, created_by, created_by_name)
    values (p_id, 'FJ-' || to_char(now() at time zone 'Africa/Kigali', 'YYYY') || '-' || lpad(nextval('public.field_job_seq')::text, 4, '0'),
            v_kind, v_pieces, v_client, public.fca_clean(p_job ->> 'details', 1000), public.fca_clean(p_job ->> 'site', 200),
            public.fca_clean(p_job ->> 'so_number', 60), v_in, public.fca_clean(p_job ->> 'in_charge_phone', 40), v_start, v_days,
            v_lines, v_files, 'pending', public.fca_field_note('[]'::jsonb, 'Job sent for approval'),
            auth.uid(), coalesce(public.fca_my_name(), ''))
    returning * into v;
    return v;
  end if;

  update public.field_jobs set
    kind = v_kind, pieces = v_pieces, client = v_client, details = public.fca_clean(p_job ->> 'details', 1000), site = public.fca_clean(p_job ->> 'site', 200),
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

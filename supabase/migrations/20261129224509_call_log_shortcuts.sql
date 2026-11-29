-- Keep only the most recent submission's anonymous contribution for date corrections.
create table workspace_private.latest_tally (
  user_id uuid primary key,
  day date not null,
  revision uuid not null default gen_random_uuid(),
  delta jsonb not null,
  foreign key (user_id,day) references workspace_private.tally_days(user_id,day) on delete cascade
);
alter table workspace_private.latest_tally enable row level security;
revoke all on workspace_private.latest_tally from public,anon,authenticated,service_role;

-- A previously grouped history identifies the last call only if exactly one call exists.
insert into workspace_private.latest_tally(user_id,day,delta)
  select user_id,min(day),workspace_private.tally_day(user_id,min(day))-'day'
  from workspace_private.tally_days group by user_id having sum(calls)=1;

-- Day and call editors replace a date's groups. Discard a potentially stale last-call allocation.
create function workspace_private.forget_replaced_tally() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from workspace_private.latest_tally l using removed r where l.user_id=r.user_id and l.day=r.day;
  return null;
end;
$$;
revoke all on function workspace_private.forget_replaced_tally() from public,anon,authenticated,service_role;
create trigger forget_replaced_tally after delete on workspace_private.tally_groups
  referencing old table as removed for each statement execute function workspace_private.forget_replaced_tally();

create or replace function workspace_private.workspace_tally(p_user_id uuid, p_day date, p_delta jsonb, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_retry_key bytea; v_signature bytea;
  v_group jsonb; v_tags jsonb; v_groups jsonb := '[]'; v_count integer;
  v_eligible integer := 0; v_saved integer := 0; v_orders integer; v_lines integer;
begin
  if p_request_id is null or p_request_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or p_day is null or p_day not between date '0001-01-01' and date '9999-12-31'
    or jsonb_typeof(p_delta) is distinct from 'object'
    or p_delta - array['calls','eligibleCalls','savedCalls','saleCalls','mobileOrders','mobileLines','groups'] <> '{}'
    or p_delta->'calls' is distinct from '1'::jsonb
    or jsonb_typeof(p_delta->'groups') is distinct from 'array' or p_delta->'groups'='[]' then
    raise exception 'VALIDATION: Expected daily counters and grouped service outcomes.';
  end if;
  v_orders := workspace_private.tally_int(p_delta->'mobileOrders',0,20);
  v_lines := workspace_private.tally_int(p_delta->'mobileLines',v_orders,v_orders*12);
  if p_delta->'saleCalls' is distinct from to_jsonb((v_orders>0)::int) then
    raise exception 'VALIDATION: Mobile order counts disagree.';
  end if;
  for v_group in select value from jsonb_array_elements(p_delta->'groups') loop
    if jsonb_typeof(v_group) is distinct from 'object'
      or v_group - array['before','kept','added','washed','count','lineStart','lineEnd'] <> '{}'
      or not (v_group ?& array['before','kept','added','washed','count'])
      or jsonb_typeof(v_group->'washed') is distinct from 'boolean' then
      raise exception 'VALIDATION: Unexpected outcome fields.';
    end if;
    v_count := workspace_private.tally_int(v_group->'count',1,2147483647);
    v_tags := (workspace_private.normalize_account(v_group - 'washed' - 'count' - 'lineStart' - 'lineEnd') - 'account') || workspace_private.line_tags(v_group);
    v_tags := v_tags || jsonb_build_object('washed',v_group->'washed');
    if (v_tags->>'washed')::boolean then
      if v_tags->'kept' <> '[]' and v_tags->'kept' <> v_tags->'before' then
        raise exception 'VALIDATION: A partial save cannot be washed.';
      end if;
    else
      v_eligible := 1;
      if v_tags->'kept' <> '[]' then v_saved := 1; end if;
    end if;
    v_groups := v_groups || jsonb_build_array(v_tags || jsonb_build_object('count',v_count));
  end loop;
  if p_delta->'eligibleCalls' is distinct from to_jsonb(v_eligible) or p_delta->'savedCalls' is distinct from to_jsonb(v_saved) then
    raise exception 'VALIDATION: Overall counts disagree with grouped outcomes.';
  end if;
  if exists(select 1 from jsonb_array_elements(v_groups) g group by (g-'count') having count(*)>1) then
    raise exception 'VALIDATION: Duplicate outcome groups.';
  end if;
  -- All possible full saves and losses of a matching original mix must pair, and both sides balance.
  if exists(select 1 from jsonb_array_elements(v_groups) g group by (g->'before')
    having sum(case when g->'washed'='true' then (g->>'count')::bigint *
      (case when g->'kept'='[]' then -1 else 1 end) else 0 end) <> 0
    or (bool_or(g->'washed'='false' and g->'kept'='[]') and
        bool_or(g->'washed'='false' and g->'kept'=g->'before'))) then
    raise exception 'VALIDATION: Wash pairs do not match.';
  end if;
  perform workspace_private.lock_user(p_user_id);
  -- Hash the random retry token. The receipt stores neither its date, tags, nor its original token.
  v_retry_key := sha256(uuid_send(p_request_id));
  v_signature := sha256(uuid_send(p_request_id) || date_send(p_day) || convert_to(p_delta::text,'UTF8'));
  insert into workspace_private.tally_receipts values(p_user_id,v_retry_key,v_signature) on conflict do nothing;
  if found then
    insert into workspace_private.tally_days as d values(p_user_id,p_day,1,v_eligible,v_saved,(v_orders>0)::int,v_orders,v_lines)
      on conflict(user_id,day) do update set calls=d.calls+1, eligible_calls=d.eligible_calls+excluded.eligible_calls,
        saved_calls=d.saved_calls+excluded.saved_calls,sale_calls=d.sale_calls+excluded.sale_calls,
        mobile_orders=d.mobile_orders+excluded.mobile_orders,mobile_lines=d.mobile_lines+excluded.mobile_lines;
    insert into workspace_private.tally_groups as g
      select p_user_id,p_day,item-'count',(item->>'count')::bigint from jsonb_array_elements(v_groups) item
      on conflict(user_id,day,tags) do update set accounts=g.accounts+excluded.accounts;
    -- The receipt insert above succeeds once, so replaying an older save cannot replace the latest one.
    insert into workspace_private.latest_tally(user_id,day,delta)
      values(p_user_id,p_day,jsonb_set(p_delta,'{groups}',v_groups))
      on conflict(user_id) do update set day=excluded.day,delta=excluded.delta,revision=excluded.revision;
  elsif not exists(select 1 from workspace_private.tally_receipts
         where user_id=p_user_id and retry_key=v_retry_key and retry_signature=v_signature) then
    raise exception 'CONFLICT: The save token was already used for a different tally.';
  end if;
  return workspace_private.tally_day(p_user_id,p_day);
end;
$$;

create function public.workspace_add_group_account(p_user_id uuid,p_day date,p_tags jsonb,p_partner jsonb,p_request_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  targets jsonb := jsonb_build_array(p_tags);
  digest bytea := sha256(uuid_send(p_request_id));
  signature bytea := sha256(uuid_send(p_request_id) || convert_to(jsonb_build_array('group-account',p_day,p_tags,p_partner)::text,'UTF8'));
  changed integer;
begin
  perform workspace_private.lock_user(p_user_id);
  if not exists(select from workspace_private.users where id=p_user_id and role in ('agent','admin')) then
    raise exception 'FORBIDDEN: Personal log required.';
  end if;
  if p_request_id is null or p_day is null or p_tags is null then raise exception 'VALIDATION: Select an outcome.'; end if;
  if p_tags->'washed'='true' then
    if p_partner is null or p_partner->'washed' is distinct from 'true'::jsonb
      or p_partner->'before' is distinct from p_tags->'before'
      or (p_partner->'kept'='[]')=(p_tags->'kept'='[]') then
      raise exception 'VALIDATION: Select the matching wash partner.';
    end if;
    targets:=targets || jsonb_build_array(p_partner);
  elsif p_partner is not null then raise exception 'VALIDATION: Unexpected wash partner.';
  end if;
  insert into workspace_private.tally_receipts(user_id,retry_key,retry_signature)
    values(p_user_id,digest,signature) on conflict do nothing;
  if not found then
    if exists(select from workspace_private.tally_receipts where user_id=p_user_id and retry_key=digest and retry_signature=signature) then return true; end if;
    raise exception 'CONFLICT: Retry token already used.';
  end if;
  update workspace_private.tally_groups set accounts=accounts+1
    where user_id=p_user_id and day=p_day and tags in (select value from jsonb_array_elements(targets))
    and accounts<2147483647;
  get diagnostics changed=row_count;
  if changed<>jsonb_array_length(targets) then raise exception 'CONFLICT: Refresh the outcome groups.'; end if;

  -- Extra matching accounts follow the last call when it contains the complete selected outcome or wash pair.
  update workspace_private.latest_tally l set revision=gen_random_uuid(),
    delta=jsonb_set(l.delta,'{groups}',(select jsonb_agg(case when g-'count' in (select value from jsonb_array_elements(targets))
      then jsonb_set(g,'{count}',to_jsonb((g->>'count')::bigint+1)) else g end order by ord)
      from jsonb_array_elements(l.delta->'groups') with ordinality e(g,ord)))
    where l.user_id=p_user_id and l.day=p_day and
      not exists(select from jsonb_array_elements(targets) t where not exists(
        select from jsonb_array_elements(l.delta->'groups') g where g-'count'=t));
  return true;
end;
$$;

-- Only metadata is exposed in the browser. The API requests snapshots to prepare an atomic move.
create function public.workspace_last_call(p_user_id uuid,p_destination date default null)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('day',l.day,'revision',l.revision) || case when p_destination is null then '{}'::jsonb
    else jsonb_build_object('delta',l.delta,'source',workspace_private.tally_day(l.user_id,l.day),
      'destination',workspace_private.tally_day(l.user_id,p_destination)) end
    from workspace_private.latest_tally l join workspace_private.users u on u.id=l.user_id
    where l.user_id=p_user_id and u.role in ('agent','admin');
$$;

create function public.workspace_move_last_call(p_user_id uuid,p_revision uuid,p_destination date,p_changes jsonb,p_request_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare last_call workspace_private.latest_tally%rowtype;
begin
  perform workspace_private.lock_user(p_user_id);
  select * into last_call from workspace_private.latest_tally where user_id=p_user_id;
  if not found then raise exception 'CONFLICT: The last call changed.'; end if;
  if last_call.revision=p_request_id and last_call.day=p_destination then return true; end if;
  if p_revision is distinct from last_call.revision then raise exception 'CONFLICT: The last call changed.'; end if;
  if p_destination is null or p_destination>(clock_timestamp() at time zone 'America/New_York')::date
     or p_revision=p_request_id or jsonb_array_length(p_changes)<>2
     or (p_changes->0->>'day')::date is distinct from last_call.day
     or (p_changes->1->>'day')::date is distinct from p_destination then
    raise exception 'VALIDATION: Choose a different report date.';
  end if;
  perform workspace_private.correct_call(p_user_id,p_changes,p_request_id);
  insert into workspace_private.latest_tally(user_id,day,revision,delta)
    values(p_user_id,p_destination,p_request_id,last_call.delta)
    on conflict(user_id) do update set day=excluded.day,revision=excluded.revision,delta=excluded.delta;
  return true;
end;
$$;
revoke all on function public.workspace_add_group_account(uuid,date,jsonb,jsonb,uuid),public.workspace_last_call(uuid,date),
  public.workspace_move_last_call(uuid,uuid,date,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.workspace_add_group_account(uuid,date,jsonb,jsonb,uuid),public.workspace_last_call(uuid,date),
  public.workspace_move_last_call(uuid,uuid,date,jsonb,uuid) to service_role;
notify pgrst,'reload schema';

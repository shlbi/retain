-- The expected actor is a stale-tab guard. Only the session establishes ownership.
create function public.workspace_session_tally(p_token_hash text, p_expected_user uuid, p_day date,
  p_delta jsonb, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid; actor_role text;
begin
  select s.user_id,u.role into actor,actor_role from workspace_private.sessions s
    join workspace_private.users u on u.id=s.user_id
    where s.token_hash=p_token_hash and s.expires_at>statement_timestamp() and s.user_id=p_expected_user;
  if not found then return null; end if;
  if actor_role not in ('agent','admin') then raise exception 'FORBIDDEN: Only personal trackers can submit tallies.'; end if;
  return public.workspace_tally(actor,p_day,p_delta,p_request_id);
end;
$$;

create function public.workspace_record_batch(p_day date,p_requests bigint,p_errors bigint,p_total_ms bigint)
returns void language sql security definer set search_path='' as $$
  insert into workspace_private.request_days as d(day,requests,errors,total_ms)
    select p_day,p_requests,p_errors,p_total_ms where p_requests>0 and p_errors between 0 and p_requests and p_total_ms>=0
    on conflict(day) do update set requests=d.requests+excluded.requests,
    errors=d.errors+excluded.errors,total_ms=d.total_ms+excluded.total_ms;
$$;
revoke all on function public.workspace_session_tally(text,uuid,date,jsonb,uuid),
  public.workspace_record_batch(date,bigint,bigint,bigint) from public,anon,authenticated;
grant execute on function public.workspace_session_tally(text,uuid,date,jsonb,uuid),
  public.workspace_record_batch(date,bigint,bigint,bigint) to service_role;
notify pgrst,'reload schema';

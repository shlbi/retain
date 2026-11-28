-- Snapshots are private. Every response is projected for the authenticated viewer.
create table workspace_private.team_board_frames (
  team_id uuid not null references workspace_private.teams(id) on delete cascade,
  game_id uuid primary key references workspace_private.bingo_games(id) on delete cascade,
  frame_id uuid not null default gen_random_uuid(),
  second bigint not null,
  phase text not null,
  board jsonb not null
);
create index team_frames_roster on workspace_private.team_board_frames(team_id);
alter table workspace_private.team_board_frames enable row level security;
revoke all on workspace_private.team_board_frames from public,anon,authenticated,service_role;

-- Serialize roster changes with builders to purge snapshots on transfer or deletion.
create function workspace_private.clear_team_frame() returns trigger
language plpgsql security definer set search_path='' as $$
declare team uuid; owners uuid[] := '{}';
begin
  if tg_op <> 'INSERT' then owners:=array[old.supervisor_id,old.id]; end if;
  if tg_op <> 'DELETE' then owners:=owners || array[new.supervisor_id,new.id]; end if;
  for team in select id from workspace_private.teams where supervisor_id=any(owners) order by id loop
    perform pg_advisory_xact_lock(hashtextextended(team::text,61));
    delete from workspace_private.team_board_frames where team_id=team;
  end loop;
  return null;
end;
$$;
create trigger roster_frame_change after insert or delete or update of username,supervisor_id,role on workspace_private.users
for each row execute function workspace_private.clear_team_frame();

create function workspace_private.bingo_board(p_user_id uuid,p_game_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role text;
  v_team uuid;
  v_game workspace_private.bingo_games%rowtype;
  v_at timestamptz := statement_timestamp();
  v_status text;
  v_board jsonb;
  v_empty constant jsonb := '{"game":null,"leaders":[],"me":null,"members":[]}';
begin
  select role,case when role='supervisor' then id else supervisor_id end into v_role,v_team
    from workspace_private.users where id=p_user_id;
  if not found then raise exception 'FORBIDDEN: Unknown workspace account.'; end if;
  if v_team is null then return v_empty; end if;

  -- Show a running game first, otherwise the next scheduled game or the last result.
  select * into v_game from workspace_private.bingo_games
    where supervisor_id=v_team and (p_game_id is null or id=p_game_id)
    order by case when starts_at<=v_at and ends_at>v_at then 0 when starts_at>v_at then 1 else 2 end,
      case when starts_at>v_at then starts_at end asc, ends_at desc limit 1;
  if not found then return v_empty; end if;
  v_status := case when v_at<v_game.starts_at then 'scheduled' when v_at<v_game.ends_at then 'live' else 'finished' end;

  with players as (
    select u.id,u.username,coalesce(s.stats,'{}') as stats
    from workspace_private.users u left join workspace_private.bingo_scores s
      on s.game_id=v_game.id and s.user_id=u.id
    where u.supervisor_id=v_team and u.role in ('agent','admin')
      and (v_status <> 'finished' or s.user_id is not null)
  ), marks as (
    select p.*, board.completed,workspace_private.bingo_won(board.marks,v_game.pattern) as won
    from players p cross join lateral (
      select count(*) filter(where hit) as completed,array_agg(hit order by ord) as marks from (
        select ord,coalesce((p.stats->>(square->>'metric'))::bigint,0)>=(square->>'target')::int as hit
        from jsonb_array_elements(v_game.squares) with ordinality cell(square,ord)
      ) cells
    ) board
  ), ranked as (
    select *, rank() over(order by won desc, completed desc) as rank,
      row_number() over(order by won desc, completed desc,lower(username),id) as slot from marks
  ), entries as (
    select id,slot,stats,jsonb_build_object('username',username,'rank',rank,'completed',completed,'won',won) as summary from ranked
  )
  select jsonb_build_object(
    'leaders',coalesce(jsonb_agg(summary order by slot) filter(where slot<=3),'[]'),
    'me',(select summary || jsonb_build_object('stats',stats) from entries where id=p_user_id),
    'members',case when v_role='supervisor' then coalesce(jsonb_agg(summary || jsonb_build_object('stats',stats) order by slot),'[]') else '[]' end
  ) into v_board from entries;
  return v_board || jsonb_build_object('game',jsonb_build_object('id',v_game.id,'title',v_game.title,
    'incentive',v_game.incentive,'startsAt',v_game.starts_at,'endsAt',v_game.ends_at,
    'pattern',v_game.pattern,'squares',v_game.squares,'status',v_status));
end;
$$;

create or replace function workspace_private.workspace_game_state(p_user_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select workspace_private.bingo_board(p_user_id,null);
$$;

create function workspace_private.viewer_board(p_user_id uuid,p_game_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select workspace_private.bingo_board(p_user_id,p_game_id) || jsonb_build_object('channel',(
    select 'bingo-' || team.bingo_channel::text from workspace_private.users actor
    join workspace_private.users team on team.id = case when actor.role='supervisor' then actor.id else actor.supervisor_id end
    where actor.id=p_user_id and team.role='supervisor'
      and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null
  ));
$$;

create or replace function public.workspace_game_state(p_user_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select workspace_private.viewer_board(p_user_id,null);
$$;

create function workspace_private.raw_arcade_board(p_user_id uuid,p_game_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare board jsonb; g workspace_private.bingo_games%rowtype; players jsonb;
begin
 board:=workspace_private.viewer_board(p_user_id,p_game_id) || jsonb_build_object('hasLibrary',exists(select 1 from workspace_private.game_access a join workspace_private.users u on u.id=a.supervisor_id where u.role='supervisor' and a.supervisor_id=p_user_id));
 if board->>'game' is null then return board; end if;
 select * into g from workspace_private.bingo_games where id=(board->'game'->>'id')::uuid;
 select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'username',u.username,'seat',s.seat,'stats',coalesce(s.stats,'{}'),
 'finish',s.finish_stats,'ghost',(select prev.finish_stats from workspace_private.bingo_scores prev join workspace_private.bingo_games prevgame on prevgame.id=prev.game_id
 where g.kind='ghost' and prev.user_id=u.id and prevgame.supervisor_id=g.supervisor_id and prevgame.kind='ghost' and prevgame.ends_at<=g.starts_at and prevgame.rules=g.rules and prev.finish_stats is not null order by prevgame.ends_at desc limit 1))
 order by s.seat nulls last,u.id),'[]') into players from workspace_private.users u left join workspace_private.bingo_scores s on s.user_id=u.id and s.game_id=g.id
 where u.supervisor_id=g.supervisor_id and u.role in ('agent','admin');
 return board || jsonb_build_object('kind',g.kind,'rules',g.rules,'world',g.world,'revision',g.revision,'players',players,'secret',g.secret,'host',g.supervisor_id,'bingoWinners',case when g.kind='bingo' then (select coalesce(jsonb_agg(v->'username'),'[]') from jsonb_array_elements(workspace_private.bingo_board(g.supervisor_id,g.id)->'members') v where v->'won'='true') else '[]'::jsonb end);
end; $$;

create or replace function public.workspace_arcade_snapshot(p_user_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select workspace_private.raw_arcade_board(p_user_id,null);
$$;
revoke all on function workspace_private.bingo_board(uuid,uuid),workspace_private.viewer_board(uuid,uuid),
  workspace_private.raw_arcade_board(uuid,uuid) from public,anon,authenticated,service_role;

create function public.workspace_team_frame(p_user_id uuid,p_game_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  host uuid; team uuid; viewer text; game uuid; v_phase text;
  at_time timestamptz := statement_timestamp();
  tick bigint := floor(extract(epoch from at_time));
  frame workspace_private.team_board_frames%rowtype;
  board jsonb; mine jsonb;
begin
  select u.username,t.id,t.supervisor_id into viewer,team,host from workspace_private.users u
    left join workspace_private.teams t on t.supervisor_id=case when u.role='supervisor' then u.id else u.supervisor_id end
    where u.id=p_user_id;
  select g.id,case when g.starts_at>at_time then 'scheduled' when g.ends_at>at_time then 'live' else 'finished' end
    into game,v_phase from workspace_private.bingo_games g where g.supervisor_id=host and (p_game_id is null or (g.id=p_game_id and g.ends_at<=at_time))
    order by case when g.starts_at<=at_time and g.ends_at>at_time then 0 when g.starts_at>at_time then 1 else 2 end,
      case when g.starts_at>at_time then g.starts_at end, g.ends_at desc limit 1;
  if game is null then
    if p_game_id is not null then return '{"game":null}'; end if;
    return public.workspace_arcade_snapshot(p_user_id);
  end if;

  select * into frame from workspace_private.team_board_frames f where f.team_id=team and f.game_id=game
    and (f.phase='finished' or (f.phase=v_phase and f.second>=tick)
      or (v_phase='scheduled' and f.phase='live'));
  if not found then
    perform pg_advisory_xact_lock(hashtextextended(team::text,61));
    -- Membership or leadership can change while a builder waits.
    if not exists(select 1 from workspace_private.users u join workspace_private.teams t on t.id=team
      where u.id=p_user_id and t.supervisor_id=host and host=case when u.role='supervisor' then u.id else u.supervisor_id end)
      then return public.workspace_arcade_snapshot(p_user_id); end if;
    select * into frame from workspace_private.team_board_frames f where f.team_id=team and f.game_id=game
      and (f.phase='finished' or (f.phase=v_phase and f.second>=tick)
      or (v_phase='scheduled' and f.phase='live'));
    if not found then
      -- Drain scoring transactions admitted before the database deadline.
      if v_phase='finished' then perform pg_advisory_xact_lock(hashtextextended(game::text,62)); end if;
      board:=workspace_private.raw_arcade_board(host,game);
      if board->'game'->>'id' is distinct from game::text then return public.workspace_arcade_snapshot(p_user_id); end if;
      insert into workspace_private.team_board_frames(team_id,game_id,second,phase,board)
        values(team,game,tick,v_phase,board)
        on conflict(game_id) do update set team_id=excluded.team_id,second=excluded.second,
          phase=excluded.phase,frame_id=excluded.frame_id,board=excluded.board returning * into frame;
    end if;
  end if;
  select value into mine from jsonb_array_elements(frame.board->'members') where value->>'username'=viewer;
  return frame.board || jsonb_build_object('frameId',frame.frame_id,'me',mine,
    'members',case when p_user_id=host then frame.board->'members' else '[]'::jsonb end,
    'hasLibrary',p_user_id=host and exists(select 1 from workspace_private.game_access where supervisor_id=host));
end;
$$;
revoke all on function workspace_private.clear_team_frame(),public.workspace_team_frame(uuid,uuid) from public,anon,authenticated;
grant execute on function public.workspace_team_frame(uuid,uuid) to service_role;

create or replace function public.workspace_tally(p_user_id uuid,p_day date,p_delta jsonb,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_at timestamptz;
  v_game uuid;
  v_retry boolean;
  v_result jsonb;
begin
  perform workspace_private.lock_user(p_user_id);
  v_at := clock_timestamp();
  if p_day = (v_at at time zone 'America/New_York')::date then
    select g.id into v_game from workspace_private.users u
    join workspace_private.bingo_games g on g.supervisor_id=u.supervisor_id
    where u.id=p_user_id and u.role in ('agent','admin') and g.starts_at<=v_at and v_at<g.ends_at;
  end if;
  if v_game is not null then
    perform pg_advisory_xact_lock_shared(hashtextextended(v_game::text,62));
    if not exists(select 1 from workspace_private.bingo_games where id=v_game and ends_at>clock_timestamp()) then
      v_game:=null;
    end if;
    select exists(select 1 from workspace_private.tally_receipts where user_id=p_user_id
      and retry_key=sha256(uuid_send(p_request_id))) into v_retry;
  end if;

  v_result := workspace_private.workspace_tally(p_user_id,p_day,p_delta,p_request_id);
  if v_game is not null and not v_retry then
    insert into workspace_private.bingo_scores as player(game_id,user_id,stats)
    values(v_game,p_user_id,workspace_private.bingo_delta(p_delta))
    on conflict(game_id,user_id) do update set stats=(
      select jsonb_object_agg(key,total) from (
        select key,sum(value::bigint) as total from (
          select * from jsonb_each_text(player.stats)
          union all select * from jsonb_each_text(excluded.stats)
        ) entries group by key
      ) sums
    );
  end if;
  return v_result;
end;
$$;

create or replace function public.workspace_arcade_move(p_user_id uuid,p_id uuid,p_revision bigint,p_world jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock_shared(hashtextextended(p_id::text,62));
 update workspace_private.bingo_games g set world=p_world,revision=revision+1 where id=p_id and revision=p_revision and starts_at<=clock_timestamp() and ends_at>clock_timestamp()
 and exists(select 1 from workspace_private.users u where u.id=p_user_id and u.supervisor_id=g.supervisor_id and u.role in ('agent','admin'));
 return found;
end; $$;

alter table workspace_private.bingo_games add column signal_second bigint, add column signal_topic text;

create or replace function workspace_private.notify_bingo_board() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid;
  v_topic text;
  v_game uuid;
  v_tick bigint := floor(extract(epoch from clock_timestamp()));
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then return new; end if;
  if tg_table_name='bingo_games' then
    v_game:=new.id; v_team := new.supervisor_id;
  else
    v_game:=new.game_id;
    select supervisor_id into v_team from workspace_private.bingo_games where id=new.game_id;
  end if;
  -- Serializes the topic lookup with membership revocation. No new event after
  -- a revocation can be addressed to the old channel. In-flight older events
  -- carry no data and the API enforces current roster membership on every read.
  select 'bingo-' || bingo_channel::text into v_topic from workspace_private.users
    where id=v_team and role='supervisor' for share;
  if v_topic is not null then
    update workspace_private.bingo_games set signal_second=v_tick,signal_topic=v_topic
      where id=v_game and (signal_second is null or signal_second < v_tick or signal_topic is distinct from v_topic);
    if not found then return new; end if;
    begin
      perform realtime.send('{}'::jsonb,'refresh',v_topic,false);
    exception when others then
      -- Realtime is an optimization. The tally transaction still commits if the
      -- notification service is unavailable; clients recover via the regular API.
      raise warning 'Bingo refresh delivery was unavailable.';
    end;
  end if;
  return new;
end;
$$;

notify pgrst,'reload schema';

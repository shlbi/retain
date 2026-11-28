// Isolated burst against a new loopback PostgreSQL instance. No production URL or credentials are accepted.
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHandler } from '../../server/workspace-handler.js';
import { newSession } from '../../server/auth.js';
import { tallyForCall } from '../../dist/tally.js';
import { createGameUpdates } from '../../dist/games-realtime.js';
import { dayKey } from '../../dist/model.js';

const count = Number(process.argv[2] ?? 10000);
const live = process.argv[3] === 'live';
if (!Number.isInteger(count) || count < 1 || count > 10000) throw Error('Choose 1–10,000 agents.');
const dir = await mkdtemp(join(tmpdir(), 'retain-burst-'));
const port = randomInt(22000, 50000);
const connection = {host:'127.0.0.1', port, user:'postgres', password:randomUUID(), database:'postgres'};
const db = new EmbeddedPostgres({
  databaseDir: join(dir,'data'), port, password:connection.password, user:connection.user,
  authMethod:'scram-sha-256', persistent:true, autoRehydrateSymlinks:true,
  onLog:message => {if (process.env.BENCH_DEBUG) console.error(message);},
  postgresFlags:['-h','127.0.0.1','-c','unix_socket_directories=']
});
const pool = new pg.Pool({...connection, max:32});
pool.on('error', error => console.error('Idle PostgreSQL connection closed',error.code));
const background = new Set();
function defer(promise) {
  background.add(promise);
  promise.finally(()=>background.delete(promise));
}
const calls = {};
async function rpc(name,args) {
  const keys = Object.keys(args);
  if (![name,...keys].every(k=>/^[a-z][a-z0-9_]*$/.test(k))) throw Error('Unexpected routine or parameter');
  calls[name] = (calls[name] ?? 0) + 1;
  const params = keys.map((key,i)=>key+' => $'+(i+1)).join(',');
  const result = await pool.query('select public.'+name+'('+params+') as data',Object.values(args));
  return result.rows[0].data;
}
const handler = createHandler({database:{rpc},env:{APP_ORIGIN:'http://localhost'},defer});
const agents = Array.from({length:count},(_,i)=>({id:randomUUID(),name:'a'+i,session:newSession(),token:randomUUID()}));
const hosts = Array.from({length:Math.ceil(count/20)},(_,i)=>({id:randomUUID(),name:'s'+i,session:newSession()}));
const day = dayKey();
const delta = tallyForCall({before:['internet'],kept:['internet'],mobileOrders:[2]});

function invoke(user,body) {
  const headers = {host:'localhost',origin:'http://localhost','content-type':'application/json',
    cookie:'workspace_session='+user.session.token,'x-workspace-user':user.id};
  const req = {method:body?'POST':'GET',url:body?'/api/workspace':'/api/workspace?action=arcadeState',headers,body};
  return new Promise((resolve,reject)=>{
    const res = {setHeader(){},end(text){
      const data = JSON.parse(text);
      if (this.statusCode!==200) reject(Error(this.statusCode+' '+data?.error?.code));
      else resolve(data);
    }};
    handler(req,res).catch(reject);
  });
}
const save = agent => invoke(agent,{action:'tally',day,delta,requestId:agent.token});
let listener, updates, observed, observerError, pulses=0;
try {
  await db.initialise();
  await db.start();
  await pool.query('create role anon; create role authenticated; create role service_role;');
  const migrations = new URL('../../supabase/migrations/',import.meta.url);
  for (const name of (await readdir(migrations)).filter(n=>n.endsWith('.sql')).sort())
    await pool.query(await readFile(new URL(name,migrations),'utf8'));
  for (const [users,role] of [[hosts,'supervisor'],[agents,'agent']]) {
    const rows = users.map((u,i)=>({id:u.id,name:u.name,hash:u.session.hash,leader:role==='agent'?hosts[Math.floor(i/20)].id:null}));
    await pool.query("insert into workspace_private.users(id,username,username_key,password_hash,role,supervisor_id) select id,name,name,'fixture',$2,leader from jsonb_to_recordset($1) x(id uuid,name text,leader uuid)",[JSON.stringify(rows),role]);
    await pool.query("insert into workspace_private.sessions(user_id,token_hash,expires_at) select id,hash,now()+interval '1 hour' from jsonb_to_recordset($1) x(id uuid,hash text)",[JSON.stringify(rows)]);
  }
  if (live) {
    const squares = Array.from({length:9},()=>({metric:'calls',target:1}));
    await pool.query("insert into workspace_private.bingo_games(supervisor_id,title,incentive,starts_at,ends_at,pattern,squares) select id,'Burst','',now()-interval '1 minute',now()+interval '15 minutes','line',$1 from workspace_private.users where role='supervisor'",[JSON.stringify(squares)]);
    // Route empty invalidations through the real client coalescer and a separate participant's read.
    await pool.query("create schema realtime; create function realtime.send(jsonb,text,text,boolean) returns void language sql as 'select pg_notify(''bench_board'', $3)'");
    listener = new pg.Client(connection);
    await listener.connect();
    await listener.query('listen bench_board');
    const spectator = agents[1] ?? hosts[0];
    const topic = (await pool.query("select 'bingo-'||bingo_channel topic from workspace_private.users where id=$1",[hosts[0].id])).rows[0].topic;
    let socket;
    class LocalSocket {
      constructor(){socket=this;}
      send(){}
      close(){}
    }
    updates = createGameUpdates(async()=>{
      try {
        const board = await invoke(spectator);
        if (!observed && board.winners?.includes(agents[0].name)) observed=performance.now();
      } catch (error) {observerError=error;}
    },LocalSocket);
    updates.sync({url:'wss://local.supabase.co/realtime/v1/websocket',publishableKey:'sb_publishable_fixture',topic});
    socket.onopen();
    socket.onmessage({data:JSON.stringify({topic:'realtime:'+topic,event:'phx_reply',ref:'1',payload:{status:'ok'}})});
    listener.on('notification',message=>{
      pulses++;
      if (message.payload===topic) socket.onmessage({data:JSON.stringify({
        topic:'realtime:'+topic,event:'broadcast',payload:{event:'refresh'}
      })});
    });
    await sleep(1250);
    await invoke(spectator);
  }
  const start = performance.now();
  let firstAck;
  const pending = agents.map(async(agent,i)=>{
    await save(agent);
    const now=performance.now();
    if(i===0) firstAck=now;
    return now-start;
  });
  const dispatchMs = Math.round(performance.now()-start);
  const durations = (await Promise.all(pending)).sort((a,b)=>a-b);
  if (live) {
    const deadline=performance.now()+10000;
    while (!observed && performance.now()<deadline) await sleep(50);
  }
  if (observerError) throw observerError;
  const retries=agents.filter((_,i)=>i%100===0);
  await Promise.all(retries.map(save));
  await Promise.all([...background]);
  const query=async sql=>(await pool.query(sql)).rows[0];
  const totals=await query('select sum(calls)::int calls,sum(mobile_orders)::int orders,sum(mobile_lines)::int lines from workspace_private.tally_days');
  const {receipts}=await query('select count(*)::int receipts from workspace_private.tally_receipts');
  const {credits}=await query("select coalesce(sum((stats->>'calls')::int),0)::int credits from workspace_private.bingo_scores");
  const p=q=>Math.round(durations[Math.ceil(count*q)-1]);
  const ok=totals.calls===count && totals.orders===count && totals.lines===count*2 && receipts===count && credits===(live?count:0) && (!live || Boolean(observed));
  console.log(JSON.stringify({agents:count,live,pool:32,dispatchMs,p50:p(.5),p95:p(.95),p99:p(.99),last:p(1),retryCount:retries.length,totals,receipts,credits,pulses,observedAfterStartMs:live?Math.round(observed-start):null,firstAgentAckMs:live?Math.round(firstAck-start):null,rpcs:calls,ok}));
  if (!ok) throw Error('Counts or observer visibility failed verification.');
  if (live && process.argv.includes('--check-cutoff')) {
    const actor=agents[0];
    const {rows:[game]}=await pool.query("update workspace_private.bingo_games set ends_at=clock_timestamp()+interval '1 second' where supervisor_id=$1 returning id",[hosts[0].id]);
    const writer=await pool.connect();
    try {
      await writer.query('begin');
      await writer.query('select public.workspace_session_tally($1,$2,$3,$4,$5)',[actor.session.hash,actor.id,day,delta,randomUUID()]);
      await sleep(1050);
      let published=false;
      const final=rpc('workspace_team_frame',{p_user_id:hosts[0].id,p_game_id:game.id}).then(frame=>{published=true;return frame;});
      await sleep(80);
      if(published) throw Error('The final board was published before an admitted tally committed.');
      await writer.query('commit');
      const frame=await final;
      if(frame.game.status!=='finished' || frame.members.find(m=>m.username===actor.name)?.stats.calls!==2)
        throw Error('The final board missed the accepted tally.');
      await save({...actor,token:randomUUID()});
      const later=await rpc('workspace_team_frame',{p_user_id:actor.id,p_game_id:game.id});
      if(later.frameId!==frame.frameId || later.me.stats.calls!==2) throw Error('Late tally changed the final result.');
      console.error('Verified that finalization waits for admitted writes and excludes later scores.');
    } finally {await writer.query('rollback');writer.release();}
  }
} finally {
  updates?.close();
  if (listener) await listener.end();
  await pool.end();
  await db.stop();
  await rm(dir,{recursive:true,force:true});
}

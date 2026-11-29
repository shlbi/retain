import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { tallyForCall } from '../dist/tally.js';
import { correctionChanges } from '../dist/call-correction.js';

test('personal log shortcuts increment exact groups and move the whole last submission once', async () => {
  const db = new PGlite();
  const rpc = async (name,...args) => (await db.query('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as result',
    args.map(a => a && typeof a === 'object' ? JSON.stringify(a) : a))).rows[0].result;
  const day = '2025-11-06', earlier = '2025-11-02', third = '2025-11-01';
  const internet = {before:['internet'],kept:['internet'],added:[]};
  const bundle = {before:['internet','tv'],kept:['internet','tv'],added:[]};
  const one = tallyForCall(internet), sale = tallyForCall({accounts:[internet,bundle],mobileOrders:[4,2]});
  const {count,...tags} = one.groups[0];
  try {
    await db.exec('create role anon; create role authenticated; create role service_role');
    const dir = new URL('../supabase/migrations/',import.meta.url);
    const files = (await readdir(dir)).filter(s=>s.endsWith('.sql')).sort();
    const migrate = async file => db.exec('begin;\n'+await readFile(new URL(file,dir),'utf8')+'\ncommit;');
    for (const file of files.filter(f=>!f.endsWith('_call_log_shortcuts.sql'))) await migrate(file);
    const {rows:[agent,other,supervisor]} = await db.query(`insert into workspace_private.users(username,username_key,password_hash,role)
      values ('a','a','synthetic','agent'),('b','b','synthetic','agent'),('s','s','synthetic','supervisor') returning id`);
    const log = (actor,date,data,id=randomUUID()) => rpc('workspace_tally',actor.id,date,data,id);
    const latest = (actor=agent,date=null) => rpc('workspace_last_call',actor.id,date);
    const days = async (actor=agent) => (await rpc('workspace_tally_state',actor.id)).days;
    const add = (group,partner=null,id=randomUUID(),actor=agent,date=earlier) =>
      rpc('workspace_add_group_account',actor.id,date,group,partner,id);
    await log(agent,day,one);
    await log(agent,day,one);
    await log(other,day,one);
    await migrate(files.find(f=>f.endsWith('_call_log_shortcuts.sql')));
    await db.exec('set role service_role');
    assert.equal(await latest(),null);
    assert.equal((await latest(other)).day,day);
    assert.equal(await latest(supervisor),null);
    const firstToken = randomUUID();
    await log(agent,day,one,firstToken);
    await log(agent,earlier,sale);
    const original = await latest();
    assert.deepEqual(Object.keys(original).sort(),['day','revision']);
    assert.equal(original.day,earlier);
    await log(agent,day,one,firstToken);
    assert.deepEqual(await latest(),original);
    const token = randomUUID();
    await add(tags,null,token);
    await add(tags,null,token);
    await assert.rejects(add(tags,null,randomUUID(),other),/CONFLICT/);
    await assert.rejects(add(tags,null,randomUUID(),supervisor),/FORBIDDEN/);
    const snapshot = await latest(agent,day);
    assert.notEqual(snapshot.revision,original.revision);
    assert.deepEqual(snapshot.delta.groups.map(g=>[g.before.length,g.count]).sort(),[[1,2],[2,1]]);
    assert.deepEqual((await days(other)).map(d=>d.groups[0].count),[1]);
    assert.equal(snapshot.source.calls,1);
    assert.equal(snapshot.source.mobileOrders,2);
    assert.equal(snapshot.source.mobileLines,6);
    const id = randomUUID();
    const changes = correctionChanges({source:snapshot.source,destinationDay:day,destination:snapshot.destination,
      original:snapshot.delta,revised:snapshot.delta,requestId:id});
    const move = revision => rpc('workspace_move_last_call',agent.id,revision,day,changes,id);
    await assert.rejects(move(original.revision),/CONFLICT/);
    await move(snapshot.revision);
    await move(snapshot.revision);
    const [merged] = await days();
    assert.equal((await days()).length,1);
    assert.deepEqual([merged.day,merged.calls,merged.mobileOrders,merged.mobileLines],[day,4,2,6]);
    assert.deepEqual(merged.groups.map(g=>[g.before.length,g.count]).sort(),[[1,5],[2,1]]);
    assert.equal((await latest()).day,day);
    const washed = tallyForCall({accounts:[internet,{...internet,kept:[]}]});
    await log(agent,third,washed);
    await assert.rejects(move(snapshot.revision),/CONFLICT/);
    const washTags = washed.groups.map(({count,...t})=>t);
    await assert.rejects(add(washTags[0],null,randomUUID(),agent,third),/VALIDATION/);
    await add(washTags[0],washTags[1],randomUUID(),agent,third);
    const wash = await latest(agent,day);
    assert.deepEqual(wash.delta.groups.map(g=>g.count),[2,2]);
    await rpc('workspace_correct_call',agent.id,correctionChanges({source:wash.source,destinationDay:third,destination:null,
      original:wash.delta,revised:one,requestId:id}),randomUUID());
    assert.equal(await latest(),null);
    await db.exec('reset role; set role authenticated');
    await assert.rejects(latest(),/permission denied/);
    await assert.rejects(add(tags),/permission denied/);
  } finally { await db.close(); }
});

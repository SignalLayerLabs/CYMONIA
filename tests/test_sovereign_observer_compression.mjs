import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteStorage,wake} from './helpers/sovereign-sqlite.mjs';

test('gzip Observer transport preserves the same complete canonical response as plain JSON',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage);
  const gzip=await instance.fetch(new Request('https://internal/world/state',{headers:{'accept-encoding':'gzip, br'}}));
  assert.equal(gzip.headers.get('content-encoding'),'gzip');
  assert.match(gzip.headers.get('vary'),/accept-encoding/i);
  const decoded=await new Response(gzip.body.pipeThrough(new DecompressionStream('gzip'))).json();
  const plain=await instance.fetch(new Request('https://internal/world/state',{headers:{'accept-encoding':'identity'}}));
  assert.equal(plain.headers.get('content-encoding'),null);
  assert.deepEqual(await plain.json(),decoded);
  assert.equal(decoded.ok,true);assert.equal(decoded.world.worldId,instance.world.worldId);
  assert.equal(decoded.world.citizens.length,instance.world.citizens.length);
});
test('an Observer rejecting gzip still receives ordinary JSON',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage);
  const r=await instance.fetch(new Request('https://internal/world/state',{headers:{'accept-encoding':'gzip;q=0, identity'}}));
  assert.equal(r.headers.get('content-encoding'),null);
  assert.equal((await r.json()).ok,true);
});

test('a mature Observer response leaves the simulation in one gzip buffer and revalidates only the committed snapshot',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage);
  const {randomBytes}=await import('node:crypto');
  instance.world.citizens[0].selfName=randomBytes(125000).toString('hex');
  await instance.persist({forceSeal:true});
  const read=tag=>instance.fetch(new Request('https://internal/world/state',{
    headers:{'accept-encoding':'gzip',...(tag?{'if-none-match':tag}:{})}
  }));
  const first=await read(),reader=first.body.getReader();
  const chunk=await reader.read();
  assert.ok(chunk.value.byteLength>100000,'the response must not wait on dozens of simulation callbacks');
  assert.equal((await reader.read()).done,true);
  const tag=first.headers.get('etag');
  assert.ok(tag);
  instance.world.clock.worldMinute+=30;
  const unchanged=await read(tag);
  assert.equal(unchanged.status,304);
  assert.equal(unchanged.body,null);
  await instance.persist({forceSeal:true});
  const next=await read(tag);
  assert.equal(next.status,200);
  assert.notEqual(next.headers.get('etag'),tag);
  const data=await new Response(next.body.pipeThrough(new DecompressionStream('gzip'))).json();
  assert.equal(data.world.clock.worldMinute,instance.world.clock.worldMinute);
});

test('the first scene is a small projection of the committed view and cold starts can fall back to the full view',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage);
  const c=instance.world.citizens[0];
  const held=Array.from({length:500},(_,i)=>({id:'bag-'+i,kind:'bundle',holderId:c.id,quantity:1,material:'food',position:c.position}));
  instance.world.objects.push(...held,{...held[0],id:'floor',holderId:null});
  await instance.persist({forceSeal:true});
  const read=async(server,path)=>{
    const response=await server.fetch(new Request('https://internal/world/'+path,{headers:{'accept-encoding':'gzip'}}));
    assert.equal(response.status,200);
    return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json();
  };
  const full=await read(instance,'state');
  c.position.x+=1;
  const first=await read(instance,'scene');
  assert.equal(first.projection,'scene');
  assert.deepEqual(first.world.clock,full.world.clock);
  assert.equal(first.world.ledgerHead,full.world.ledgerHead);
  assert.deepEqual(first.world.citizens.map(c=>[c.id,c.position,c.currentAction]),full.world.citizens.map(c=>[c.id,c.position,c.currentAction]));
  assert.equal(first.world.citizens[0].procedures,undefined);
  assert.ok(first.world.objects.some(o=>o.id==='floor'));
  assert.ok(first.world.objects.filter(o=>o.holderId===c.id).length<=2);
  assert.ok(JSON.stringify(first).length<JSON.stringify(full).length/2);
  const {instance:restored}=await wake(storage);
  assert.deepEqual(await read(restored,'scene'),full);
});

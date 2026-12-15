import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {encodeWorldSnapshotParts,decodeWorldSnapshot,compressedSnapshotByteStream} from '../worker/src/persistence.js';
import {sqliteStorage,wake} from './helpers/sovereign-sqlite.mjs';
import {remembersEntity} from '../world/epistemics.js';
import {CompactStringIndex} from '../world/compact-string-index.js';

test('binary gzip parts preserve exact private bytes and seals while avoiding base64 row overhead',async()=>{
  const world={version:2,worldId:'binary-world',clock:{worldMinute:8},citizens:[{id:'private',note:randomBytes(8000).toString('base64')+'🌍\uD800'}],ledger:[]};
  const old=await encodeWorldSnapshotParts(world,{maxCodeUnits:1024});
  const next=await encodeWorldSnapshotParts(world,{maxCodeUnits:1024,binaryParts:true,sealDue:true});
  assert.ok(next.parts.every(p=>p instanceof Uint8Array&&p.byteLength<=1024));
  assert.ok(next.parts.reduce((n,p)=>n+p.byteLength,0)<old.parts.join('').length*.76);
  assert.deepEqual(await decodeWorldSnapshot(next.parts),world);
  assert.equal(next.stateSha256,createHash('sha256').update(JSON.stringify(world)).digest('hex'));
  function* fragmented(){for(const p of next.parts)for(let i=0;i<p.length;i+=7)yield p.slice(i,i+7).buffer;}
  assert.deepEqual(await decodeWorldSnapshot(fragmented()),world);
});

test('binary stream cancellation releases a lazy SQLite iterator and mixed/truncated parts remain fatal',async()=>{
  const world={clock:{worldMinute:1},citizens:[{id:'private',data:randomBytes(12000).toString('base64')}],ledger:[]};
  const encoded=await encodeWorldSnapshotParts(world,{maxCodeUnits:1024,binaryParts:true});let returned=false;
  function* parts(){try{yield* encoded.parts;}finally{returned=true;}}
  const {stream}=compressedSnapshotByteStream(parts()),reader=stream.getReader();await reader.read();await reader.cancel();
  assert.equal(returned,true);
  await assert.rejects(decodeWorldSnapshot([encoded.parts[0],'invalid']),/snapshot|gzip|compressed|chunk/i);
  await assert.rejects(decodeWorldSnapshot(encoded.parts.slice(0,-1)));
});

test('canonical SQLite staging uses bounded binary rows and restores an exact private value',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());const {instance}=await wake(storage);
  instance.world.runtime.binaryProbe=randomBytes(5*1024*1024).toString('base64');
  // This assertion covers canonical staging. Bin-GC cursor writes have their
  // separate accounting tests and are not part of result.rowWrites.
  instance.collectKnowledgeBins=()=>{};
  const before=instance.readPersistenceBudget().rowsWritten,result=await instance.persist({forceSeal:true});
  const base=result.generation==='slot-b'?1000000:0;
  const rows=storage.sql.exec('SELECT state_part FROM world_state_chunks_v2 WHERE id>=? AND id<? ORDER BY id',base,base+result.chunkCount);
  assert.ok(rows.length>=3);assert.ok(rows.every(r=>r.state_part instanceof Uint8Array&&r.state_part.byteLength<=1900*1024&&r.state_part.byteLength<2000000));
  assert.equal(instance.readPersistenceBudget().rowsWritten-before,result.rowWrites);
  const {instance:r}=await wake(storage);assert.equal(r.world.runtime.binaryProbe,instance.world.runtime.binaryProbe);
});

test('canonical encoding releases disposable read caches after durable bin staging without discarding private evidence',async t=>{
  const {knowledgeStorage}=await import('../world/knowledge-storage.js');
  const storage=sqliteStorage();t.after(()=>storage.db.close());const {instance}=await wake(storage);
  instance.world.citizens[0].knowledge=Array.from({length:3000},(_,i)=>({concept:`cache-proof:${i}`,active:true,confidence:.8,provenance:[{kind:'observation',eventId:`original:${i}`}]}));
  await instance.persist({forceSeal:true});
  const first=instance.world.citizens[0].knowledge[0];assert.equal(first.provenance[0].eventId,'original:0');
  assert.ok(instance.knowledgeArchive.binCacheBytes>0);
  const store=knowledgeStorage(instance.world.citizens[0].knowledge);
  assert.ok(store.conceptMembership);
  instance.lastSnapshotChunkCount=31;
  await instance.persist({forceSeal:true});
  assert.equal(instance.knowledgeArchive.binCacheBytes,0);
  assert.equal(instance.knowledgeArchive.cachedCodeUnits,0);
  assert.equal(instance.knowledgeArchive.serializedCodeUnits,0);
  assert.equal(store.conceptMembership,null);
  assert.ok(store.has('cache-proof:2999'),'concept lookup is reconstructed from the durable columns');
  assert.equal(instance.world.citizens[0].knowledge[2999].provenance[0].eventId,'original:2999');
  const {instance:r}=await wake(storage);assert.equal(r.world.citizens[0].knowledge[0].provenance[0].eventId,'original:0');
  assert.equal(r.world.citizens[0].knowledge[2999].provenance[0].eventId,'original:2999');
});

test('a mature checkpoint clears the derived entity index and keeps all known entities',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),citizen=instance.world.citizens[0];
  citizen.knownEntityIds.push('shared-observed-entity');
  let usedIndex;
  const has=CompactStringIndex.prototype.has;
  t.mock.method(CompactStringIndex.prototype,'has',function(key){usedIndex=this;return has.call(this,key);});
  assert.ok(remembersEntity(citizen,'shared-observed-entity'));
  const previousIndex=usedIndex;
  instance.lastSnapshotChunkCount=20;
  await instance.persist();
  assert.ok(remembersEntity(citizen,'shared-observed-entity'));
  assert.notEqual(usedIndex,previousIndex);
  const {instance:restored}=await wake(storage);
  assert.ok(remembersEntity(restored.world.citizens[0],'shared-observed-entity'));
});

test('large scalar index columns keep identical wire bytes with bounded serializer work',async t=>{
  const world={clock:{worldMinute:13},citizens:[],ledger:[],
    indices:Array.from({length:5000},(_,i)=>i),
    mixed:[...Array(255).fill('è'),undefined,NaN,Infinity,-0,,['\uD800'],{text:'a'.repeat(80000)},null],
    longStrings:['x'.repeat(10000),'y'.repeat(10000),'z'.repeat(20000),'tail']};
  const native=JSON.stringify,expected=native(world);
  let scalarCalls=0,largestBatch=0,largestStringBatch=0;
  t.mock.method(JSON,'stringify',function(value,...args){
    if(typeof value==='number')scalarCalls++;
    if(Array.isArray(value)){
      largestBatch=Math.max(largestBatch,value.length);
      const units=value.reduce((sum,item)=>sum+(typeof item==='string'?item.length:0),0);
      largestStringBatch=Math.max(largestStringBatch,units);
    }
    return native.call(this,value,...args);
  });
  const saved=await encodeWorldSnapshotParts(world,{binaryParts:true,sealDue:true});
  assert.equal(saved.stateSha256,createHash('sha256').update(expected).digest('hex'));
  assert.deepEqual(await decodeWorldSnapshot(saved.parts),JSON.parse(expected));
  assert.ok(scalarCalls<32,`expected batched native serialization, saw ${scalarCalls} scalar calls`);
  assert.ok(largestBatch>1&&largestBatch<=256);
  assert.ok(largestStringBatch>=10000&&largestStringBatch<=16384);
});

test('binary checkpoint output pauses until a staged part is released',async()=>{
  const world={clock:{worldMinute:7},citizens:[],ledger:[],payload:randomBytes(48*1024).toString('base64')};
  let entered,release;
  const first=new Promise(resolve=>{entered=resolve;});
  const barrier=new Promise(resolve=>{release=resolve;});
  const parts=[];
  const saving=encodeWorldSnapshotParts(world,{binaryParts:true,maxCodeUnits:1024,onPart:part=>{
    parts.push(part);
    if(parts.length===1){entered();return barrier;}
  }});
  await first;
  await new Promise(resolve=>setImmediate(resolve));
  const emittedWhileBlocked=parts.length;
  release();
  await saving;
  assert.equal(emittedWhileBlocked,1,'encoding cannot queue new output while SQLite is flushing');
  assert.ok(parts.length>2);
  assert.deepEqual(await decodeWorldSnapshot(parts),world);
});

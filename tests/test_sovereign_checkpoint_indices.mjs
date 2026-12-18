import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {KnowledgeArchive,knowledgeColumnBatch} from '../worker/src/knowledge-archive.js';
import {encodeWorldSnapshotParts,decodeSnapshot,decodeWorldSnapshot} from '../worker/src/persistence.js';
import {sqliteStorage,wake} from './helpers/sovereign-sqlite.mjs';
import {remembersEntity} from '../world/epistemics.js';
import {knowledgeStorage} from '../world/knowledge-storage.js';

const mode='shared-indices-v1';
test('immutable index bases survive slot changes, edits, new records and cold recovery',async t=>{
  const {storage,instance}=await fixture(t,{count:4300,citizens:2});
  const [first,other]=instance.world.citizens;
  const base=knowledgeStorage(first.knowledge).base;
  assert.ok(base?.id);
  first.knowledge[17].active=false;
  first.knowledge[37].concept='changed';
  first.knowledge.push({concept:'new',active:true,confidence:.9,provenance:[{kind:'observation',eventId:'new-proof'}]});
  first.knownEntityIds.push('only-first');
  other.knownEntityIds[35]='only-other';
  await instance.persist({forceSeal:true});
  assert.equal(knowledgeStorage(first.knowledge).base.id,base.id);
  const {instance:second}=await wake(storage);
  const [reloaded,peer]=second.world.citizens;
  assert.equal(reloaded.knowledge[17].active,false);
  assert.equal(reloaded.knowledge[37].concept,'changed');
  assert.equal(reloaded.knowledge.at(-1).provenance[0].eventId,'new-proof');
  assert.equal(reloaded.knownEntityIds.at(-1),'only-first');
  assert.equal(peer.knownEntityIds[35],'only-other');
  assert.equal(remembersEntity(peer,'only-first'),false);
  reloaded.knowledge[37].confidence=.3;
  await second.persist({forceSeal:true});
  const third=(await wake(storage)).instance;
  assert.equal(third.world.citizens[0].knowledge[37].confidence,.3);
  assert.equal(third.world.citizens[0].knowledge.length,4301);
  assert.equal(knowledgeStorage(third.world.citizens[0].knowledge).base.id,base.id);
  storage.sql.exec('DELETE FROM knowledge_bins WHERE id=?',base.id);
  await assert.rejects(wake(storage),/sovereign_world_snapshot_unavailable_below_clock_guard/);
});

test('inactive archived columns stay off heap during normal projections and remain editable after recovery',async t=>{
  const {storage,instance}=await fixture(t,{count:4300,citizens:2});
  const original=instance.world.citizens[0];
  original.alive=false;
  const concept=original.knowledge[1].concept,id=original.knownEntityIds[1];
  await instance.persist({forceSeal:true});
  const second=(await wake(storage)).instance;
  const citizen=second.world.citizens[0],store=knowledgeStorage(citizen.knowledge);
  assert.equal(store.concepts.codes,null);
  assert.equal(store.entities.codes,null);
  assert.deepEqual(citizen.knownEntityIds.slice(-64),original.knownEntityIds.slice(-64));
  assert.equal(store.recentSnapshots(28).length,28);
  await second.persist({forceSeal:true});
  assert.equal(store.concepts.codes,null);
  assert.equal(store.entities.codes,null);
  assert.equal(citizen.knowledge[1].concept,concept);
  assert.equal(store.forEntity(id)[0].concept,concept);
  assert.equal(citizen.knownEntityIds.includes(id),true);
  citizen.knownEntityIds[1]='replacement';
  citizen.knowledge[1].concept='new-concept';
  citizen.alive=true;
  await second.persist({forceSeal:true});
  const restored=(await wake(storage)).instance.world.citizens[0];
  assert.equal(restored.knowledge[1].concept,'new-concept');
  assert.equal(restored.knownEntityIds[1],'replacement');
  assert.equal(restored.knowledge[1].provenance[0].eventId,'private:0:1');
});

test('a compact page directory reuses the saved Observer window and reconstructs exact export boundaries',async t=>{
  const {storage,instance}=await fixture(t,{count:4300,citizens:1});
  const citizen=instance.world.citizens[0];
  const special=JSON.stringify({samples:['🏕',',[]','"','\\'],nested:[{a:1}]});
  citizen.knowledge[11].concept=special;
  await instance.persist({forceSeal:true});
  const second=(await wake(storage)).instance;
  const archive=second.knowledgeArchive,store=knowledgeStorage(second.world.citizens[0].knowledge);
  assert.ok([...archive.pages.values()].some(p=>!p.ends));
  const before=archive.pageReads;
  assert.equal(store.recentSnapshots(28).length,28);
  assert.equal(archive.pageReads,before);
  assert.equal(JSON.parse([...store.serializedRecords()][11]).concept,special);
  assert.ok(archive.offsetCache.size<=16);
  const id=store.rows[11],page=archive.pages.get(id);
  archive.releaseReadCaches();
  page.endsChecksum^=1;
  assert.throws(()=>archive.readSerializedPage(id),/knowledge_page_offsets_invalid/);
});

test('wide dictionary codes retain colliding low words across the first post-recovery write',()=>{
  const archive=new KnowledgeArchive(null);
  const ids=Array.from({length:66000},(_,i)=>'id-'+i);
  const citizen={knowledge:[],knownEntityIds:ids};
  archive.attach(citizen);
  const list=citizen.knownEntityIds;
  assert.equal(list.includes(ids[0],1),false);
  assert.equal(list.includes(ids[65536],1),true);
  list.push('new');
  assert.equal(list[65536],ids[65536]);
  assert.equal(list.at(-1),'new');
  assert.deepEqual(knowledgeColumnBatch(list)(65534,65538),ids.slice(65534,65538));
});
async function packed(world,options={}){
  return encodeWorldSnapshotParts(world,{packedKnowledge:mode,...options});
}
async function fixture(t,{count=1200,citizens=12}={}){
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),base=JSON.parse(JSON.stringify(instance.world.citizens[0]));
  const concepts=Array.from({length:count},(_,i)=>createHash('sha256').update(`object:${i}`).digest('hex').slice(0,16));
  instance.world.citizens=Array.from({length:citizens},(_,ci)=>({...structuredClone(base),id:`citizen:${ci}`,
    knownEntityIds:concepts.map(id=>`entity:${id}`),knowledge:concepts.map((id,i)=>({concept:`concept:${id}`,active:i%5!==0,confidence:.7,
      provenance:[{kind:'observation',eventId:`private:${ci}:${i}`,evidence:{entityId:`entity:${id}`,appearance:'original matter'}}]}))}));
  await instance.persist({forceSeal:true});
  return {storage,instance};
}

test('shared checkpoint indices reduce repeated private index storage while preserving every source after cold recovery',async t=>{
  const {storage,instance}=await fixture(t);
  const pageReads=instance.knowledgeArchive.pageReads;
  const legacy=await encodeWorldSnapshotParts(instance.world,{packedKnowledge:true});
  const encoded=await packed(instance.world);
  assert.equal(instance.knowledgeArchive.pageReads,pageReads,'saving indices must not hydrate archived private records');
  assert.ok(encoded.parts.join('').length<legacy.parts.join('').length*.7,'repeated strings must not consume the old checkpoint row cadence');
  const wire=JSON.parse(await decodeSnapshot(encoded.parts.join('')));
  assert.equal(wire.checkpointIndexStrings.format,'checkpoint-index-strings-v1');
  assert.equal(wire.citizens[0].knowledge.format,'knowledge-packed-v3');
  assert.equal(wire.citizens[0].knownEntityIds.format,'checkpoint-index-refs-v1');
  assert.ok(wire.checkpointIndexStrings.strings.length<3000);
  const oldArchive=new KnowledgeArchive(instance.sql);
  const old=await decodeWorldSnapshot(legacy.parts,{onArrayItem:(key,item)=>{if(key==='citizens')oldArchive.attach(item);return item;}});
  assert.equal(old.citizens.at(-1).knowledge.at(-1).provenance[0].eventId,'private:11:1199');
  const {instance:restored}=await wake(storage);
  for(let ci=0;ci<restored.world.citizens.length;ci++){
    const a=instance.world.citizens[ci],b=restored.world.citizens[ci];
    assert.deepEqual(b.knownEntityIds,a.knownEntityIds);
    assert.equal(JSON.stringify(b.knowledge),JSON.stringify(a.knowledge));
    assert.equal(b.knowledge.at(-1).provenance[0].eventId,`private:${ci}:1199`);
  }
});

test('shared refs preserve undefined, non-string concepts, multi-entity evidence and private membership',async t=>{
  const {instance}=await fixture(t,{count:8,citizens:2});
  const records=[{id:'fallback',active:true,provenance:[]},{concept:null,active:false,provenance:[]},
    {concept:42,active:true,provenance:[{evidence:{entityId:'private-a'}},{evidence:{entityId:'private-b'}}]},
    {concept:'\uD800:opaque',active:true,provenance:[{evidence:{entityId:'x'.repeat(5000)}}]}];
  const c=instance.world.citizens[0];c.knowledge=records;c.knownEntityIds=['private-a',undefined,null,42,'\uD800:opaque'];
  await instance.persist({forceSeal:true});
  const encoded=await packed(instance.world);
  const archive=new KnowledgeArchive(instance.sql);
  const restored=await decodeWorldSnapshot(encoded.parts,{onArrayItem:(key,item)=>{if(key==='citizens')archive.attach(item);return item;}});
  assert.equal(restored.checkpointIndexStrings,undefined);
  assert.deepEqual(restored.citizens[0].knownEntityIds,c.knownEntityIds);
  assert.equal(restored.citizens[0].knowledge[0].concept,undefined);
  assert.equal(JSON.stringify(restored.citizens[0].knowledge),JSON.stringify(c.knowledge));
  assert.ok(!restored.citizens[1].knownEntityIds.includes('private-a'));
});

test('index dictionary overflow stays bounded and keeps uncached original identifiers',async t=>{
  const {instance}=await fixture(t,{count:1,citizens:1});
  const c=instance.world.citizens[0];
  c.knownEntityIds=Array.from({length:65550},(_,i)=>`bounded-private:${i}`);
  const encoded=await packed(instance.world),wire=JSON.parse(await decodeSnapshot(encoded.parts.join('')));
  assert.ok(wire.checkpointIndexStrings.strings.length<=65536);
  assert.ok(wire.checkpointIndexStrings.strings.reduce((n,v)=>n+v.length,0)<=2*1024*1024);
  const restored=await decodeWorldSnapshot(encoded.parts);
  assert.deepEqual(restored.citizens[0].knownEntityIds,c.knownEntityIds);
  c.knownEntityIds=Array.from({length:600},(_,i)=>`${i}:`+'x'.repeat(4080));
  const large=await packed(instance.world),largeWire=JSON.parse(await decodeSnapshot(large.parts.join('')));
  assert.ok(largeWire.checkpointIndexStrings.strings.reduce((n,v)=>n+v.length,0)<=2*1024*1024);
  assert.deepEqual((await decodeWorldSnapshot(large.parts)).citizens[0].knownEntityIds,c.knownEntityIds);
});

test('damaged or missing shared references fail closed before citizen hydration',async()=>{
  const make=(dictionary,refs)=>JSON.stringify({...(dictionary===undefined?{}:{checkpointIndexStrings:dictionary}),
    clock:{worldMinute:12},citizens:[{knownEntityIds:{format:'checkpoint-index-refs-v1',refs},knowledge:[]}],ledger:[]});
  const dict={format:'checkpoint-index-strings-v1',strings:['private']};
  const invalidKnown=known=>JSON.stringify({checkpointIndexStrings:dict,clock:{worldMinute:12},
    citizens:[{knownEntityIds:known,knowledge:[]}],ledger:[]});
  for(const source of [make(undefined,[0]),make(undefined,[]),make(dict,[1]),make(dict,[-1]),make(dict,[.5]),
    make(dict,[[1,2]]),make({format:dict.format,strings:[42]},[0]),make([],[]),
    invalidKnown({format:'unknown',refs:[0]}),invalidKnown({refs:[0]}),invalidKnown('invalid')]){
    let hydrated=0;
    await assert.rejects(decodeWorldSnapshot(source,{onArrayItem:(key,item)=>{if(key==='citizens')hydrated++;return item;}}),/knowledge_index_/);
    assert.equal(hydrated,0);
  }
});

test('shared index seals cover the exact wire bytes and ordinary exports keep complete private records',async t=>{
  const {instance}=await fixture(t,{count:20,citizens:2});
  const encoded=await packed(instance.world,{sealDue:true}),wire=await decodeSnapshot(encoded.parts.join(''));
  assert.equal(encoded.stateSha256,createHash('sha256').update(wire).digest('hex'));
  const ordinary=await encodeWorldSnapshotParts(instance.world),exported=await decodeWorldSnapshot(ordinary.parts);
  assert.equal(exported.checkpointIndexStrings,undefined);
  assert.ok(Array.isArray(exported.citizens[0].knowledge));
  assert.equal(exported.citizens[0].knowledge.at(-1).provenance[0].eventId,'private:0:19');
});

test('checkpoint encoding does not copy an entire known entity index before streaming',async t=>{
  const {instance}=await fixture(t,{count:700,citizens:1});
  const citizen=instance.world.citizens[0],expected=[...citizen.knownEntityIds];
  Object.defineProperty(citizen.knownEntityIds,'map',{value(){throw new Error('eager copy of known entities');}});
  const encoded=await packed(instance.world);
  const restored=await decodeWorldSnapshot(encoded.parts);
  assert.deepEqual(restored.citizens[0].knownEntityIds,expected);
});

test('large personal entity lists use compact columns and keep array membership across a cold restart',async t=>{
  const {storage,instance}=await fixture(t,{count:800,citizens:2});
  const citizen=instance.world.citizens[0],other=instance.world.citizens[1];
  assert.ok(knowledgeColumnBatch(citizen.knownEntityIds),'mature lists use bounded checkpoint columns');
  const initial=[...citizen.knownEntityIds],privateId='private-new-entity';
  assert.equal(remembersEntity(citizen,initial[0]),true);
  assert.equal(remembersEntity(citizen,privateId),false);
  assert.equal(citizen.knownEntityIds.push(privateId),initial.length+1);
  assert.equal(remembersEntity(citizen,privateId),true);
  assert.equal(remembersEntity(other,privateId),false);
  citizen.knownEntityIds[initial.length]='replacement';
  assert.equal(remembersEntity(citizen,privateId),false);
  assert.equal(remembersEntity(citizen,'replacement'),true);
  citizen.knownEntityIds[initial.length]=privateId;
  assert.equal(citizen.knownEntityIds.at(-1),privateId);
  assert.deepEqual(citizen.knownEntityIds.slice(-2),[initial.at(-1),privateId]);
  assert.equal(citizen.knownEntityIds.includes(privateId,-1),true);
  assert.equal(citizen.knownEntityIds.includes(initial[0],1),false);
  assert.equal(other.knownEntityIds.includes(privateId),false);
  await instance.persist();
  const {instance:restored}=await wake(storage);
  assert.deepEqual([...restored.world.citizens[0].knownEntityIds],[...initial,privateId]);
  assert.equal(remembersEntity(restored.world.citizens[0],privateId),true);
  assert.equal(remembersEntity(restored.world.citizens[1],privateId),false);
  assert.equal(restored.world.citizens[1].knownEntityIds.includes(privateId),false);
});

test('canonical checkpoints write a shared physical page and bin only once',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),[a,b]=instance.world.citizens;
  for(const [citizen,prefix] of [[a,'a'],[b,'b']]){
    citizen.knowledge.push({concept:`shared-page:${prefix}`,active:true,confidence:.75,provenance:[{kind:'observation',eventId:`source:${prefix}`} ]});
  }
  await instance.persist({forceSeal:true});
  const meta=storage.sql.exec('SELECT generation,chunk_count FROM world_state_manifest')[0];
  const encoded=await packed(instance.world),wire=JSON.parse(await decodeSnapshot(encoded.parts.join('')));
  const [first,second]=wire.citizens.map(c=>c.knowledge);
  assert.equal(first.rows[0],second.rows[0],'test requires a page shared by two citizens');
  assert.equal(first.pages.length,1);
  assert.equal(second.pages.length,0,'page directory must not be copied per citizen');
  assert.equal(first.bins.length,1);
  assert.equal(second.bins.length,0,'bin descriptors must not be copied per citizen');
  const decoded=await decodeWorldSnapshot(instance.storedSnapshotParts(meta.generation,meta.chunk_count));
  assert.equal(decoded.citizens[1].knowledge.pages.length,0);
  const {instance:restored}=await wake(storage);
  assert.equal(restored.world.citizens[0].knowledge[0].provenance[0].eventId,'source:a');
  assert.equal(restored.world.citizens[1].knowledge[0].provenance[0].eventId,'source:b');
});

test('restored numeric runs retain exact order across random reads, sparse changes and dense rewrites',async t=>{
  const count=5000;
  const {storage,instance}=await fixture(t,{count,citizens:1});
  const original=knowledgeStorage(instance.world.citizens[0].knowledge);
  const {instance:next}=await wake(storage);
  const store=knowledgeStorage(next.world.citizens[0].knowledge);
  assert.ok(next.knowledgeArchive.stats().logicalIndexBytes<count,'contiguous page indices should use less than one byte per record');
  for(const field of ['rows','offsets','sourceCounts']){
    const column=store[field],expected=Array.from(original[field]);
    for(let i=0;i<count;i++){
      const index=i*4999%count;
      assert.equal(column[index],expected[index]);
    }
    column[3]=expected[3]=70001;
    column.push(0x1000001);expected.push(0x1000001);
    assert.deepEqual(knowledgeColumnBatch(column)(0,column.length),expected);
    for(let i=0;i<130;i++)column[i*29]=expected[i*29]=i+256;
    assert.deepEqual(JSON.parse(JSON.stringify(column)),expected);
    assert.throws(()=>{column[3]=-1;},/index_value_invalid/);
  }
});

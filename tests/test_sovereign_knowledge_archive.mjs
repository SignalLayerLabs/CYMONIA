import test from 'node:test';
import assert from 'node:assert/strict';
import {learn,forget,knows,advanceWorldTo,publicWorld} from '../world/index.js';
import {knowledgeForEntity} from '../world/knowledge-storage.js';
import {sqliteStorage,wake} from './helpers/sovereign-sqlite.mjs';

const entries=()=>Array.from({length:2400},(_,i)=>({concept:`archive:${i}`,confidence:.7,active:true,
  provenance:[{kind:'observation',eventId:`event:${i}`,evidence:{entityId:`object:${i}`,appearance:'observed matter'}}],learnedWorldMinute:i}));

test('a newly learned entry remains a live reference after page flushing and restart',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];
  const learned=learn(c,'new-reference',{kind:'observation',eventId:'original'},.7,1);
  instance.knowledgeArchive.flush();
  learned.confidence=.9;learned.provenance[0].eventId='updated';learned.active=false;
  assert.equal(c.knowledge[0].confidence,.9);
  assert.equal(c.knowledge[0].provenance[0].eventId,'updated');
  assert.equal(knows(c,'new-reference'),false);
  await instance.persist({forceSeal:true});
  const {instance:restarted}=await wake(storage),restored=restarted.world.citizens[0];
  assert.equal(restored.knowledge[0].confidence,.9);
  assert.equal(restored.knowledge[0].provenance[0].eventId,'updated');
  assert.equal(knows(restored,'new-reference'),false);
});

test('dropping mature checkpoint caches preserves live evidence references and entity lookup',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),citizen=instance.world.citizens[0],archive=instance.knowledgeArchive;
  citizen.knowledge=entries().slice(0,5);
  instance.registerCitizenEvidence();
  const [record]=knowledgeForEntity(citizen,'object:0');
  assert.equal(archive.entityMatchCache.size,1);
  archive.releaseReadCaches({dropLookupIndexes:true});
  assert.equal(archive.entityMatchCache.size,0);
  record.confidence=.9;
  assert.equal(knowledgeForEntity(citizen,'object:0')[0].confidence,.9);
  assert.equal(archive.entityMatchIndices,1);
  await instance.persist();
  const {instance:restored}=await wake(storage);
  assert.equal(knowledgeForEntity(restored.world.citizens[0],'object:0')[0].confidence,.9);
});

test('private knowledge survives restart while resident records stay bounded',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage);const citizen=instance.world.citizens[0];
  citizen.knowledge=entries();await instance.persist({forceSeal:true});
  const {instance:restarted}=await wake(storage),c=restarted.world.citizens[0];
  assert.ok(restarted.knowledgeArchive,'knowledge must use bounded compressed pages');
  assert.equal(c.knowledge.length,2400);
  for(let i=0;i<2400;i++)assert.equal(c.knowledge[i].provenance[0].eventId,`event:${i}`);
  assert.ok(restarted.knowledgeArchive.stats().cachedCodeUnits<=524288);
  assert.ok(knows(c,'archive:0')&&knows(c,'archive:2399'));
  learn(c,'archive:0',{kind:'teaching',eventId:'new-proof'},.9,2500);
  forget(c,'archive:2399');
  for(let i=0;i<2400;i++)void c.knowledge[i];
  assert.equal(c.knowledge[0].confidence,.9);
  assert.equal(c.knowledge[0].provenance.at(-1).eventId,'new-proof');
  assert.equal(knows(c,'archive:2399'),false);
  restarted.world.clock.worldMinute++;
  await restarted.persist({forceSeal:true});
  const {instance:third}=await wake(storage),last=third.world.citizens[0];
  assert.equal(last.knowledge.length,2400);
  assert.equal(last.knowledge[0].confidence,.9);
  assert.equal(last.knowledge[0].provenance.length,2);
  assert.equal(knows(last,'archive:2399'),false);
});

test('an interrupted archive checkpoint leaves the previous knowledge authoritative',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage);instance.world.citizens[0].knowledge=entries();
  await instance.persist({forceSeal:true});
  learn(instance.world.citizens[0],'uncommitted',{kind:'observation',eventId:'pending'},.8,1);
  instance.world.clock.worldMinute++;
  const exec=storage.sql.exec;
  storage.sql.exec=function(query,...args){if(query.includes('INSERT INTO world_state_manifest'))throw new Error('interrupted-publication');return exec.call(this,query,...args);};
  await assert.rejects(instance.persist({forceSeal:true}),/interrupted-publication/);
  storage.sql.exec=exec;
  const {instance:restored}=await wake(storage);
  assert.equal(restored.world.citizens[0].knowledge.length,2400);
  assert.equal(knows(restored.world.citizens[0],'uncommitted'),false);
});

test('ordinary and paged knowledge produce the same canonical simulation',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage);instance.world.citizens[0].knowledge=entries();
  const ordinary=JSON.parse(JSON.stringify(instance.world));
  await instance.persist({forceSeal:true});
  // Persistence bookkeeping is runtime-only; start both physical kernels
  // with precisely the same full canonical state.
  const plain=JSON.parse(JSON.stringify(instance.world));
  const until=plain.clock.realEpochMs+20_000;
  advanceWorldTo(plain,until);advanceWorldTo(instance.world,until);
  assert.equal(JSON.stringify(instance.world),JSON.stringify(plain));
  assert.equal(ordinary.citizens[0].knowledge.length,2400);
});

test('previous nested references keep changing the logical record after page eviction and flush',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage);const c=instance.world.citizens[0];c.knowledge=entries();
  await instance.persist({forceSeal:true});
  const source=c.knowledge[0].provenance[0],sources=c.knowledge[0].provenance;
  for(let i=0;i<2400;i++)void c.knowledge[i].confidence;
  source.eventId='retained-reference';sources.push({kind:'teaching',eventId:'second-source'});
  instance.knowledgeArchive.flush();
  for(let i=0;i<2400;i++)void c.knowledge[i].confidence;
  source.eventId='retained-after-flush';
  assert.equal(c.knowledge[0].provenance[0].eventId,'retained-after-flush');
  assert.equal(c.knowledge[0].provenance[1].eventId,'second-source');
});

test('compressed capacity failure leaves dirty knowledge readable and quota untouched',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];
  learn(c,'pending',{kind:'observation',eventId:'pending-proof'},.9,1);
  const before=instance.readPersistenceBudget().rowsWritten;
  instance.knowledgeArchive.maxBackingBytes=0;
  assert.throws(()=>instance.knowledgeArchive.flush(),/knowledge_compressed_capacity_exceeded/);
  assert.equal(instance.readPersistenceBudget().rowsWritten,before);
  assert.equal(c.knowledge[0].provenance[0].eventId,'pending-proof');
  instance.knowledgeArchive.maxBackingBytes=32*1024*1024;
  instance.knowledgeArchive.flush();assert.equal(knows(c,'pending'),true);
});

test('oversized ordinary page records are preserved without retaining an oversized cache page',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];
  c.knowledge=[{concept:'large',confidence:.7,active:true,provenance:[{kind:'observation',evidence:{text:'x'.repeat(700_000)}}]}];
  await instance.persist({forceSeal:true});
  assert.equal(c.knowledge[0].provenance[0].evidence.text.length,700_000);
  assert.ok(instance.knowledgeArchive.stats().cachedCodeUnits<=524288);
  const {instance:restarted}=await wake(storage);
  assert.equal(restarted.world.citizens[0].knowledge[0].provenance[0].evidence.text.length,700_000);
});

test('compressed page corruption is detected and recovery uses the intact complete checkpoint',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];c.knowledge=entries();
  instance.world.citizens[1].knowledge=entries();
  await instance.persist({forceSeal:true});
  const archive=instance.knowledgeArchive;archive.cache.clear();archive.cachedCodeUnits=0;
  archive.pages.values().next().value.checksum^=1;
  await assert.rejects(instance.mutateWorld(()=>c.knowledge[0].provenance[0].eventId),/knowledge_page_checksum/);
  assert.equal(instance.world.citizens[0].knowledge[0].provenance[0].eventId,'event:0');
  assert.equal(instance.world.citizens[0].knowledge.length,2400);
});

test('partial immutable pages are compacted without keeping obsolete private records',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];c.knowledge=entries();
  await instance.persist({forceSeal:true});
  for(let i=0;i<2400;i++)if(i%5)c.knowledge[i].confidence=.9;
  instance.knowledgeArchive.flush();instance.knowledgeArchive.reclaim();
  const retained=[...instance.knowledgeArchive.pageCounts.values()].reduce((a,b)=>a+b,0);
  assert.ok(retained<3000,'scratch pages must not retain thousands of superseded records');
  for(let i=0;i<2400;i++)assert.equal(c.knowledge[i].confidence,i%5?.9:.7);
});

test('paging preserves opaque concepts including unpaired UTF-16 surrogates',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];
  c.knowledge=[{concept:'\uD800:private',confidence:.7,active:true,provenance:[{kind:'observation',eventId:'original'}]}];
  await instance.persist({forceSeal:true});
  assert.equal(knows(c,'\uD800:private'),true);
  assert.equal(c.knowledge[0].concept,'\uD800:private');
});

test('exhausted persistence quota does not prevent compressed page flushing',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];
  learn(c,'pending',{kind:'observation',eventId:'pending-proof'},.8,1);
  const guard=instance.clockHighWaterMark;
  storage.sql.exec('UPDATE persistence_budget SET rows_written=40000 WHERE id=1');
  instance.knowledgeArchive.flush();
  assert.equal(instance.readPersistenceBudget().rowsWritten,40000);
  assert.equal(instance.clockHighWaterMark,guard);
  assert.equal(c.knowledge[0].provenance[0].eventId,'pending-proof');
  instance.knowledgeArchive.flush();assert.equal(knows(c,'pending'),true);
});

test('compressed garbage collection needs no SQL writes and does not delete live records',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];c.knowledge=entries();
  await instance.persist({forceSeal:true});
  for(let i=0;i<2400;i++)c.knowledge[i].confidence=.9;
  instance.knowledgeArchive.flush();
  const before=instance.readPersistenceBudget().rowsWritten;
  instance.knowledgeArchive.reclaim();
  assert.equal(instance.readPersistenceBudget().rowsWritten,before);
  assert.equal(c.knowledge[0].confidence,.9);
  assert.equal(c.knowledge[2399].provenance[0].eventId,'event:2399');
  assert.equal(instance.knowledgeArchive.pages.size,instance.knowledgeArchive.pageRefs.size);
});

test('Observer previews contain ordinary data without retaining private runtime adapters',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage);instance.world.citizens[0].knowledge=entries();
  await instance.persist({forceSeal:true});
  const view=structuredClone(publicWorld(instance.world));
  assert.equal(view.citizens[0].knowledge.count,2400);
  assert.equal(view.citizens[0].knowledge.items[0].provenance[0].eventId,'event:2372');
});

test('cold recovery leaves historical evidence compressed and hydrates it only on access',async t=>{
 const storage=sqliteStorage();t.after(()=>storage.db.close());const {instance}=await wake(storage);
 const c=instance.world.citizens[0];c.knowledge=entries();
 c.memories=[{kind:'episodic',source:{kind:'observation',evidence:{entityId:'memory-only',position:{x:1,y:2}}}}];
 await instance.persist({forceSeal:true});
 const {instance:restored}=await wake(storage),r=restored.world.citizens[0];
 assert.equal(restored.evidencePool.stats().pooledEvidence,1,'cold recovery must not intern the entire knowledge archive');
 assert.ok(Object.isFrozen(r.memories[0].source.evidence.position));
 assert.equal(r.knowledge[0].provenance[0].evidence.entityId,'object:0');
 assert.ok(Object.isFrozen(r.knowledge[0].provenance[0].evidence.position)||Object.isFrozen(r.knowledge[0].provenance[0].evidence));
 assert.ok(restored.evidencePool.stats().pooledEvidence>1,'accessed evidence must still enter the immutable runtime pool');
});

test('learning flushes never scan fragmented durable history during an NPC tick',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),[citizen,learner]=instance.world.citizens;
  citizen.knowledge=entries().slice(0,400);
  await instance.persist({forceSeal:true});
  const archive=instance.knowledgeArchive;
  for(let i=0;i<citizen.knowledge.length;i++)if(i%6)citizen.knowledge[i].confidence=.9;
  archive.flush();
  assert.ok([...archive.pageRefs].some(([id,count])=>archive.pages.get(id).binId&&count>0&&count<archive.pageCounts.get(id)/2));
  archive.releaseReadCaches();
  const reads=archive.pageReads;
  learner.knowledge.push({concept:'new-lesson',active:true,confidence:.8,
    provenance:[{kind:'observation',eventId:'new-proof',evidence:{detail:'x'.repeat(530000)}}]});
  assert.equal(archive.dirtyCodeUnits,0,'exercise the synchronous dirty limit');
  assert.equal(archive.pageReads,reads,'flushing new knowledge must not inflate old durable pages');
  await instance.persist({forceSeal:true});
  const {instance:restored}=await wake(storage);
  assert.equal(restored.world.citizens[0].knowledge[0].provenance[0].eventId,'event:0');
  assert.equal(restored.world.citizens[0].knowledge[1].confidence,.9);
  assert.equal(restored.world.citizens[1].knowledge[0].provenance[0].eventId,'new-proof');
});

test('cold recovery releases duplicate page concepts and still validates exported records',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),citizen=instance.world.citizens[0],expected=entries().slice(0,800);
  citizen.knowledge=expected;
  await instance.persist({forceSeal:true});
  const {instance:restored}=await wake(storage),archive=restored.knowledgeArchive;
  assert.ok(archive.pages.size>0);
  assert.ok([...archive.pages.values()].every(page=>page.conceptAliases==null),
    'the same concept column should not live in both a citizen and its physical pages');
  const saved=await import('../worker/src/persistence.js');
  const encoded=await saved.encodeWorldSnapshotParts(restored.world);
  const exported=await saved.decodeWorldSnapshot(encoded.parts);
  assert.deepEqual(exported.citizens[0].knowledge,expected);
});

test('checkpoint cache release preserves compact membership before and after new observations',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];
  const {remembersEntity}=await import('../world/epistemics.js');
  c.knownEntityIds=Array.from({length:5000},(_,i)=>'known:'+i);
  c.knowledge=Array.from({length:5000},(_,i)=>({concept:'learned:'+i,active:true,provenance:[]}));
  instance.registerCitizenEvidence();
  await instance.persist({forceSeal:true});
  assert.equal(remembersEntity(c,'known:4555'),true);
  instance.knowledgeArchive.releaseReadCaches({dropLookupIndexes:true});
  c.knownEntityIds.push('added');
  assert.equal(remembersEntity(c,'known:4555'),true);
  assert.equal(remembersEntity(c,'added'),true);
  assert.equal(remembersEntity(c,'absent'),false);
});

test('bounded personal lookups resolve collisions, inactive duplicates and previously absent IDs exactly',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),[a,b]=instance.world.citizens;
  const {knowledgeStorage}=await import('../world/knowledge-storage.js');
  const {remembersEntity}=await import('../world/epistemics.js');
  a.knowledge=entries();
  a.knownEntityIds=Array.from({length:2400},(_,i)=>'contact:'+i);
  instance.registerCitizenEvidence();
  const archive=instance.knowledgeArchive,store=knowledgeStorage(a.knowledge);
  const codes=new Map();
  let pair;
  for(let i=0;i<2400;i++){
    const slot=store.concepts.readCode(i)&511;
    if(codes.has(slot)){pair=[codes.get(slot),i];break;}
    codes.set(slot,i);
  }
  const [first,second]=pair;
  const one='archive:'+first,two='archive:'+second;
  a.knowledge[first].active=false;
  for(let i=0;i<4;i++){
    assert.equal(knows(a,one),false);
    assert.equal(knows(a,two),true);
    assert.equal(knows(b,two),false);
  }
  a.knowledge.push({concept:one,active:true,provenance:[]});
  assert.equal(knows(a,one),true);
  a.knowledge[first].active=true;
  a.knowledge[first].active=false;
  assert.equal(knows(a,one),true);
  archive.stringCode('new-contact');
  assert.equal(remembersEntity(a,'new-contact'),false);
  a.knownEntityIds.push('new-contact');
  assert.equal(remembersEntity(a,'new-contact'),true);
  a.knownEntityIds[2400]='replacement';
  assert.equal(remembersEntity(a,'new-contact'),false);
  assert.equal(remembersEntity(a,'replacement'),true);
  assert.equal(store.conceptMembership.entries.byteLength,2048);
  archive.releaseReadCaches({dropLookupIndexes:true});
  assert.equal(knows(a,one),true);
  assert.equal(remembersEntity(a,'replacement'),true);
});

test('colliding resident concept codes share the fixed-size lookup cache instead of rescanning packed columns',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];
  const {knowledgeStorage}=await import('../world/knowledge-storage.js');
  c.knowledge=entries();instance.registerCitizenEvidence();const store=knowledgeStorage(c.knowledge);
  const slots=new Map();let pair;
  for(let i=0;i<c.knowledge.length;i++){const slot=store.concepts.readCode(i)&511;if(slots.has(slot)){pair=[slots.get(slot),i];break;}slots.set(slot,i);}
  assert.ok(pair);
  const [a,b]=pair.map(i=>`archive:${i}`);let scans=0;
  const first=store.firstActiveConcept.bind(store);store.firstActiveConcept=(...args)=>{scans++;return first(...args);};
  for(let i=0;i<100;i++){assert.equal(knows(c,a),true);assert.equal(knows(c,b),true);}
  assert.equal(scans,2,'two cacheable colliding keys should each scan only once');
  assert.equal(store.conceptMembership.entries.byteLength,2048);
});

test('multi-entity evidence uses a sparse exception scan while preserving exact source-row order',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0];
  const {knowledgeStorage}=await import('../world/knowledge-storage.js');
  c.knowledge=entries();c.knowledge[777].provenance.push({kind:'observation',evidence:{entityId:'object:42'}});
  instance.registerCitizenEvidence();const store=knowledgeStorage(c.knowledge),column=store.entities;
  let probes=0;const matches=column.matches.bind(column);column.matches=(...args)=>{probes++;return matches(...args);};
  const results=knowledgeForEntity(c,'object:42').map(k=>k.concept);
  assert.deepEqual(results,['archive:42','archive:777']);
  assert.ok(probes<=2,`only sparse exceptions should require matches; got ${probes}`);
});

test('mature knowledge uses a bounded exact numeric membership directory and tracks teaching and forgetting',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0],archive=instance.knowledgeArchive;
  const {knowledgeStorage}=await import('../world/knowledge-storage.js');
  c.knowledge=Array.from({length:12000},(_,i)=>({concept:`mature:${i}`,active:true,provenance:[]}));
  instance.registerCitizenEvidence();const store=knowledgeStorage(c.knowledge);
  let scans=0;const first=store.firstActiveConcept.bind(store);store.firstActiveConcept=(...args)=>{scans++;return first(...args);};
  for(let i=0;i<600;i++)assert.equal(knows(c,`mature:${i*11}`),true);
  assert.ok(scans<=8,`after bounded warmup mature membership should not scan packed history per query: ${scans}`);
  assert.ok(archive.stats().hotMembershipBytes>0&&archive.stats().hotMembershipBytes<=1048576);
  forget(c,'mature:11');assert.equal(knows(c,'mature:11'),false);
  c.knowledge.push({concept:'mature:11',active:true,provenance:[]});assert.equal(knows(c,'mature:11'),true);
  c.knowledge.push({concept:'new-idea',active:true,provenance:[]});assert.equal(knows(c,'new-idea'),true);
  archive.releaseReadCaches({dropLookupIndexes:true});assert.equal(archive.stats().hotMembershipBytes,0);
  assert.equal(knows(c,'new-idea'),true);
});

test('mature known-entity membership uses the same bounded numeric cache and invalidates on replacement',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),c=instance.world.citizens[0],archive=instance.knowledgeArchive;
  const {remembersEntity}=await import('../world/epistemics.js');
  c.knownEntityIds=Array.from({length:2000},(_,i)=>'large-known:'+i);instance.registerCitizenEvidence();
  assert.equal(remembersEntity(c,'large-known:1750'),true);
  assert.equal(archive.stats().hotMembershipBytes,0,'a single cross-resident lookup must not allocate a large directory');
  for(let i=0;i<16;i++)assert.equal(remembersEntity(c,'large-known:'+i),true);
  assert.ok(archive.stats().hotMembershipBytes>0);
  archive.stringCode('newly-known');assert.equal(remembersEntity(c,'newly-known'),false);
  c.knownEntityIds.push('newly-known');assert.equal(remembersEntity(c,'newly-known'),true);
  c.knownEntityIds[2000]='replacement-id';assert.equal(remembersEntity(c,'newly-known'),false);assert.equal(remembersEntity(c,'replacement-id'),true);
  archive.releaseReadCaches({dropLookupIndexes:true});assert.equal(archive.stats().hotMembershipBytes,0);
  assert.equal(remembersEntity(c,'replacement-id'),true);
});

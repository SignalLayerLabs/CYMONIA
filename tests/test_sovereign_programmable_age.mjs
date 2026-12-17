import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createSovereignGenesis,advanceWorldTo,publicWorld,verifyLedger,compactLedger} from '../world/index.js';
import {advanceEnvironment} from '../world/environment.js';
import {queueCognition} from '../world/cognition-queue.js';
import {createProgrammableHost} from '../worker/src/programmable-runtime.js';
import {executeGuest} from '../worker/src/guest-javascript.js';
import {advanceWorldWithGuest} from '../worker/src/index.js';
import {loadMachine} from '../worker/src/vendor/quickjs.js';
import {sqliteStorage,wake} from './helpers/sovereign-sqlite.mjs';
import {decodeWorldSnapshot,encodeWorldSnapshotParts} from '../worker/src/persistence.js';
import {applyWorldEdits,normalizeWorldResult} from '../world/world-kernel.js';

const wasm=new WebAssembly.Module(readFileSync(new URL('../worker/src/vendor/quickjs.wasm',import.meta.url)));
const machine=await loadMachine(wasm);
const sourcePath='/source/world/environment.js';
const sourceFiles={
  [sourcePath]:readFileSync(new URL('../world/environment.js',import.meta.url),'utf8'),
  '/source/world/constants.js':readFileSync(new URL('../world/constants.js',import.meta.url),'utf8'),
};
const host=createProgrammableHost(machine,sourceFiles,'source-fixture');
const edit=(revision,path,source)=>({action:'edit',revision,edits:[{path,source}]});
const step=(world,from,to)=>host.stepEnvironment(world,from,to,advanceEnvironment);

test('whole-world edits can remove and append compact membership without changing failed trials',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),world=instance.world,citizen=world.citizens[0];
  citizen.knownEntityIds=Array.from({length:600},(_,i)=>'known:'+i);
  instance.registerCitizenEvidence();
  const original=citizen.knownEntityIds;
  const edits=normalizeWorldResult({baseline:false,edits:[
    {path:['citizens',0,'knownEntityIds',600],value:'new'},
    {path:['citizens',0,'knownEntityIds',12],remove:true},
  ]}).edits;
  assert.throws(()=>applyWorldEdits(world,[...edits,{path:['citizens',0,'body'],value:null}]),/Citizen record/);
  assert.equal(citizen.knownEntityIds,original);
  assert.equal(citizen.knownEntityIds.length,600);
  applyWorldEdits(world,edits);
  assert.ok(citizen.knownEntityIds.includes('new'));
  assert.ok(!citizen.knownEntityIds.includes('known:12'));
});

test('a failed human direction cannot starve independent development turns at every checkpoint',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const pending=[],calls=[];
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',AUTONOMOUS_WORKERS_AI:'false',
    AI:{run:async(model,input)=>{
      calls.push(input);
      if(calls.length===1)throw new Error('strategy unavailable');
      return {response:{action:'pass'},usage:{prompt_tokens:110,completion_tokens:10}};
    }}});
  instance.ctx.waitUntil=work=>pending.push(work);
  instance.programmableHost=async()=>host;
  const world=instance.world;
  queueCognition(world,world.citizens[0],'human_direction',1,world.clock.worldMinute);
  instance.pendingCheckpoint=true;
  await instance.tick(30,360,{deferCheckpoint:true});
  assert.ok(world.runtime.neuronBudget.lastFailureRealMs);
  assert.equal(calls.length,2);
  assert.equal(world.runtime.neuronBudget.calls,2);
  assert.equal(world.runtime.neuronBudget.reservedNeurons,0);
  await Promise.all(pending);
  assert.equal(await instance.processDevelopment(),false);
  assert.equal(world.runtime.developmentCursor,6);
  assert.equal(world.runtime.developmentStatus,'passed');
  assert.equal(world.programmableAge,undefined);
  assert.equal(world.runtime.neuronBudget.promptTokens,110);
  assert.ok(world.runtime.neuronBudget.lastFailureRealMs);
});

test('a provider error backs off development independently and charges only the shared allowance',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',AI:{run:async()=>{throw new Error('inference failed');}}});
  const pending=[];
  instance.ctx.waitUntil=work=>pending.push(work);
  instance.programmableHost=async()=>host;
  const {runtime}=instance.world;
  await instance.processDevelopment();
  await Promise.all(pending);
  await instance.processDevelopment();
  assert.equal(runtime.developmentStatus,'provider_error');
  assert.ok(runtime.lastDevelopmentFailureRealMs);
  assert.equal(runtime.neuronBudget.lastFailureRealMs,0);
  instance.world.clock.worldMinute+=200;
  await instance.processDevelopment();
  assert.equal(runtime.neuronBudget.calls,1);
  runtime.lastDevelopmentFailureRealMs=0;
  runtime.neuronBudget.usedNeurons=8000;
  await instance.processDevelopment();
  assert.equal(runtime.neuronBudget.calls,1);
});

test('repeated strategy failures back off per citizen and a new direction supersedes the retry',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage,{AI:{run:async()=>{throw new Error('strategy unavailable');}}});
  const world=instance.world,actor=world.citizens[0];
  const direction=()=>world.cognitionQueue.find(item=>item.reason==='human_direction');
  queueCognition(world,actor,'human_direction',1,0,'first');
  for(const [minute,delay] of [[0,60],[60,120],[180,240]]){
    world.clock.worldMinute=minute;
    world.runtime.neuronBudget.lastFailureRealMs=0;
    await instance.processCognition(1,{reason:'human_direction'});
    assert.equal(direction().retryAfterWorldMinute,minute+delay);
  }
  queueCognition(world,actor,'human_direction',1,181,'second');
  assert.equal(direction().retryAfterWorldMinute,null);
  assert.equal(direction().failures,undefined);
});

test('GLM chat completion envelopes supply actual decisions to both independent queues',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const answers=[{intent:'explore',focus:null},{action:'read',path:sourcePath,goal:'Study the air'}];
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',AI:{run:async()=>{
    const completion={choices:[{index:0,message:{role:'assistant',content:JSON.stringify(answers.shift())}}],
      usage:{prompt_tokens:120,completion_tokens:30}};
    return answers.length?completion:{result:completion};
  }}});
  const pending=[];
  instance.ctx.waitUntil=work=>pending.push(work);
  instance.programmableHost=async()=>host;
  const world=instance.world,actor=world.citizens[0];
  queueCognition(world,actor,'human_direction',1,0,'request');
  await instance.processCognition(1,{reason:'human_direction'});
  assert.equal(actor.activeGoal?.intent,'explore');
  await instance.processDevelopment();
  await Promise.all(pending);
  assert.equal(await instance.processDevelopment(),true);
  assert.equal(world.programmableAge.journal.at(-1).type,'SOFTWARE_SOURCE_READ');
  assert.equal(world.runtime.neuronBudget.promptTokens,240);
  assert.equal(world.runtime.developmentStatus,'recorded');
});

test('empty assistant completions never create a fallback AI strategy',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage,{AI:{run:async()=>({choices:[{message:{role:'assistant',content:null}}]})}});
  const world=instance.world,actor=world.citizens[0],before=actor.activeGoal;
  queueCognition(world,actor,'human_direction',1,0,'request');
  await instance.processCognition(1,{reason:'human_direction'});
  assert.equal(actor.activeGoal,before);
  assert.equal(world.ledger.at(-1).type,'COGNITION_DEFERRED');
});

test('an incomplete first read gives only its author feedback through recovery and permits a corrected turn',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const requests=[],pending=[];
  const env={PROGRAMMABLE_AGE:'true',AI:{run:async(model,{messages})=>{
    requests.push(JSON.parse(messages[1].content));
    return {response:{action:'read',path:sourcePath,...(requests.length===2?{goal:'Trace rainfall'}:{})}};
  }}};
  const start=async()=>{
    const {instance}=await wake(storage,env);
    instance.ctx.waitUntil=work=>pending.push(work);
    instance.programmableHost=async()=>host;
    return instance;
  };
  const first=await start();
  await first.processDevelopment();
  await Promise.all(pending);
  assert.equal(await first.processDevelopment(),false);
  assert.equal(first.world.programmableAge,undefined);
  assert.equal(publicWorld(first.world).programmableAge,undefined);
  await first.persist({forceSeal:true});
  const next=await start();
  const [actor,other]=next.world.citizens;
  assert.equal(host.context(next.world,other).lastAttempt,undefined);
  next.world.clock.worldMinute+=200;
  await next.processDevelopment();
  await Promise.all(pending);
  assert.equal(requests[1].actor.id,actor.id);
  assert.equal(requests[1].lastAttempt.path,sourcePath);
  assert.match(requests[1].lastAttempt.feedback,/goal/);
  assert.equal(await next.processDevelopment(),true);
  assert.equal(host.context(next.world,actor).lastAttempt,undefined);
  assert.equal(next.world.programmableAge.journal.at(-1).type,'SOFTWARE_SOURCE_READ');
});

test('waiting for a voluntary development decision does not block canonical persistence',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  let respond;
  const model=new Promise(resolve=>{respond=resolve;});
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',AI:{run:()=>model}});
  const pending=[];
  instance.ctx.waitUntil=work=>pending.push(work);
  instance.programmableHost=async()=>host;
  const world=instance.world;
  assert.equal(await instance.processDevelopment(),false);
  assert.equal(pending.length,1);
  assert.equal(world.runtime.neuronBudget.reservedNeurons,0);
  assert.equal(world.runtime.neuronBudget.calls,1);
  await instance.persist({forceSeal:true});
  assert.equal(world.programmableAge,undefined);
  respond({response:{action:'read',path:sourcePath,goal:'Understand how the valley loses heat'},
    usage:{prompt_tokens:100,completion_tokens:40}});
  await pending[0];
  assert.equal(await instance.processDevelopment(),true);
  assert.equal(world.runtime.neuronBudget.calls,1);
  assert.equal(world.runtime.neuronBudget.promptTokens,100);
  assert.equal(world.runtime.neuronBudget.completionTokens,40);
  assert.equal(world.programmableAge.journal.at(-1).type,'SOFTWARE_SOURCE_READ');
});

test('the real JavaScript engine isolates the host, loads modules and interrupts runaway execution',()=>{
  const files={
    '/workspace/main.js':`import {values} from './library.js';
      export async function run(data){
        class Generator { *[Symbol.iterator]() { yield* values; } }
        return {answer:[...new Generator()].map(x=>x+data).reduce((a,b)=>a+b,0),
          host:[typeof fetch,typeof process,typeof require,typeof env,typeof WebAssembly]}; }`,
    '/workspace/library.js':'export const values=[1,2,3];',
    '/workspace/busy.js':'export function run(){while(true){}}',
    '/workspace/fault.js':'export function run(){throw new Error("Recorded error");}',
    '/workspace/forbidden.js':'import fs from "node:fs"; export function run(){return fs;}',
  };
  const exec=path=>executeGuest(machine,{path,entry:'run',input:4,readFile:name=>files[name]});
  assert.deepEqual(exec('/workspace/main.js'),{answer:18,host:Array(5).fill('undefined')});
  assert.throws(()=>exec('/workspace/busy.js'),/interrupt/i);
  assert.throws(()=>exec('/workspace/fault.js'),/Recorded error/);
  assert.throws(()=>exec('/workspace/forbidden.js'),/world path|module|file not found/i);
});

test('native software changes the actual climate, survives checkpoint recovery, and can be improved by another citizen',async()=>{
  const world=createSovereignGenesis({realEpochMs:0,seed:53}),[author,peer]=world.citizens;
  world.citizens=[author,peer];
  const main='/workspace/climate.js',tool='/workspace/generator.js';
  assert.equal(await host.turn(world,author,{action:'pass'}),false);
  assert.equal(world.programmableAge,undefined);
  await host.turn(world,author,{action:'read',path:sourcePath,goal:'Measure how long the valley can retain heat'});
  assert.match(host.context(world,author).project.files[0].text,/import|function/);
  await host.turn(world,author,edit(0,main,'export function step( {'));
  await host.turn(world,author,{action:'install',revision:1,path:main});
  assert.equal(world.programmableAge.installation,null);
  assert.equal(world.programmableAge.journal.at(-1).type,'SOFTWARE_FAILED');

  const helper=`export function develop({input,files}){
    if (!files[input.path]) throw Error('Read an existing module first');
    return {edits:[{path:input.path,source:'import {WORLD_MINUTES_PER_DAY} from "/source/world/constants.js"; export function step({environment,realm,frame}) { const temperatureC = '+input.temp+'; return {environment:{...environment,temperatureC},realm:{...realm,cycles:(realm.cycles??0)+1,to:frame.to,day:WORLD_MINUTES_PER_DAY}}; }'}]};
  }`;
  await host.turn(world,author,edit(1,tool,helper));
  await host.turn(world,author,{action:'tool',revision:2,path:tool,input:{path:main,temp:23.75}});
  assert.equal(world.programmableAge.versions.at(-1).authoring,tool);
  await host.turn(world,peer,{action:'read',path:main,goal:'Compare a cooler climate with the existing rule'});
  assert.match(host.context(world,peer).project.files[0].text,/23\.75/);
  await host.turn(world,author,{action:'install',revision:3,path:main});
  assert.equal(world.programmableAge.installation.revision,3);
  assert.notEqual(world.environment.temperatureC,23.75,'testing must not mutate canonical climate');
  advanceWorldTo(world,5000,{environmentStep:step});
  assert.equal(world.environment.temperatureC,23.75);
  assert.equal(world.programmableAge.realm.to,5);

  compactLedger(world,4);
  const checkpoint=await encodeWorldSnapshotParts(world,{binaryParts:true});
  const restored=await decodeWorldSnapshot(checkpoint.parts);
  assert.ok(verifyLedger(restored));
  assert.ok(publicWorld(restored).history.some(e=>e.label==='The Programmable Age begins'));
  assert.ok(publicWorld(restored).programmableAge.releases[0].changes.includes('temperatureC'));
  const [nextAuthor,nextPeer]=restored.citizens;
  const previousCycles=restored.programmableAge.realm.cycles;
  assert.equal(restored.programmableAge.installation.sourceImports['/source/world/constants.js'],sourceFiles['/source/world/constants.js']);
  const nextHost=createProgrammableHost(machine,{'/source/world/constants.js':'export const WORLD_MINUTES_PER_DAY=1;'},'changed-source');
  advanceWorldTo(restored,12000,{environmentStep:(w,from,to)=>nextHost.stepEnvironment(w,from,to,advanceEnvironment)});
  assert.equal(restored.environment.temperatureC,23.75,restored.programmableAge.installation.fault||'');
  assert.equal(restored.programmableAge.realm.day,1440);
  assert.ok(restored.programmableAge.realm.cycles>previousCycles);

  await host.turn(restored,nextPeer,edit(3,main,null));
  await host.turn(restored,nextAuthor,edit(3,main,'export function step(){ return {}; }'));
  assert.equal(restored.programmableAge.revision,4);
  assert.match(restored.programmableAge.projects[nextAuthor.id].feedback,/Workspace changed/);
  advanceWorldTo(restored,20000,{environmentStep:step});
  assert.equal(restored.environment.temperatureC,23.75,'installed revisions pin their dependencies');
  await host.turn(restored,nextPeer,{action:'remove',revision:4});
  advanceWorldTo(restored,30000,{environmentStep:step});
  assert.notEqual(restored.environment.temperatureC,23.75);
});

test('a later guest fault rejects its output and returns control to the canonical climate rule',async()=>{
  const world=createSovereignGenesis({realEpochMs:0}),[author]=world.citizens;
  await host.turn(world,author,{action:'read',path:sourcePath,goal:'Test the boundary conditions'});
  const path='/workspace/unstable.js';
  await host.turn(world,author,edit(0,path,`export function step({environment,realm,frame}){
    if(frame.delta>1)throw Error('Observed weather fault');
    return {environment,realm};
  }`));
  await host.turn(world,author,{action:'install',revision:1,path});
  advanceWorldTo(world,5000,{environmentStep:step});
  assert.equal(world.clock.worldMinute,5);
  assert.equal(world.programmableAge.installation.fault,'Observed weather fault');
  assert.ok(world.ledger.some(event=>event.type==='WORLD_RULE_FAULT'));
});

test('a guest kernel replaces the native simulation across unrelated domains and survives SQLite recovery',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),world=instance.world;
  const [actor,other]=world.citizens,objectId=world.objects[0].id,path='/workspace/world.js';
  const now=world.clock.realEpochMs;
  await host.turn(world,actor,{action:'read',path:sourcePath,goal:'Create our own calendar, public treasury and evolution'});
  const program=`import {WORLD_MINUTES_PER_DAY} from '/source/world/constants.js';
    export function stepWorld({frame,views,realm}) {
      const edits=[{path:['environment','temperatureC'],value:31},{path:['citizens',1,'body','health'],value:63},
        {path:['citizens',1,'position'],value:{x:12,y:15}},
        {path:['citizens',1,'cognition','kernelOrigin'],value:'guest'},
        {path:['currencySystems'],value:[{id:'credits',supply:1234}]},
        {path:['timeLaws'],value:{hoursPerDay:11,period:WORLD_MINUTES_PER_DAY}},
        {path:['presentation'],value:{frame:{width:1,height:1,rgba:'/wAA/w=='}}}];
      if(!realm.didRemove)edits.push({path:['objects',0],remove:true});
      return {baseline:false,edits,reads:[{path:['currencySystems',0,'supply']}],
        realm:{didRemove:true,elapsed:(realm.elapsed||0)+frame.delta,observed:views[0]?.value??null}};
    }`;
  await host.turn(world,actor,edit(0,path,program));
  await host.turn(world,actor,{action:'install',scope:'world',revision:1,path,reads:[{path:['citizens',1,'body']}]});
  assert.equal(world.programmableAge.installation.scope,'world');
  assert.equal(other.body.health,100,'installation trial leaves canonical state intact');
  assert.equal(world.objects[0].id,objectId);
  const biologicalAge=other.body.ageMinutes;
  await advanceWorldWithGuest(world,now+12000,30,360,{maxSegments:1},host);
  assert.equal(world.clock.worldMinute,12);
  assert.equal(other.body.ageMinutes,biologicalAge,'the guest owns physical and biological advancement');
  assert.equal(other.body.health,63);
  assert.deepEqual(other.position,{x:12,y:15});
  assert.equal(other.cognition.kernelOrigin,'guest');
  assert.ok(!world.objects.some(object=>object.id===objectId));
  assert.deepEqual(world.currencySystems,[{id:'credits',supply:1234}]);
  assert.equal(world.timeLaws.hoursPerDay,11);
  assert.deepEqual(publicWorld(world).presentation.frame,{width:1,height:1,rgba:'/wAA/w=='});
  assert.ok(publicWorld(world).programmableAge.installation.changes.includes('currencySystems'));
  await instance.persist({forceSeal:true});
  const {instance:restored}=await wake(storage);
  const recovered=restored.world;
  await advanceWorldWithGuest(recovered,now+20000,30,360,{maxSegments:1},host);
  assert.equal(recovered.clock.worldMinute,20);
  assert.equal(recovered.programmableAge.realm.elapsed,20);
  assert.equal(recovered.programmableAge.realm.observed,1234);
  assert.equal(recovered.currencySystems[0].supply,1234);
  assert.ok(verifyLedger(recovered));
  await host.turn(recovered,recovered.citizens[0],{action:'remove',revision:1});
  advanceWorldTo(recovered,now+25000);
  assert.equal(recovered.clock.worldMinute,25);
  assert.notEqual(recovered.citizens[1].body.ageMinutes,biologicalAge);
});

test('an invalid guest transaction rolls back its changes and leaves the clock and private account data under host control',async()=>{
  const world=createSovereignGenesis({realEpochMs:0}),[actor]=world.citizens,path='/workspace/rejected.js';
  actor.externalId='private-host-identity';
  await host.turn(world,actor,{action:'read',path:sourcePath,goal:'Check the state transaction boundary'});
  await host.turn(world,actor,edit(0,path,`export function stepWorld({frame,views}) {
    if(JSON.stringify(views).includes('private-host-identity'))throw Error('Host identity exposed');
    return {baseline:false,edits:[
      {path:['uncommittedInnovation'],value:1},
      ...(frame.from>0?[{path:['citizens',0,'body'],value:null}]:[])
    ]};
  }`));
  await host.turn(world,actor,{action:'install',scope:'world',revision:1,path,reads:[{path:['citizens',0]}]});
  assert.equal(world.programmableAge.installation.scope,'world');
  world.clock.worldMinute=1;
  await advanceWorldWithGuest(world,5000,30,360,{maxSegments:1},host);
  assert.equal(world.uncommittedInnovation,undefined);
  assert.equal(actor.externalId,'private-host-identity');
  assert.ok(actor.body);
  assert.match(world.programmableAge.installation.fault,/Citizen record/);
  assert.ok(world.clock.worldMinute>1);
  assert.ok(verifyLedger(world));

  await host.turn(world,actor,edit(1,path,`export function stepWorld(){return {baseline:false,edits:[{path:['ledgerBaseSeq'],value:0}]};}`));
  await host.turn(world,actor,{action:'test',scope:'world',revision:2,path});
  assert.match(world.programmableAge.projects[actor.id].feedback,/execution host/);
});

test('a running kernel can write and install its own successor at the next simulation pulse',async()=>{
  const world=createSovereignGenesis({realEpochMs:0}),[actor]=world.citizens;
  const path='/workspace/author.js',next='/workspace/next.js';
  await host.turn(world,actor,{action:'read',path:sourcePath,goal:'Create a program that rewrites our own laws'});
  const successor=`export function stepWorld(){return {baseline:false,edits:[{path:['governance'],value:{voices:7}}]};}`;
  await host.turn(world,actor,edit(0,path,`export function stepWorld({revision}){
    return {baseline:false,edits:[{path:['governance'],value:{voices:2}}],software:{revision,
      edits:[{path:${JSON.stringify(next)},source:${JSON.stringify(successor)}}],
      install:{path:${JSON.stringify(next)}}}};
  }`));
  await host.turn(world,actor,{action:'install',scope:'world',revision:1,path});
  await advanceWorldWithGuest(world,1000,30,360,{maxSegments:1},host);
  assert.equal(world.governance.voices,2);
  assert.equal(world.programmableAge.installation.path,next);
  assert.equal(world.programmableAge.versions.at(-1).authoring,path);
  assert.equal(world.programmableAge.installation.applied,0);
  await advanceWorldWithGuest(world,2000,30,360,{maxSegments:1},host);
  assert.equal(world.governance.voices,7);
  assert.equal(world.programmableAge.installation.applied,1);
  assert.ok(verifyLedger(world));
});


test('a Durable Object exposes only committed source across a storage wake',async t=>{
  const storage=sqliteStorage();
  t.after(()=>storage.db.close());
  const {instance}=await wake(storage);
  const world=instance.world,actor=world.citizens[0],path='/workspace/shared.js';
  const source='export const inventory = new Map();';
  await host.turn(world,actor,{action:'read',path:sourcePath,goal:'Give researchers a shared inventory'});
  await host.turn(world,actor,edit(0,path,source));
  const hash=world.programmableAge.files[path];
  const request=()=>new Request(`https://cymonia.internal/world/age/source/${hash}`);
  assert.equal((await instance.fetch(request())).status,404);
  await instance.persist({forceSeal:true});
  const {instance:restored}=await wake(storage);
  const response=await restored.fetch(request());
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ok:true,hash,source});
});


test('the asynchronous executor applies each result at its own world boundary and tolerates transport outages',async()=>{
  const world=createSovereignGenesis({realEpochMs:0,seed:53}),[actor]=world.citizens;
  world.citizens=[actor];
  let available=true;
  const remote=createProgrammableHost(null,sourceFiles,'source-fixture',{async dispatch(invocation){
    await Promise.resolve();
    if(!available)throw Object.assign(new Error('Executor unavailable'),{transient:true});
    const value=executeGuest(machine,{...invocation,readFile:path=>invocation.files[path]??sourceFiles[path]});
    return {value,imports:{}};
  }});
  const path='/workspace/async-rule.js';
  await remote.turn(world,actor,{action:'read',path:sourcePath,goal:'Track the time of each executed change'});
  await remote.turn(world,actor,edit(0,path,`export function step({environment,realm,frame}){
    return {environment:{...environment,temperatureC:25},realm:{...realm,frames:[...(realm.frames||[]),[frame.from,frame.to]]}};
  }`));
  await remote.turn(world,actor,{action:'install',revision:1,path});
  await advanceWorldWithGuest(world,65000,100,1000,{maxSegments:3},remote);
  const completed=world.clock.worldMinute;
  const frames=world.programmableAge.realm.frames;
  assert.equal(world.environment.temperatureC,25);
  assert.equal(frames[0][0],0);
  assert.equal(frames.at(-1)[1],completed);
  assert.ok(frames.every(([from],i)=>i===0||from===frames[i-1][1]));
  available=false;
  await advanceWorldWithGuest(world,(completed+1)*1000,100,1000,{maxSegments:1},remote);
  assert.equal(world.clock.worldMinute,completed+1);
  assert.equal(world.programmableAge.installation.fault,null);
  assert.notEqual(world.environment.temperatureC,25);
  available=true;
  await advanceWorldWithGuest(world,(completed+2)*1000,100,1000,{maxSegments:1},remote);
  assert.equal(world.environment.temperatureC,25);
});

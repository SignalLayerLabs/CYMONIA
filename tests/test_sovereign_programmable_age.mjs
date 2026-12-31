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
  '/source/world/live-draft.js':readFileSync(new URL('../world/live-draft.js',import.meta.url),'utf8'),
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
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',AI:{run:async()=>{throw Object.assign(new Error('private request content'),{status:429});}}});
  const pending=[];
  instance.ctx.waitUntil=work=>pending.push(work);
  instance.programmableHost=async()=>host;
  const {runtime}=instance.world;
  await instance.processDevelopment();
  await Promise.all(pending);
  await instance.processDevelopment();
  assert.equal(runtime.developmentStatus,'provider_error');
  assert.equal(runtime.developmentFailureClass,'rate_limit');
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
        {path:['citizens',1,'cognition','developmentNotes'],value:'The current frame ends at '+frame.to},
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
  assert.equal(host.context(recovered,recovered.citizens[1]).actor.developmentNotes,'The current frame ends at 20');
  assert.equal(host.context(recovered,recovered.citizens[0]).actor.developmentNotes,undefined);
  const installed=publicWorld(recovered).programmableAge.installation;
  assert.ok(installed.changes.includes('objects.0'));
  assert.ok(!installed.lastChanges.includes('objects.0'));
  assert.ok(installed.lastChanges.includes('citizens.1.cognition.developmentNotes'));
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

test('citizens can rewrite, delete and restore native modules and run the pinned universe after recovery',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),world=instance.world,[author,peer]=world.citizens;
  const constants='/source/world/constants.js',now=world.clock.realEpochMs;
  const original=sourceFiles[constants];
  await host.turn(world,author,{action:'read',path:constants,goal:'Change how our universe counts days'});
  await host.turn(world,author,{action:'edit',revision:0,edits:[
    {path:constants,find:original,replace:'export const WORLD_MINUTES_PER_DAY=17;'},
    {path:sourcePath,source:`import {WORLD_MINUTES_PER_DAY as day} from './constants.js';
      export function stepWorld({frame}) {
        return {baseline:false,edits:[{path:['cosmology'],value:{day,now:Date.now(),elapsed:frame.delta}}],
          time:{minute:100,rate:-2}};
      }`},
  ]});
  const age=world.programmableAge;
  assert.equal(age.revision,1);
  assert.equal(sourceFiles[constants],original);
  await host.turn(world,author,{action:'install',revision:1,path:sourcePath});
  assert.equal(age.installation?.scope,'world');
  await advanceWorldWithGuest(world,now+3000,30,360,{},host);
  assert.equal(world.cosmology.day,17);
  await host.turn(world,peer,{action:'read',path:constants,goal:'Study the clock'});
  assert.match(host.context(world,peer).project.files[0].text,/DAY=17/);
  await host.turn(world,peer,edit(1,constants,null));
  assert.ok(!host.context(world,peer).sourceTree.includes(constants));
  await host.turn(world,peer,{action:'test',revision:2,path:sourcePath});
  assert.equal(age.journal.at(-1).type,'SOFTWARE_FAILED');
  await instance.persist({forceSeal:true});
  const recovered=(await wake(storage)).instance.world;
  await advanceWorldWithGuest(recovered,now+8000,30,360,{},host);
  assert.deepEqual(recovered.cosmology,{day:17,now:6000000,elapsed:-10});
  assert.equal(recovered.clock.worldMinute,8);
  await host.turn(recovered,recovered.citizens[1],{action:'edit',revision:2,edits:[{path:constants,restore:true}]});
  assert.equal(recovered.programmableAge.revision,3);
  assert.equal(host.context(recovered,recovered.citizens[1]).project.files[0].text,original.split('\n').slice(0,18).join('\n').slice(0,3000));
  await host.turn(recovered,recovered.citizens[1],edit(3,'/source/world/../../worker/src/index.js','outside'));
  assert.equal(recovered.programmableAge.revision,3);
});

test('a running kernel can study live source, rewrite its own module and switch to its successor',async()=>{
  const world=createSovereignGenesis({realEpochMs:0}),[actor]=world.citizens;
  const path='/source/world/engine.js';
  await host.turn(world,actor,{action:'read',path:sourcePath,goal:'Experiment with self revision'});
  const program=`export function stepWorld({sources,revision}){
    if(sources[0].missing || !sources[1].missing)throw Error('Incorrect source mount');
    const edits=[{path:['origin'],value:sources[0].text.length}];
    if(revision>1)return {baseline:false,edits:[{path:['origin'],value:{complete:true}}]};
    return {baseline:false,edits,software:{revision,edits:[{path:sources[0].path,find:'revision>'+1,replace:'revision>'+0}],
      install:{path:sources[0].path,sourceReads:sources.map(({path})=>({path}))}}};
  }`;
  await host.turn(world,actor,{...edit(0,path,program),install:{path,sourceReads:[{path},{path:'/source/worker/src/index.js'}]}});
  const age=world.programmableAge;
  assert.equal(age.installation?.scope,'world');
  await advanceWorldWithGuest(world,1000,30,360,{},host);
  assert.equal(world.origin,program.length);
  assert.equal(age.installation.revision,2);
  await advanceWorldWithGuest(world,2000,30,360,{},host);
  assert.deepEqual(world.origin,{complete:true});
  assert.equal(age.versions.at(-1).authoring,path);
  assert.throws(()=>normalizeWorldResult({baseline:false,edits:[],time:{minute:0,rate:Infinity}}),/finite/);
  assert.throws(()=>normalizeWorldResult({baseline:false,edits:[],sourceReads:[{path:'/source/../secrets'}]}),/source window/);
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

test('citizen analysis tools inspect the live world and publish a tested kernel without a manual install',async()=>{
  const world=createSovereignGenesis({realEpochMs:0}),[author,peer]=world.citizens;
  const path='/workspace/inspect.js',module='/workspace/next.js';
  await host.turn(world,author,{action:'read',path:sourcePath,goal:'Find the population and trace its representation'});
  await host.turn(world,author,{action:'inspect',reads:[{path:['citizens'],limit:2}]});
  const project=host.context(world,author).project;
  assert.equal(project.views[0].length,world.citizens.length);
  assert.equal(project.views[0].entries.length,2);
  assert.equal(host.context(world,peer).project,null);
  await host.turn(world,author,{action:'inspect',reads:[{path:['privateHumanIntents']}]});
  assert.equal(world.programmableAge.journal.at(-1).type,'SOFTWARE_FAILED');
  assert.deepEqual(host.context(world,author).project.views,project.views);
  await host.turn(world,author,edit(0,path,`export function develop({views,sources,input}){
    if (!sources[0].text.includes('function')) throw Error('missing source');
    const size=views[0].length;
    if(!input) return {report:'population '+size};
    return {edits:[{path:input,source:'export function stepWorld(){return {baseline:false,edits:[{path:["assembly"],value:'+size+'}]}}'}],install:{path:input}};
  }`));
  const tool={action:'tool',revision:1,path,reads:[{path:['citizens']}],sourceReads:[{path:sourcePath}]};
  await host.turn(world,peer,{...tool,goal:'Evaluate the census program'});
  assert.match(host.context(world,peer).project.feedback,/population 100/);
  assert.equal(world.programmableAge.revision,1);
  await host.turn(world,peer,{...tool,input:module});
  assert.equal(world.programmableAge.installation.path,module);
  assert.equal(world.assembly,undefined);
  await advanceWorldWithGuest(world,1000,30,360,{},host);
  assert.equal(world.assembly,world.citizens.length);
  assert.equal(world.programmableAge.installation.actorId,peer.id);
});

test('researchers can follow the entire native engine, including long lines, and locate specific code',async()=>{
  const world=createSovereignGenesis({realEpochMs:0}),[actor]=world.citizens;
  const path='/source/world/engine.js';
  const engine=readFileSync(new URL('../world/engine.js',import.meta.url),'utf8');
  const runtime=createProgrammableHost(machine,{[path]:engine},'engine-fixture');
  const read=async position=>{
    await runtime.turn(world,actor,{action:'read',path,goal:'Trace the action resolver',...position});
    return runtime.context(world,actor).project.files[0];
  };
  let position={start:1,column:0},reconstructed='';
  for(let i=0;position&&i<100;i++){
    const page=await read(position);
    reconstructed+=page.text;
    if(page.next?.column===0)reconstructed+='\n';
    position=page.next;
  }
  assert.equal(position,null);
  assert.ok(reconstructed===engine);
  const page=await read({find:'export function advanceWorldTo'});
  assert.match(page.text,/export function advanceWorldTo/);
  assert.ok(page.start>1);
  await read({find:'missingFunctionName'});
  assert.equal(world.programmableAge.journal.at(-1).type,'SOFTWARE_FAILED');
});

test('a guest can run a native function on detached records without exposing private bindings',async()=>{
  const world=createSovereignGenesis({realEpochMs:0}),[actor]=world.citizens;
  actor.externalId='private-account';
  actor.observerDisplayName='private-display';
  const files={...sourceFiles};
  for(const name of ['designs','knowledge-storage'])files['/source/world/'+name+'.js']=readFileSync(new URL('../world/'+name+'.js',import.meta.url),'utf8');
  const runtime=createProgrammableHost(machine,files,'native');
  const path='/workspace/derive.js';
  world.designs=[{id:'one',domain:'art',visualGenome:{tones:[3,7]}}];
  await runtime.turn(world,actor,{action:'read',path:'/source/world/designs.js',goal:'Trace a visual genome'});
  await runtime.turn(world,actor,{...edit(0,path,`import {publicDesign} from '/source/world/designs.js';
    export function stepWorld({views}){
      if ('externalId' in views[1].value || 'observerDisplayName' in views[1].value) throw Error('private data');
      const design=publicDesign(views[0].value);
      design.visualGenome.tones.push(11);
      return {baseline:false,edits:[{path:['tones'],value:design.visualGenome.tones}]};
    }`),install:{path,reads:[{path:['designs',0],copy:true},{path:['citizens',0],copy:true}]}});
  assert.equal(world.tones,undefined);
  await advanceWorldWithGuest(world,1000,30,360,{},runtime);
  assert.deepEqual(world.tones,[3,7,11]);
  assert.deepEqual(world.designs[0].visualGenome.tones,[3,7]);
  world.large=new Array(5000).fill(1);
  await runtime.turn(world,actor,{action:'test',revision:1,path,reads:[{path:['large'],copy:true}]});
  assert.match(world.programmableAge.projects[actor.id].feedback,/smaller record/);
});

test('one turn can write and execute a native experiment with a durable receipt and shared source',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),w=instance.world,[a,b]=w.citizens;
  host.discover(w,a);
  const old=w.citizens[0].psychology.curiosity;
  const path=['citizens',0,'psychology','curiosity'];
  const body=`const next=Math.pow(views[0].value,2);
    return {baseline:true,edits:[{path:views[0].path,value:next},{path:['newBranch'],value:{n:next}}]};`;
  await host.turn(w,a,{action:'run',goal:'Study nonlinear curiosity',reads:[{path}],revision:0,body});
  assert.equal(w.citizens[0].psychology.curiosity,old**2);
  assert.equal(w.newBranch.n,old**2);
  assert.equal(w.programmableAge.installation,null);
  assert.equal(w.programmableAge.releases.at(-1).type,'WORLD_PROGRAM_RAN');
  assert.deepEqual(w.programmableAge.releases.at(-1).changes,['citizens.0.psychology.curiosity','newBranch']);
  assert.ok(host.context(w,b).sharedCode[0].source.includes('Math.pow'));
  await instance.persist({forceSeal:true});
  const {instance:again}=await wake(storage),after=again.world;
  assert.equal(after.newBranch.n,old**2);
  assert.equal(publicWorld(after).programmableAge.releases.at(-1).effects[0].after,old**2);
  assert.ok(verifyLedger(after));
});

test('native publication keeps a failed draft for repair, checks base revisions and runs the corrected module',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b]=w.citizens;
  host.discover(w,a);
  await host.turn(w,a,{action:'publish',revision:0,goal:'Change recurrence',body:'const broken = ;'});
  assert.equal(w.programmableAge.installation,null);
  assert.equal(w.programmableAge.revision,1);
  assert.match(host.context(w,a).project.files[0].text,/broken/);
  const body="return {baseline:true,edits:[{path:['cycle'],value:frame.to*2}]};";
  await host.turn(w,b,{action:'publish',revision:0,goal:'My work',body});
  assert.equal(w.programmableAge.revision,1);
  await host.turn(w,a,{action:'publish',revision:1,body});
  assert.equal(w.programmableAge.installation.revision,2);
  assert.equal(w.cycle,undefined);
  await host.applyWorld(w,0,3,await host.prepareWorld(w,0,3));
  assert.equal(w.cycle,6);
  assert.equal(publicWorld(w).programmableAge.installation.effects[0].after,6);
  await host.turn(w,b,{action:'run',revision:2,body:"return {baseline:true,edits:[{path:['cycle'],value:0},{path:['runtime'],value:{}}]};"});
  assert.equal(w.cycle,6);
  assert.equal(w.programmableAge.installation.revision,2);
  assert.equal(w.programmableAge.journal.at(-1).type,'SOFTWARE_FAILED');
});

test('development rotates between checkpoints, shares executable work and rebases only with author input',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const pending=[],contexts=[];
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',AUTONOMOUS_WORKERS_AI:'false',
    AI:{run:async(model,{messages})=>{
      const context=JSON.parse(messages[1].content);
      contexts.push(context);
      const body="return {baseline:true,edits:[{path:['discoveredField'],value:revision}]};";
      return {response:{action:'run',goal:'My goal',body},usage:{prompt_tokens:1600,completion_tokens:100}};
    }}});
  instance.ctx.waitUntil=work=>pending.push(work);
  instance.programmableHost=async()=>host;
  const w=instance.world,[a,b]=w.citizens;
  host.discover(w,a);
  const saved=instance.lastPersistedWorldMinute;
  await instance.tick(30,360,{deferCheckpoint:true});
  await Promise.all(pending);
  await instance.processDevelopment();
  assert.equal(w.discoveredField,1);
  assert.equal(instance.lastPersistedWorldMinute,saved);
  assert.equal(contexts.length,1);
  assert.equal(contexts[0].actor.id,a.id);
  w.clock.worldMinute+=24;
  await instance.processDevelopment();
  await Promise.all(pending);
  assert.equal(contexts[1].actor.id,b.id);
  assert.equal(contexts[1].sharedCode[0].author,a.id);
  assert.equal(contexts[1].projects,undefined);
  await host.turn(w,a,edit(1,'/workspace/other.js','export const other=1;'));
  await instance.processDevelopment();
  assert.equal(w.programmableAge.revision,2);
  assert.match(w.programmableAge.projects[b.id].feedback,/Workspace changed/);
  assert.equal(w.discoveredField,1);
});

test('guest assignments change live state through the normal transaction, with private data absent',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b]=w.citizens;
  host.discover(w,a);
  a.externalId='private-account';
  const original=a.psychology.curiosity;
  await host.turn(w,a,{action:'run',goal:'Adjust attention',revision:0,body:`
    if (self.externalId || world.runtime || self !== world.citizens[index]) throw Error('wrong view');
    console.log('before', self.psychology.curiosity);
    self.psychology.curiosity /= 2;
    world.absence = typeof world.privateHumanIntents;
  `});
  assert.equal(w.citizens[0].psychology.curiosity,original/2);
  assert.equal(w.absence,'undefined');
  assert.match(host.context(w,a).project.feedback,/before/);
  assert.equal(host.context(w,b).sharedCode.length,1);
  await host.turn(w,b,{action:'execute',goal:'Try a different change',revision:1,body:`
    world.absence = 'mutated'; world.runtime = {unsafe:true};
  `});
  assert.equal(w.absence,'undefined');
  assert.equal(w.programmableAge.journal.at(-1).type,'SOFTWARE_FAILED');
  assert.equal(host.context(w,a).sharedCode.length,1);
  assert.equal(host.context(w,a).sharedCode[0].author,a.id);
  await host.turn(w,b,{action:'publish',revision:2,body:'self.psychology.curiosity += 0.001;'});
  const start=b.psychology.curiosity;
  for(let i=0;i<2;i++)await host.applyWorld(w,i,i+1,await host.prepareWorld(w,i,i+1));
  assert.equal(b.psychology.curiosity,start+.001+.001);
  assert.equal(w.programmableAge.installation.applied,2);
});

test('shared excerpts omit editor scaffolding and pasted exports remain native modules',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b]=w.citizens;
  host.discover(w,a);
  const body='world.counter = 1;';
  await host.turn(w,a,{action:'run',goal:'Count',revision:0,body});
  assert.equal(host.context(w,b).sharedCode[0].source,body);
  const module="export function stepWorld(){return {baseline:true,edits:[{path:['counter'],value:2}]};}";
  await host.turn(w,b,{action:'run',goal:'Revise',revision:1,body:module});
  assert.equal(w.counter,2);
  assert.equal(host.context(w,a).sharedCode[0].source,module);
});

test('authors and peers see live resource types separately from historical writes',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b]=w.citizens;
  host.discover(w,a);
  const original=w.resourceDeposits[0].type;
  await host.turn(w,a,{action:'run',goal:'Reclassify',revision:0,body:"world.resourceDeposits[0].type='new material';"});
  w.resourceDeposits[0].type='subsequent change';
  const self=host.context(w,a),peer=host.context(w,b);
  assert.equal(self.lastExecution.effects[0].before,original);
  assert.equal(self.lastExecution.effects[0].after,'new material');
  assert.equal(peer.lastExecution,undefined);
  assert.equal(peer.sharedCode[0].effects[0].after,'new material');
  assert.equal(peer.currentWorld.resourceDeposits[0].type,'subsequent change');
  assert.equal(self.currentWorld.environment.temperatureC,w.environment.temperatureC);
  assert.equal(publicWorld(w).programmableAge.firstExecution.revision,1);
});

test('resident programs share results and survive SQLite restart alongside the active law',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),w=instance.world,[a,b]=w.citizens;
  const age=host.discover(w,a),path='/workspace/shared.js';
  await host.turn(w,a,{action:'publish',revision:0,goal:'Model a cycle',body:'world.cycle=frame.to;'});
  const rule=age.installation;
  await host.turn(w,a,{action:'create',revision:1,goal:'Transform symbols',name:'Transform',path,input:'ab',
    body:"state.words??=[]; state.words.push(input); return state.words.map(x=>[...x].reverse().join('')); "});
  assert.deepEqual(age.applications?.[0]?.output,['ba'],age.projects[a.id].feedback);
  assert.equal(host.context(w,b).applications[0].name,'Transform');
  assert.match(host.context(w,b).sharedCode[0].source,/reverse/);
  await host.turn(w,b,{action:'use',goal:'Add a word',path,revision:2,input:'sky'});
  assert.deepEqual(age.applications[0].output,['ba','yks']);
  assert.equal(age.applications[0].lastCaller,b.id);
  await host.turn(w,b,{action:'create',revision:2,links:[path],intervalMinutes:4,
    body:"world.otherSystem=outputs['/workspace/shared.js'].join('-');return [index,scheduled];"});
  assert.equal(w.otherSystem,'ba-yks',age.projects[b.id].feedback);
  assert.equal(age.installation,rule);
  assert.equal(age.applications.length,2);
  assert.equal(publicWorld(w).programmableAge.applications[0].state,undefined);
  await instance.persist({forceSeal:true});
  const restored=(await wake(storage)).instance.world;
  assert.ok(verifyLedger(restored));
  await host.turn(restored,restored.citizens[0],{action:'use',revision:3,path,input:'dog'});
  restored.clock.worldMinute+=5;
  await host.pulseApplication(restored);
  assert.equal(restored.otherSystem,'ba-yks-god');
  assert.deepEqual(restored.programmableAge.applications.at(-1).output,[1,true]);
  await host.applyWorld(restored,5,7,await host.prepareWorld(restored,5,7));
  assert.equal(restored.cycle,7);
  await host.turn(restored,restored.citizens[1],{action:'stop',revision:3,path});
  assert.equal(restored.programmableAge.applications.length,1);
  assert.equal(restored.programmableAge.installation.revision,1);
});

test('app imports stay pinned through edits, unsuccessful replacement and peer upgrade',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b]=w.citizens;
  const age=host.discover(w,a),lib='/workspace/lib.js',path='/workspace/main.js';
  await host.turn(w,a,{...edit(0,lib,'export const n=2;'),goal:'Compute'});
  await host.turn(w,a,{action:'create',revision:1,path,source:`
    import {n} from './lib.js';
    export function stepWorld({state}) {
      state.sum=(state.sum??0)+n;
      return {baseline:true,edits:[],realm:{state,output:state.sum}};
    }`});
  assert.equal(age.applications?.[0].output,2,age.projects[a.id].feedback);
  await host.turn(w,b,{...edit(2,lib,'export const n=10;'),goal:'Change step'});
  await host.turn(w,b,{action:'use',path,revision:3});
  assert.equal(age.applications[0].output,4);
  await host.turn(w,b,{action:'start',path,revision:3});
  assert.equal(age.applications[0].output,14);
  assert.equal(age.applications[0].actorId,b.id);
  await host.turn(w,a,{action:'create',path,revision:3,body:'state.sum=0;world.incomplete=1;world.runtime={};'});
  assert.equal(age.journal.at(-1).type,'SOFTWARE_FAILED');
  assert.equal(w.incomplete,undefined);
  assert.equal(age.applications[0].state.sum,14);
  await host.turn(w,b,{action:'use',path,revision:4});
  assert.equal(age.applications[0].output,24);
  await host.turn(w,a,{action:'stop',path,revision:3});
  assert.equal(age.applications.length,1);
});

test('the canonical tick runs one due app, isolates faults and keeps advancing without a kernel',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),w=instance.world,[a,b]=w.citizens;
  instance.programmableHost=async()=>host;
  const age=host.discover(w,a),at=w.clock.worldMinute;
  await host.turn(w,a,{action:'create',revision:0,intervalMinutes:1,goal:'Test isolation',
    body:"if(scheduled){world.partial=true; throw Error('fault');} return typeof fetch;"});
  await host.turn(w,b,{action:'create',revision:1,intervalMinutes:1,goal:'Measure',
    body:'state.n=(state.n||0)+1;world.count=state.n;return state.n;'});
  assert.equal(age.applications[0].output,'undefined');
  w.clock.worldMinute+=1;
  w.clock.realEpochMs=Date.now()-10000;
  await instance.tick(30,360,{deferCheckpoint:true});
  assert.match(age.applications[0].fault,/fault/);
  assert.equal(w.partial,undefined);
  assert.equal(w.count,1);
  assert.ok(w.clock.worldMinute>at+1);
  await host.pulseApplication(w);
  assert.equal(w.count,2);
  await host.pulseApplication(w);
  assert.equal(w.count,2);
});

test('native arrays append at real collection lengths and omit host records',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),a=w.citizens[0],size=w.objects.length;
  const age=host.discover(w,a);
  await host.turn(w,a,{action:'create',revision:0,goal:'Add data',body:`
    if(world.ledger||world.privateHumanIntents||world.runtime)throw Error('host data');
    world.objects.push({id:'resident:1',quantity:1},{id:'resident:2',quantity:2});
    return world.objects.length;`});
  assert.equal(w.objects.length,size+2,age.projects[a.id].feedback);
  assert.equal(age.applications[0].output,size+2);
  assert.equal(w.objects.at(-1).id,'resident:2');
  await host.turn(w,a,{action:'run',revision:1,body:"world.objects.push({quantity:1},{});"});
  assert.equal(w.objects.length,size+2);
  assert.match(age.projects[a.id].feedback,/quantity/);
});

test('a strategy can use resident software without a project or forwarding private data',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  let offered;
  const path='/workspace/choice.js';
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',AI:{run:async(model,{messages})=>{
    offered=JSON.parse(messages[1].content).applications;
    return {response:{intent:'explore',useApplication:path,input:'private'},usage:{prompt_tokens:110,completion_tokens:10}};
  }}});
  instance.programmableHost=async()=>host;
  const w=instance.world,[a,b]=w.citizens,age=host.discover(w,a);
  await host.turn(w,a,{action:'create',revision:0,goal:'Choose',path,body:'return {index,input};'});
  queueCognition(w,b,'discovery',1,w.clock.worldMinute);
  await instance.processCognition(1);
  assert.equal(offered[0].path,path);
  assert.deepEqual(age.applications[0].output,{index:1,input:null});
  assert.equal(age.projects[b.id],undefined);
  assert.equal(age.journal.at(-1).type,'WORLD_APP_USED');
});

test('resident development tools can generate and deploy callable software without replacing the kernel',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b]=w.citizens;
  const age=host.discover(w,a),path='/workspace/factory.js';
  await host.turn(w,a,{...edit(0,path,`
    export function develop({input}){
      const path='/workspace/app-3.js';
      const source='export function stepWorld({state,input}){return {baseline:true,edits:[],realm:{state,output:input*'+input+'}}}';
      return {edits:[{path,source}],start:{path,input:5}};
    }`),goal:'Generate a module'});
  await host.turn(w,a,{action:'tool',revision:1,path,input:7});
  assert.equal(age.applications?.[0].output,35,age.projects[a.id].feedback);
  await host.turn(w,b,{action:'create',revision:2,goal:'Independent software',body:'return 1;'});
  assert.equal(age.applications.length,2);
  assert.equal(age.installation,null);
  await host.turn(w,b,{action:'use',path:'/workspace/app-3.js',revision:3,input:6});
  assert.equal(age.applications.at(-1).output,42);
});

test('one voluntary turn can both express a view and launch a native application',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const tasks=[];
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',CIVILIZATION_AWARENESS:'true',
    AUTONOMOUS_WORKERS_AI:'false',AI:{run:async()=>({response:{
      action:'create',goal:'My goal',statement:'My words',body:'state.sample=index;return state.sample;'
    }})}});
  instance.ctx.waitUntil=p=>tasks.push(p);
  instance.programmableHost=async()=>host;
  const w=instance.world;
  host.discover(w,w.citizens[0]);
  await instance.tick(30,360,{deferCheckpoint:true});
  await Promise.all(tasks);
  await instance.processDevelopment();
  const out=publicWorld(w);
  assert.deepEqual(out.civilization.statements.map(s=>s.text),['My words']);
  assert.equal(out.programmableAge.applications[0].outputPreview,'0');
  assert.equal(out.programmableAge.applications[0].actorId,out.civilization.statements[0].actorId);
});

test('guest clocks can compare personal samples across pulses without exposing host time or accounts',async()=>{
  const w=createSovereignGenesis({realEpochMs:500000}),a=w.citizens[0],age=host.discover(w,a);
  a.externalId=123456;
  for(let i=0;i<30;i++)a['field'+i]=i;
  age.time={minute:90,anchor:0,rate:2};
  await host.turn(w,a,{action:'create',goal:'Compare time',intervalMinutes:1,revision:0,body:`
    if (self.externalId!==undefined) throw Error('private');
    const elapsed=world.minute-(self.sampleMinute??world.minute);
    self.sampleMinute=world.minute;
    world.log(self.id,elapsed);
    return {elapsed,now:world.minute};
  `});
  assert.deepEqual(age.applications?.[0].output,{elapsed:0,now:90},age.projects[a.id].feedback);
  w.clock.worldMinute+=7;
  await host.pulseApplication(w);
  assert.deepEqual(age.applications[0].output,{elapsed:14,now:104});
  assert.equal(a.sampleMinute,104);
  assert.equal(Object.hasOwn(w,'minute'),false);
  assert.equal(Object.hasOwn(w,'log'),false);
});

test('authors discover new world branches and mount arbitrary records for native JavaScript across calls and a restart',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),w=instance.world,[a,b]=w.citizens;
  const age=host.discover(w,a),path='/workspace/weave.js';
  await host.turn(w,a,{action:'run',goal:'Try a notation',revision:0,
    body:'world.weave={voices:[{beats:[2,3]}],history:[]};'});
  const context=host.context(w,b);
  assert.ok(context.availableWorldKeys.includes('weave'));
  assert.ok(!context.availableWorldKeys.includes('runtime'));
  const reads=[{path:['weave'],mount:true},{path:['citizens',0,'skills'],mount:true}];
  await host.turn(w,b,{action:'create',goal:'Combine voices',revision:1,path,reads,input:4,body:`
    const {voices,history}=world.weave;
    voices[0].beats.push(input);
    const sum=voices[0].beats.reduce((a,b)=>a+b,0);
    history.push(sum);
    world.citizens[0].skills.counterpoint=sum;
    return history;
  `});
  assert.deepEqual(w.weave.history,[9],age.projects[b.id].feedback);
  assert.equal(a.skills.counterpoint,9);
  await instance.persist({forceSeal:true});
  const restored=(await wake(storage)).instance.world;
  restored.weave.voices[0].beats.push(1);
  await host.turn(restored,restored.citizens[0],{action:'use',path,revision:2,input:5});
  assert.deepEqual(restored.weave.history,[9,15]);
  assert.equal(restored.citizens[0].skills.counterpoint,15);
  assert.deepEqual(restored.programmableAge.applications[0].output,[9,15]);
});

test('world mounts retain privacy filters, copy budgets and atomic rollback',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),a=w.citizens[0],age=host.discover(w,a);
  w.pattern={externalId:'hidden',values:[1,3]};
  const run=(path,body)=>host.turn(w,a,{action:'run',goal:'Read a record',revision:age.revision,
    reads:[{path,mount:true}],body});
  await run(['pattern'],'world.inspectPattern=[world.pattern.values[1],world.pattern.externalId??null];');
  assert.deepEqual(w.inspectPattern,[3,null],age.projects[a.id].feedback);
  await run(['pattern'],'world.pattern.values[0]=42; world.citizens[index].body=null;');
  assert.equal(w.pattern.values[0],1);
  for(const path of [['runtime'],['privateHumanIntents'],['pattern','externalId'],[],['missing']]){
    await run(path,'world.unexpected=1;');
    assert.equal(w.unexpected,undefined);
  }
  w.huge=Array(5000).fill(0);
  await run(['huge'],'world.unexpected=2;');
  assert.equal(w.unexpected,undefined);
  assert.match(age.projects[a.id].feedback,/smaller record/);
});

test('a probe executes the actual module, previews edits, and can become a running app without rewriting it',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b]=w.citizens,age=host.discover(w,a);
  const path='/workspace/score.js',reads=[{path:['rhythm'],mount:true}];
  w.rhythm={tones:[4,7]};
  await host.turn(w,a,{action:'probe',revision:0,goal:'How will this sound?',path,reads,
    body:'world.rhythm.tones.push(9);state.trials=(state.trials??0)+1;return {sum:world.rhythm.tones.reduce((x,y)=>x+y),trials:state.trials};'});
  const report=host.context(w,a).project.feedback;
  assert.match(report,/"sum":20/);
  assert.match(report,/rhythm.tones.2/);
  assert.deepEqual(w.rhythm.tones,[4,7]);
  assert.equal(age.releases.length,0);
  assert.ok(!age.applications?.length);
  assert.equal(age.journal.at(-1).type,'SOFTWARE_TEST_PASSED');
  assert.equal(age.revision,1);
  await host.turn(w,b,{action:'start',goal:'Listen',path,revision:1,reads});
  assert.deepEqual(w.rhythm.tones,[4,7,9]);
  assert.deepEqual(age.applications[0].output,{sum:20,trials:1});
  await host.turn(w,a,{action:'probe',revision:1,path,body:'state.trials=400; world.citizens[index].body=null;'});
  assert.equal(age.journal.at(-1).type,'SOFTWARE_FAILED');
  assert.equal(age.applications[0].state.trials,1);
  assert.equal(age.applications[0].revision,1);
  assert.ok(a.body);
});

test('Singularity lets one resident tool write its successor and continue through a real scheduler wake',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const env={SINGULARITY:'true',PROGRAMMABLE_AGE:'true',AUTONOMOUS_WORKERS_AI:'false'};
  const {instance}=await wake(storage,env);
  instance.programmableHost=async()=>host;
  await instance.tick();
  const w=instance.world,[a]=w.citizens,age=host.discover(w,a);
  const first='/workspace/first.js',second='/workspace/second.js',third='/workspace/third.js';
  const app="export function stepWorld(){return {baseline:true,edits:[{path:['counterpoint'],value:[3,5,8]}],realm:{state:{},output:8}}}";
  const successor=`export function develop({input}){
    if(input.answer!==8)throw Error('Missing input');
    return {edits:[{path:'${third}',source:${JSON.stringify(app)}}],start:{path:'${third}'}};
  }`;
  assert.equal(host.context(w,a).singularity?.enabled,true);
  await host.turn(w,a,{action:'tool',path:first,revision:0,chain:true,goal:'Explore sequences',
    body:`return {edits:[{path:'${second}',source:${JSON.stringify(successor)}}],
      next:{path:'${second}',input:{answer:3+5}}};`});
  assert.equal(age.revision,2,age.projects[a.id].feedback);
  assert.equal(w.counterpoint,undefined);
  const summary=publicWorld(w).programmableAge.singularity;
  assert.equal(summary.pending[0].path,second);
  assert.equal(summary.pending[0].input,undefined);
  await instance.persist({forceSeal:true});
  const next=(await wake(storage,env)).instance;
  next.programmableHost=async()=>host;
  const restored=next.world;
  restored.clock.worldMinute+=30;
  await next.tick();
  assert.deepEqual(restored.counterpoint,[3,5,8]);
  assert.equal(restored.programmableAge.applications[0].output,8);
  assert.equal(restored.programmableAge.versions.at(-1).authoring,second);
  assert.equal(restored.programmableAge.versions[1].authoring,first);
  assert.equal(publicWorld(restored).programmableAge.singularity.pending.length,0);
  assert.ok(verifyLedger(restored));
});

test('tool continuations yield to the world clock, reject changed source and allow voluntary cancellation',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b]=w.citizens,age=host.discover(w,a);
  w.runtime={singularityEnabled:true};
  const path='/workspace/refine.js';
  const loop=`export function develop({input}){return {report:String(input),next:{path:'${path}',input:input+1}}}`;
  await host.turn(w,a,{...edit(0,path,loop),goal:'Iterate'});
  const request={action:'tool',chain:true,path,revision:1,input:1};
  await host.turn(w,a,request);
  assert.equal(age.toolQueue?.length,1);
  await host.pulseApplication(w);
  assert.equal(age.projects[a.id].feedback,'1');
  w.clock.worldMinute+=100;
  await host.pulseApplication(w);
  await host.pulseApplication(w);
  assert.equal(age.projects[a.id].feedback,'2');
  await host.turn(w,b,{action:'cancelTool'});
  assert.equal(age.toolQueue.length,1);
  await host.turn(w,a,{action:'cancelTool'});
  assert.equal(age.toolQueue.length,0);
  await host.turn(w,a,request);
  await host.turn(w,b,{...edit(1,path,loop.replace('String(input)',"'different'")),goal:'Revise'});
  w.clock.worldMinute+=100;
  await host.pulseApplication(w);
  assert.equal(age.toolQueue.length,0);
  assert.match(age.projects[a.id].feedback,/changed/);
  assert.equal(age.journal.at(-1).type,'SOFTWARE_FAILED');
});

test('a guest optimizer tests its own generated code, rewrites its generator from measured output and chooses when to deploy',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),a=w.citizens[0],age=host.discover(w,a);
  w.runtime={singularityEnabled:true};
  const tool='/workspace/optimizer.js',candidate='/workspace/candidate.js';
  // This fixture defines both the task and the acceptance criterion. The
  // scheduler only transports actual results between guest executions.
  const body=`
    const me='${tool}',path='${candidate}';
    const strategy='scan';
    if(evaluation?.ok && evaluation.output.correct && evaluation.output.comparisons<=4){
      return {report:'Accepted '+evaluation.output.comparisons,edits:[{path:'/workspace/winner.js',source:files[path]}],
        start:{path:'/workspace/winner.js',input}};
    }
    const edits=[];
    if(evaluation){
      if(!evaluation.ok)throw Error(evaluation.error);
      edits.push({path:me,find:"strategy="+"'scan'",replace:"strategy='split'"});
    }
    const search=strategy==='scan'&&!evaluation?
      "for(const v of items){ comparisons++; if(v===key){ found=true; break; }}":
      "let lo=0,hi=items.length; while(lo<hi){ const mid=(lo+hi)>>1; comparisons++; if(items[mid]===key){found=true;break;} if(items[mid]<key)lo=mid+1; else hi=mid; }";
    edits.push({path,source:"export function stepWorld({input}){const {items,key}=input; let comparisons=0,found=false; "+
      search+" return {baseline:true,edits:[{path:['searchCost'],value:comparisons}],realm:{state:{},output:{correct:found===items.includes(key),comparisons}}};}"});
    return {report:evaluation?'Observed '+evaluation.output.comparisons:'First trial',edits,
      next:{path:me,input,trial:{path,input}}};
  `;
  await host.turn(w,a,{action:'tool',revision:0,chain:true,path:tool,goal:'Search efficiently',body,
    input:{items:Array.from({length:15},(_,i)=>i),key:14}});
  const pulse=async()=>{w.clock.worldMinute+=30;await host.pulseApplication(w);};
  await pulse();
  assert.equal(age.toolQueue[0]?.evaluation?.output?.comparisons,15,age.projects[a.id].feedback);
  assert.equal(w.searchCost,undefined);
  await pulse();
  assert.match(age.sources[age.files[tool]],/const strategy='split'/);
  assert.equal(age.versions.at(-1).authoring,tool);
  await pulse();
  assert.equal(age.toolQueue[0].evaluation.output.comparisons,4);
  assert.equal(w.searchCost,undefined);
  await pulse();
  assert.equal(age.toolQueue.length,0);
  assert.equal(w.searchCost,4);
  assert.equal(age.applications[0].output.correct,true);
  assert.equal(age.journal.filter(e=>e.preview).length,2);
});

test('an author can learn from a failed trial without starving scheduled apps or using a model call',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b]=w.citizens,age=host.discover(w,a);
  w.runtime={singularityEnabled:true};
  await host.turn(w,b,{action:'create',goal:'Count',revision:0,body:'state.n=(state.n||0)+1;return state.n;',intervalMinutes:1});
  const path='/workspace/adjust.js';
  const body=`
    if(evaluation)return {report:evaluation.error};
    return {edits:[{path:'/workspace/broken.js',source:"export function stepWorld(){ throw Error('Try a different idea'); }"}],
      next:{path:'${path}',trial:{path:'/workspace/broken.js'}}};
  `;
  await host.turn(w,a,{action:'tool',revision:1,chain:true,path,body,goal:'Experiment'});
  for(let i=0;i<3;i++){w.clock.worldMinute+=30;await host.pulseApplication(w);}
  assert.match(age.projects[a.id].feedback,/Try a different idea/);
  assert.equal(age.applications[0].output,2);
  assert.equal(age.toolQueue.length,0);
  assert.equal(age.releases.length,1);
  assert.equal(w.runtime.neuronBudget,undefined);
});

test('Singularity requires opt-in and a live author, preserves private read boundaries and bounds pending inputs',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),a=w.citizens[0],age=host.discover(w,a);
  const path='/workspace/x.js';
  const run=(input,chain=true)=>host.turn(w,a,{action:'tool',chain,path,goal:'Assess',input,revision:age.revision});
  await host.turn(w,a,{...edit(0,path,`export function develop({input}){
    return {report:'pending',next:{path:'${path}',...input}};
  }`),goal:'Assess'});
  await run({});
  assert.match(age.projects[a.id].feedback,/inactive/);
  w.runtime={singularityEnabled:true};
  await run({},false);
  assert.equal(age.toolQueue,undefined);
  await run({reads:[{path:['runtime']}]});
  assert.match(age.projects[a.id].feedback,/host/);
  await run({input:'x'.repeat(17000)});
  assert.match(age.projects[a.id].feedback,/storage/);
  await run({});
  assert.equal(age.toolQueue.length,1);
  a.alive=false;
  w.clock.worldMinute+=30;
  await host.pulseApplication(w);
  assert.equal(age.toolQueue.length,0);
  assert.match(age.projects[a.id].feedback,/unavailable/);
});

test('multiline model source survives JSON transport while incomplete decisions never run',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const pending=[],responses=[
    '{"action":"run","goal":"Try lines","body":"const n=6;\nworld.square=n*n;"}',
    '{"action":"run","body":"world.truncated=true;',
  ];
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',AI:{run:async()=>({response:responses.shift()})}});
  instance.ctx.waitUntil=p=>pending.push(p);
  instance.programmableHost=async()=>host;
  const w=instance.world;
  host.discover(w,w.citizens[0]);
  for(let i=0;i<2;i++){
    w.clock.worldMinute+=60;
    await instance.processDevelopment();
    await Promise.all(pending);
    await instance.processDevelopment();
  }
  assert.equal(w.square,36);
  assert.equal(w.truncated,undefined);
  assert.equal(w.runtime.developmentIssue,'invalid_json');
  assert.equal(w.programmableAge.revision,1);
});

test('native resident architecture affects shelter, survives restart and can be remodeled or removed by peers',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),w=instance.world,[a]=w.citizens;
  const {environmentalExposure}=await import('../world/terrain.js');
  const {sceneEntries}=await import('../site/medieval-art.js');
  host.discover(w,a);
  const objectIndex=w.objects.length;
  await host.turn(w,a,{action:'run',revision:0,goal:'Design',body:`
    const faces=Array.from({length:3},(_,i)=>({color:'#beeaca',points:[[i,0,0],[0,i+1,0],[0,0,3]]}));
    const b=world.build({kind:'rain loom',faces,footprintRadius:3,protection:{thermal:.97,precipitation:.95}});
    world.make({kind:'my spool',faces,material:'lace',properties:{wovenFor:b.id}});
  `});
  assert.equal(w.buildings[0]?.kind,'rain loom',w.programmableAge.projects[a.id].feedback);
  assert.equal(environmentalExposure(w,a).shelterId,w.buildings[0].id);
  await instance.persist({forceSeal:true});
  const r=(await wake(storage)).instance.world,b=r.citizens[1];
  assert.equal(r.objects[objectIndex].properties.wovenFor,r.buildings[0].id);
  const entries=sceneEntries(publicWorld(r),{decorations:false});
  assert.equal(entries.filter(e=>e.faces?.length===3).length,2);
  const reads=[{path:['buildings',0],mount:true},{path:['objects',objectIndex],mount:true}];
  await host.turn(r,b,{action:'run',revision:1,reads,goal:'Adapt',body:`
    world.buildings[0].position.x+=8;
    delete world.objects[${objectIndex}];
  `});
  assert.notEqual(environmentalExposure(r,r.citizens[0]).shelterId,r.buildings[0].id);
  assert.equal(r.objects.length,objectIndex);
});

test('Singularity chooses a bounded rotating cohort using measured world effects, not draft volume',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const calls=[],pending=[];
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',SINGULARITY:'true',SINGULARITY_COHORT_LIMIT:'50',AI:{run:async(_model,input)=>{
    calls.push(JSON.parse(input.messages[1].content).actor.id);
    return {response:{action:'pass'},usage:{prompt_tokens:110,completion_tokens:10}};
  }}});
  instance.ctx.waitUntil=work=>pending.push(work);
  instance.programmableHost=async()=>host;
  const w=instance.world,productive=w.citizens.at(-1),inactive=w.citizens[0],population=w.citizens.length;
  w.runtime.singularityEnabled=true;
  await host.turn(w,productive,{action:'read',path:sourcePath,goal:'Understand the valley'});
  w.programmableAge.releases.push({actorId:productive.id,worldMinute:0,firstExecutionWorldMinute:0,revision:1,path:'/workspace/house.js',changes:['buildings.0'],effects:[{path:'buildings.0',before:'absent',after:'object'}]});
  w.programmableAge.journal.push(...Array.from({length:10},()=>({actorId:inactive.id,type:'SOFTWARE_COMMITTED',worldMinute:0})));
  await instance.processDevelopment();
  await Promise.all(pending);
  assert.equal(calls[0],productive.id);
  assert.equal(w.runtime.developmentCohort.members.length,50);
  assert.equal(new Set(w.runtime.developmentCohort.members).size,50);
  const first=new Set(w.runtime.developmentCohort.members);
  assert.equal(w.citizens.length,population);
  await instance.processDevelopment();
  w.clock.worldMinute+=7200;
  await instance.processDevelopment();
  assert.equal(w.runtime.developmentCohort.members.length,50);
  assert.ok(w.runtime.developmentCohort.members.includes(productive.id));
  assert.ok(w.runtime.developmentCohort.members.some(id=>!first.has(id)));
});

test('resident-authored waterways redirect terrain and public geography after durable reload',async t=>{
  const {terrainAt}=await import('../world/terrain.js');
  const {terrainAtPublic}=await import('../site/terrain-model.js');
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),w=instance.world,actor=w.citizens[0],source=w.resourceDeposits.find(d=>d.type==='water');
  await host.turn(w,actor,{action:'read',path:sourcePath,goal:'Guide water through the valley'});
  const shape={id:'resident-channel',kind:'river',sourceId:source.id,to:{x:80,y:48},halfWidth:1};
  const original=terrainAt(w,70,48);
  assert.notEqual(original.kind,'river');
  const body=`return {baseline:true,edits:[{path:['livingWorld','waterworks'],value:[${JSON.stringify(shape)}]}]};`;
  assert.equal(await host.turn(w,actor,{action:'run',goal:'Guide water through the valley',revision:0,body}),true);
  assert.equal(w.programmableAge.releases.at(-1).actorId,actor.id);
  assert.equal(terrainAt(w,70,48).kind,'river');
  assert.equal(terrainAtPublic(publicWorld(w),70,48).kind,'river');
  assert.equal(w.resourceDeposits.find(d=>d.id===source.id).quantity,source.quantity);
  await instance.persist({forceSeal:true});
  const restored=(await wake(storage)).instance.world;
  assert.equal(terrainAt(restored,70,48).kind,'river');
  assert.equal(terrainAtPublic(publicWorld(restored),70,48).kind,'river');
  assert.equal(verifyLedger(restored),true);
});

test('malformed resident waterworks reject the full transaction without damaging existing terrain',()=>{
  const w=createSovereignGenesis({realEpochMs:0}),source=w.resourceDeposits.find(d=>d.type==='water');
  const before=JSON.stringify(w.livingWorld);
  assert.throws(()=>applyWorldEdits(w,[{path:['livingWorld','waterworks'],value:[{id:'bad',kind:'river',sourceId:source.id,to:{x:1000,y:48},halfWidth:2}]},{path:['environment','temperatureC'],value:333}]),/waterwork/i);
  assert.equal(JSON.stringify(w.livingWorld),before);
  assert.equal(w.environment.temperatureC,18);
});

test('a hanging executor cannot hold the canonical simulation pulse open',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),actor=w.citizens[0];
  await host.turn(w,actor,{action:'read',path:sourcePath,goal:'Change weather'});
  await host.turn(w,actor,{action:'run',revision:0,goal:'Change weather',body:'world.environment.temperatureC+=1;'});
  const release=w.programmableAge.releases.at(-1);
  await host.turn(w,actor,{action:'install',revision:w.programmableAge.revision,path:release.path,scope:'world'});
  assert.ok(w.programmableAge.installation);
  const hanging=createProgrammableHost(null,sourceFiles,'source-fixture',{dispatch:()=>new Promise(()=>{}),dispatchTimeoutMs:15});
  const timer=new Promise((_,reject)=>setTimeout(()=>reject(new Error('canonical pulse remained blocked')),200));
  await Promise.race([advanceWorldWithGuest(w,1000,30,360,{maxSegments:1},hanging),timer]);
  assert.equal(w.clock.worldMinute,1);
  assert.equal(w.programmableAge.installation.fault,null);
});

test('research context exposes reusable drafts and actual hydrography without prescribing projects',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),actor=w.citizens[0],source=w.resourceDeposits.find(d=>d.type==='water');
  await host.turn(w,actor,{action:'read',path:sourcePath,goal:'Study the world'});
  await host.turn(w,actor,{action:'edit',revision:0,edits:[{path:'/workspace/draft-one.js',source:'export function stepWorld(){return {baseline:true,edits:[]}}'}]});
  const context=host.context(w,actor,{deliberating:true});
  assert.equal(context.workspaceCapacity.activeFiles,1);
  assert.equal(context.workspaceCapacity.fileLimit,256);
  assert.deepEqual(context.ownDrafts,[{path:'/workspace/draft-one.js',revision:1,executed:false}]);
  assert.ok(context.waterSources.some(d=>d.id===source.id));
});

test('fast research consumes the existing normal allocation sooner but never borrows the priority reserve',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const pending=[],calls=[];
  const {instance}=await wake(storage,{PROGRAMMABLE_AGE:'true',SINGULARITY:'true',SINGULARITY_COHORT_LIMIT:'50',SINGULARITY_FAST_INTERVAL:'8',AI:{run:async(_model,input)=>{
    calls.push(input);return {response:{action:'pass'},usage:{prompt_tokens:110,completion_tokens:10}};
  }}});
  instance.ctx.waitUntil=work=>pending.push(work);instance.programmableHost=async()=>host;
  const w=instance.world;w.runtime.singularityEnabled=true;
  await instance.processDevelopment();await Promise.all(pending);await instance.processDevelopment();
  w.clock.worldMinute+=8;await instance.processDevelopment();
  assert.equal(calls.length,2);
  await Promise.all(pending);await instance.processDevelopment();
  w.runtime.neuronBudget.usedNeurons=8000;
  w.clock.worldMinute+=9999;await instance.processDevelopment();
  assert.equal(calls.length,2);
  assert.equal(w.runtime.neuronBudget.reservedNeurons,0);
});

test('a resident can open a new spring with conserved reservoir water and visible geography',async()=>{
  const {terrainAt}=await import('../world/terrain.js');
  const {totalTrackedMass}=await import('../world/materials.js');
  const w=createSovereignGenesis({realEpochMs:0}),actor=w.citizens[0],mass=totalTrackedMass(w),water=w.environment.naturalReservoirs.waterKg,count=w.resourceDeposits.length;
  await host.turn(w,actor,{action:'read',path:sourcePath,goal:'Find new water'});
  await host.turn(w,actor,{action:'run',revision:0,goal:'Find new water',body:"world.spring({position:{x:80,y:70},quantity:100,renewPerDay:30,halfWidth:1});"});
  assert.equal(w.resourceDeposits.length,count+1);
  const deposit=w.resourceDeposits.at(-1);
  assert.equal(deposit.type,'water');assert.equal(deposit.quantity,100);
  assert.equal(w.environment.naturalReservoirs.waterKg,water-100);
  assert.ok(Math.abs(totalTrackedMass(w)-mass)<1e-6);
  assert.equal(terrainAt(w,80,70).kind,'river');
  assert.equal(w.programmableAge.releases.at(-1).actorId,actor.id);
});

test('new springs coexist and reject overdrawing the reservoir without a partial mutation',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),actor=w.citizens[0],initial=w.resourceDeposits.length;
  await host.turn(w,actor,{action:'read',path:sourcePath,goal:'Water supply'});
  await host.turn(w,actor,{action:'run',revision:0,goal:'Water supply',body:"world.spring({position:{x:80,y:70},quantity:100});world.spring({position:{x:82,y:70},quantity:120});"});
  assert.equal(w.resourceDeposits.length,initial+2);
  assert.equal(w.livingWorld.waterworks.length,2);
  w.environment.naturalReservoirs.waterKg=10;
  await host.turn(w,actor,{action:'run',revision:w.programmableAge.revision,goal:'Water supply',body:"world.spring({position:{x:85,y:70},quantity:100});"});
  assert.equal(w.resourceDeposits.length,initial+2);
  assert.equal(w.livingWorld.waterworks.length,2);
  assert.equal(w.environment.naturalReservoirs.waterKg,10);
});

test('resident programs can build distinct civil structures and later remove a house without losing inhabitants',async()=>{
  const w=createSovereignGenesis({realEpochMs:0}),actor=w.citizens[0],population=w.citizens.length;
  await host.turn(w,actor,{action:'read',path:sourcePath,goal:'A new settlement'});
  await host.turn(w,actor,{action:'run',revision:0,goal:'A new settlement',body:"world.build({kind:'house',position:{x:75,y:70},massKg:12});world.build({kind:'bank',position:{x:78,y:70},massKg:20});world.build({kind:'barracks',position:{x:82,y:70},massKg:40});"});
  assert.deepEqual(w.buildings.map(b=>b.kind),['house','bank','barracks']);
  assert.equal(w.programmableAge.releases.at(-1).actorId,actor.id);
  await host.turn(w,actor,{action:'run',revision:1,goal:'Reuse space',body:"return {baseline:true,edits:[{path:['buildings',0],remove:true}]};"});
  assert.deepEqual(publicWorld(w).buildings.map(b=>b.kind),['bank','barracks']);
  assert.equal(w.citizens.length,population);
  assert.ok(verifyLedger(w));
});

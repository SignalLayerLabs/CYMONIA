import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createSovereignGenesis,advanceWorldTo,publicWorld,verifyLedger,compactLedger} from '../world/index.js';
import {advanceEnvironment} from '../world/environment.js';
import {createProgrammableHost} from '../worker/src/programmable-runtime.js';
import {executeGuest} from '../worker/src/guest-javascript.js';
import {advanceWorldWithGuest} from '../worker/src/index.js';
import {loadMachine} from '../worker/src/vendor/quickjs.js';
import {sqliteStorage,wake} from './helpers/sovereign-sqlite.mjs';
import {decodeWorldSnapshot,encodeWorldSnapshotParts} from '../worker/src/persistence.js';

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

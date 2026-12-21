// Run locally with Node.js 22.13+ from a CYMONIA checkout. This controlled
// experiment supplies the initial tool. It never writes to the hosted world.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createSovereignGenesis} from '../world/index.js';
import {travelProfile} from '../world/terrain.js';
import {loadMachine} from '../worker/src/vendor/quickjs.js';
import {createProgrammableHost} from '../worker/src/programmable-runtime.js';

const wasm=new WebAssembly.Module(readFileSync(new URL('../worker/src/vendor/quickjs.wasm',import.meta.url)));
const host=createProgrammableHost(await loadMachine(wasm),{},'local-experiment');
const world=createSovereignGenesis({realEpochMs:0,seed:20260915});
world.runtime={singularityEnabled:true};
const [author,peer]=world.citizens;
const age=host.discover(world,author);
const routes=Array.from({length:48},(_,i)=>{
  const target={x:5+(i*37)%90,y:5+(i*13)%90};
  const {distance,minimumMinutes}=travelProfile(world,author,target);
  return [distance,minimumMinutes];
});
const training=routes.filter((_,i)=>i%4);
const holdout=routes.filter((_,i)=>i%4===0);

// Only this initial source and the training set enter the guest. The
// runner cannot select a coefficient or edit code between iterations.
const body=`
  const slope=1;
  const me='/workspace/learn.js',candidate='/workspace/predict.js';
  const step=evaluation?.output;
  if(evaluation&&!evaluation.ok)throw Error(evaluation.error);
  if(step&&Math.abs(step.correction)<0.001){
    return {report:'Converged',edits:[{path:'/workspace/route.js',source:files[candidate]}],
      start:{path:'/workspace/route.js',input:10}};
  }
  const fitted=step?slope+step.correction*0.75:slope;
  const source='export function stepWorld({input}){'+
    'const predict=x=>x*'+fitted+';'+
    'let output; if(Array.isArray(input)){'+
    'let numerator=0,denominator=0,error=0;'+
    'for(const [x,y] of input){const residual=y-predict(x);'+
    'numerator+=x*residual;denominator+=x*x;error+=residual**2;}'+
    'output={correction:numerator/denominator,rmse:Math.sqrt(error/input.length)};'+
    '}else output=predict(input);'+
    'return {baseline:true,edits:[],realm:{state:{},output}};}';
  const edits=[{path:candidate,source}];
  if(step)edits.push({path:me,find:'const slope='+slope+';',replace:'const slope='+fitted+';'});
  return {edits,next:{path:me,input,trial:{path:candidate,input}}};
`;
await host.turn(world,author,{action:'tool',revision:0,goal:'Estimate time from route distance',
  path:'/workspace/learn.js',chain:true,input:training,body});
for(let i=0;i<40&&age.toolQueue?.length;i++){
  world.clock.worldMinute+=30;
  await host.pulseApplication(world);
  const output=age.toolQueue[0]?.evaluation?.output;
  if(output)console.log({revision:age.revision,trainingRMSE:output.rmse});
}
assert.equal(age.applications?.[0]?.path,'/workspace/route.js',age.projects[author.id].feedback);
let baseline=0,learned=0;
for(const [distance,minutes] of holdout){
  await host.turn(world,peer,{action:'use',revision:age.revision,path:'/workspace/route.js',input:distance});
  const app=age.applications[0];
  assert.equal(app.lastCaller,peer.id);
  baseline+=(distance-minutes)**2;
  learned+=(app.output-minutes)**2;
}
console.log({unseenRoutes:holdout.length,initialRMSE:Math.sqrt(baseline/holdout.length),
  fittedRMSE:Math.sqrt(learned/holdout.length),unit:'world minutes'});
assert.ok(learned<baseline);

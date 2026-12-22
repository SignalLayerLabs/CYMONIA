import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {protocol,start,step,assess,resume,checkpoint,digest} from './experiment.mjs';
import {paired,summarize} from './statistics.mjs';

const directory=resolve(process.argv[2]||'test-results/singularity');
const data=join(directory,'report');
mkdirSync(data,{recursive:true});
const save=(name,value)=>writeFileSync(join(data,name+'.json'),JSON.stringify(value)+'\n');
const runs=[];
for(const seed of protocol.seeds){
  const details={};
  for(const condition of Object.keys(protocol.conditions)){
    const name=condition+seed,history=[],seals=[];
    let cell=start(condition,seed);
    for(let i=1;i<=protocol.rounds;i++){
      step(cell);
      history.push(assess(cell));
      if(i%protocol.checkpointEvery===0){
        const bytes=checkpoint(cell);
        const file=join(directory,name+'-'+i+'.json.gz');
        writeFileSync(file,gzipSync(bytes));
        cell=resume(gunzipSync(readFileSync(file)).toString());
        seals.push({round:i,digest:digest(cell)});
      }
    }
    const result=summarize(cell,history);
    runs.push(result);
    const {world,trace,transfers,proposals}=cell;
    const people=world.citizens.map(c=>({id:c.id,parents:c.parentIds??[],traits:c.psychology,
      episodes:c.cognition.development?.episodes??[],model:c.cognition.development?.model??{},
      synapses:c.cognition.brain.weights,relationships:c.relationships,
      sources:c.cognition.inquiry?.sources??{},reports:c.cognition.inquiry?.reports??[],
      skills:c.skills,features:c.cognition.inquiry?.features??[],inheritedFrom:c.cognition.inquiry?.inheritedFrom??null}));
    details[condition]={people,trace,transfers,seals,proposals:proposals.map(p=>({
      ...p,...history[p.round-1].audits.find(a=>a.id===p.id)})),final:history.at(-1).people,
      curves:people.map((_,i)=>history.map(h=>h.people[i].mae))};
    writeFileSync(join(directory,name+'-scores.json.gz'),gzipSync(JSON.stringify(history)));
    console.log(name,result.mae.toFixed(5),'changes',result.architectureChanges,'faults',result.faults);
  }
  save('seed-'+seed,details);
}
const contrasts=['CB','DC','ED','FE'].map(([a,b])=>paired(runs,a,b));
const primary=contrasts[0];
const supported=primary.p<protocol.alpha&&primary.effect<=-protocol.minimumEffect;
save('index',{protocol,protocolDigest:digest(protocol),runs,contrasts,supported});
console.log(JSON.stringify({primary,supported}));

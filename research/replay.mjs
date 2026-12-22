import {readFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {assess,step,resume,digest,protocol,start} from './experiment.mjs';

const directory=resolve(process.argv[2]||'test-results/singularity');
const report=name=>JSON.parse(readFileSync(new URL('../site/research/'+name+'.json',import.meta.url)));
const read=name=>existsSync(join(directory,name+'.json'))?readFileSync(join(directory,name+'.json'),'utf8'):gunzipSync(readFileSync(join(directory,name+'.json.gz'))).toString();
const pilot=report('index'),replica=report('replication');
assert.equal(digest(protocol),pilot.protocolDigest);
let checkpoints=0;
for(const run of [...pilot.runs,...replica.runs]){
  const name=run.condition+run.seed;
  const scores=JSON.parse(read(name+'-scores'));
  const published=run.digest?null:report('seed-'+run.seed)[run.condition];
  let cell=start(run.condition,run.seed);
  for(let i=1;i<=protocol.rounds;i++){
    step(cell);
    const result=assess(cell);
    assert.deepEqual(result,scores[i-1],name+' score at '+i);
    assert.equal(result.mae,run.trajectory[i-1]);
    if(i%protocol.checkpointEvery===0){
      const restored=resume(read(name+'-'+i));
      assert.equal(digest(cell),digest(restored),name+' state at '+i);
      if(published)assert.equal(digest(cell),published.seals.find(record=>record.round===i).digest);
      cell=restored;
      checkpoints++;
    }
  }
  if(run.digest)assert.equal(digest(cell),run.digest);
  else{
    assert.deepEqual(cell.trace,published.trace);
    assert.deepEqual(cell.transfers,published.transfers);
  }
  assert.equal(cell.world.ledgerHead,run.ledger);
}
console.log('Verified',checkpoints,'checkpoint transitions and all held-out scores.');

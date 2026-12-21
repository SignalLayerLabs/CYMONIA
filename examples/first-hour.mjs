import {pathToFileURL} from 'node:url';
import {advanceWorldTo,createSovereignGenesis,publicWorld,REAL_MS_PER_WORLD_MINUTE} from '../world/index.js';

// Start from a fixed epoch so the experiment never depends on wall time.
export function firstHour(seed=20260915){
  const world=createSovereignGenesis({seed,realEpochMs:0});
  return [1,15,30,60].map(minute=>{
    const now=minute*REAL_MS_PER_WORLD_MINUTE;
    advanceWorldTo(world,now);
    const view=publicWorld(world,now);
    const living=view.citizens.filter(c=>c.alive);
    const actions={};
    for(const citizen of living){
      const action=citizen.currentAction?.type??'IDLE';
      actions[action]=(actions[action]??0)+1;
    }
    return {
      minute:view.clock.worldMinute,population:view.citizens.length,
      living:living.length,actions,ledgerHead:view.ledgerHead
    };
  });
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const seed=Number(process.argv[2]??20260915);
  if(!Number.isSafeInteger(seed))throw new Error('Provide an integer seed.');
  for(const sample of firstHour(seed))console.log(JSON.stringify(sample));
}

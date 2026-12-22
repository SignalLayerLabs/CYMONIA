import {encodeSnapshot,streamSnapshotArray} from './persistence.js';

// Key by the public checkpoint object, so failed writes cannot publish a
// future scene. Eviction simply restores the regular full-state response.
export const firstScenes=new WeakMap();

// Tap the existing public projection as it streams into the checkpoint.
// Never read the mutable simulation in a request or inflate a second world.
export function collectFirstScene(view){
  const citizens=[],objects=[],buildings=[],held=new Map(),targets=new Set();
  let overflow=false;
  function* collect(key,records){
    for(const entry of records){
      if(!overflow){
        if(key==='citizens'){
          const {id,kind,selfName,observerDisplayName,alive,position,body,currentAction,lifeSince,returned,birthWorldMinute,deathWorldMinute}=entry;
          citizens.push({id,kind,selfName,observerDisplayName,alive,position,body,currentAction,lifeSince,returned,birthWorldMinute,deathWorldMinute});
          held.set(id,0);
          const op=currentAction?.physicalOperation;
          for(const ref of [currentAction?.targetId,op?.targetId,op?.toolId,op?.sourceId])if(ref)targets.add(ref);
        }else if(key==='objects'){
          // Action visuals use the first held item other than the tool.
          const count=held.get(entry.holderId);
          if(!entry.holderId||entry.kind==='temporary_shelter'||targets.has(entry.id)||count<2){
            if(count!==undefined)held.set(entry.holderId,count+1);
            const {id,kind,position,holderId,material,quantity,massPerUnitKg,condition,temperatureC,burning,faces}=entry;
            objects.push({id,kind,position,holderId,material,quantity,massPerUnitKg,condition,temperatureC,burning,faces,
              ...(entry.provenance?.type==='RESIDENT_CODE'?{provenance:entry.provenance}:{})});
          }
        }else buildings.push(entry);
        // Beyond the temporary projection budget serve the full checkpoint.
        overflow=citizens.length+objects.length+buildings.length>4096;
      }
      yield entry;
    }
  }
  for(const key of ['citizens','objects','buildings'])view[key]=streamSnapshotArray(collect(key,view[key]));
  return async checkpoint=>{
    if(overflow)return;
    const world={...view,citizens,objects,buildings};
    const json=JSON.stringify({ok:true,projection:'scene',world});
    if(json.length<=1024*1024)firstScenes.set(checkpoint,await encodeSnapshot(json));
  };
}

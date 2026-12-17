// Action resolution and guest execution can change any object. Only share
// lookups during the synchronous planning phase, which starts actions but
// never resolves them. No index is serialized or reused across boundaries.
const batches=new WeakMap();

export function withDecisionObjects(world,plan,batch={}){
  if(batches.has(world))return plan();
  batches.set(world,batch);
  try{return plan();}
  finally{batches.delete(world);}
}

function lookup(world){
  const batch=batches.get(world);
  if(!batch||batch.held)return batch;
  batch.held=new Map();
  batch.loose=[];
  batch.shelters=[];
  for(const object of world.objects||[]){
    if(object.holderId==null)batch.loose.push(object);
    else{
      let items=batch.held.get(object.holderId);
      if(!items)batch.held.set(object.holderId,items=[]);
      items.push(object);
    }
    if(isShelter(object))batch.shelters.push(object);
  }
  return batch;
}

const isShelter=object=>object.kind==='temporary_shelter'&&object.quantity>0;

export function temporaryShelters(world){
  return lookup(world)?.shelters??(world?.objects||[]).filter(isShelter);
}

// The caller still applies its own eligibility checks, including holder ID,
// so ordinary single decisions can scan directly without building an index.
export function holderCandidates(world,id){
  const batch=lookup(world);
  if(!batch)return world?.objects||[];
  return id==null?batch.loose:batch.held.get(id)??[];
}

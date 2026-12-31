// Runs exclusively inside the guest VM. This module is itself an editable
// part of the world. The host validates every returned transaction.
export function withWorld(input,develop){
  const {local,index}=input;
  // The host transmits lengths, never entire collections. Sparse arrays
  // make push() append at the real end even outside the loaded page.
  for(const [key,length] of Object.entries(input.lengths||{})){
    local[key]??=[];
    local[key].length=length;
  }
  // Opt-in snapshots share the regular edit tracker. Assemble sparse parents
  // inside the VM so a high index does not inflate the transport payload.
  for(const view of input.views??[]){
    if(!view.mount)continue;
    const {path,value}=view;
    let parent=local;
    for(let i=0;i<path.length-1;i++){
      const key=path[i];
      if(!Object.hasOwn(parent,key)||parent[key]==null)
        parent[key]=typeof path[i+1]==='number'?[]:{};
      parent=parent[key];
    }
    parent[path.at(-1)]=structuredClone(value);
  }
  const edits=[];
  const proxies=new WeakMap();
  function track(target,path){
    if(!target||typeof target!=='object')return target;
    if(proxies.has(target))return proxies.get(target);
    const child=key=>[...path,Array.isArray(target)&&/^\d+$/.test(key)?Number(key):key];
    const proxy=new Proxy(target,{
      get(obj,key){
        if(typeof key!=='string'||!Object.hasOwn(obj,key))return obj[key];
        return track(obj[key],child(key));
      },
      set(obj,key,value){
        if(typeof key!=='string')throw new Error('Use string keys for world records');
        if(!Object.is(obj[key],value))edits.push({path:child(key),value:structuredClone(value)});
        obj[key]=value;
        return true;
      },
      deleteProperty(obj,key){
        if(Object.hasOwn(obj,key))edits.push({path:child(key),remove:true});
        return delete obj[key];
      }
    });
    proxies.set(target,proxy);
    return proxy;
  }
  const world=track(local,[]);
  const logs=[];
  const log=(...args)=>{
    if(logs.length<4)logs.push(args.map(v=>String(v).slice(0,100)).join(' ').slice(0,160));
  };
  // The resident sees the active simulation clock, never host wall time.
  // Non-enumerable conveniences stay out of JSON copies and edit records.
  if(!Object.hasOwn(local,'minute'))Object.defineProperty(local,'minute',{value:input.frame.to,writable:true,configurable:true});
  if(!Object.hasOwn(local,'log'))Object.defineProperty(local,'log',{value:log,writable:true,configurable:true});
  // Standard records enter normal physics and perception. The resident
  // owns the data and may replace the defaults or bypass these helpers.
  function place(name,collection,defaults){
    if(Object.hasOwn(local,name))return;
    const value=(spec={})=>{
      const actor=world.citizens[index],list=world[collection],i=list.length;
      const id=[name,actor.id,input.frame.to,input.revision,i].join(':');
      list.push({id,condition:1,position:{...actor.position},...defaults,...spec,
        provenance:{type:'RESIDENT_CODE',actorId:actor.id,minute:input.frame.to}});
      return list[i];
    };
    Object.defineProperty(local,name,{value,writable:true,configurable:true});
  }
  place('build','buildings',{kind:'structure',massKg:1,materials:{},footprintRadius:2,
    protection:{thermal:0,precipitation:0}});
  place('make','objects',{kind:'artifact',quantity:1,material:'composite',massPerUnitKg:1,holderId:null});
  // A spring is a real gatherable deposit, funded by the existing water
  // reservoir. Standard renewal continues to debit the same reservoir.
  if(!Object.hasOwn(local,'spring'))Object.defineProperty(local,'spring',{configurable:true,value:(spec={})=>{
    const actor=world.citizens[index],position=spec.position??{...actor.position};
    const quantity=spec.quantity??25,renewPerDay=spec.renewPerDay??0,halfWidth=spec.halfWidth??.8;
    if(!Number.isFinite(position.x)||!Number.isFinite(position.y)||position.x<0||position.x>100||position.y<0||position.y>100||
      !Number.isFinite(quantity)||quantity<=0||quantity>10000||!Number.isFinite(renewPerDay)||renewPerDay<0||renewPerDay>10000||
      !Number.isFinite(halfWidth)||halfWidth<.25||halfWidth>3)throw new Error('Invalid spring geography or finite water budget');
    const reserve=world.environment.naturalReservoirs;
    if(quantity>reserve.waterKg)throw new Error('Not enough water remains in the natural reservoir');
    const works=Array.from(world.livingWorld.waterworks||[],work=>structuredClone(work));
    if(works.length>=16)throw new Error('The valley has reached its waterworks budget');
    const list=world.resourceDeposits,id=['spring',input.frame.to,input.revision,list.length].join(':');
    reserve.waterKg-=quantity;
    list.push({id,type:'water',quantity,renewPerDay,position:{x:position.x,y:position.y},accessDifficulty:.08,
      provenance:{type:'RESIDENT_CODE',actorId:actor.id,minute:input.frame.to}});
    world.livingWorld.waterworks=[...works,{id,kind:'spring',sourceId:id,halfWidth}];
    return list[list.length-1];
  }});

  const result=develop({...input,world,self:world.citizens[index],console:{log,info:log,warn:log,error:log}});

  if(result?.edits!==undefined&&!Array.isArray(result.edits))throw new Error('Expected an array of edits');
  const combined=[...edits,...(result?.edits??[])];
  if(!combined.length&&result?.edits===undefined&&result?.time===undefined&&result?.software===undefined&&result?.realm===undefined)
    throw new Error('No writes detected. Assign to world or self, or return {baseline, edits}. '+logs.join(' '));
  return {baseline:true,...result,edits:combined,diagnostic:logs.join(' ')};
}

// A program can produce a useful result without changing any world fields.
// State and public output cross the same JSON boundary as world edits.
export function withApplication(context,program){
  return withWorld(context,tools=>{
    const output=program(tools);
    if(output?.then)throw new Error('Use an async stepWorld module for asynchronous work');
    return {realm:{state:tools.state,output:output??null}};
  });
}

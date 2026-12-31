import {knowledgeStorage} from './knowledge-storage.js';

const HOST_FIELDS=new Set([
  'version','worldId','clock','runtime','ledger','ledgerHead','ledgerBaseSeq','ledgerBaseHash',
  'privateHumanIntents','systemRepairs','programmableAge','checkpointIndexStrings','checkpointPublicSnapshot',
]);
const PRIVATE_KEYS=new Set(['__proto__','constructor','prototype','externalId','observerDisplayName']);
const COLLECTIONS=new Set(['citizens','objects','resourceDeposits','actions','projects','designs','buildings',
  'organizations','claims','commitments','grievances','currencySystems','relationships','languages','experiments','cognitionQueue']);
const RECORDS=new Set(['environment','reserves','livingWorld','observer']);
const MAX_READS=16,MAX_ENTRIES=24,MAX_EDITS=96,MAX_DEPTH=24;
const own=(object,key)=>Object.hasOwn(object,key);
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const container=value=>value!==null&&typeof value==='object';

function pathOf(path,{allowRoot=false}={}){
  if(!Array.isArray(path)||(!allowRoot&&!path.length)||path.length>MAX_DEPTH)
    throw new Error('Use an array of world keys and collection indices');
  for(const key of path){
    if(typeof key==='string'&&key.length&&key.length<=160&&!PRIVATE_KEYS.has(key))continue;
    if(Number.isSafeInteger(key)&&key>=0)continue;
    throw new Error('Invalid or private world key');
  }
  if(HOST_FIELDS.has(path[0]))throw new Error('This path belongs to the execution host');
  return path;
}

function containsHostBinding(world,path){
  if(path[0]!=='citizens')return false;
  if(path.length===1)return world.citizens.some(c=>c.externalId!=null);
  const citizen=world.citizens[path[1]];
  return citizen?.externalId!=null&&(path.length===2||path[2]==='id'||path[2]==='kind');
}

function at(world,path){
  let value=world;
  for(const key of path){
    if(!container(value)||!own(value,key))return undefined;
    value=value[key];
  }
  return value;
}

function descriptor(value){
  if(Array.isArray(value))return {kind:'array',length:value.length};
  if(record(value))return {kind:'object'};
  if(value===undefined)return {kind:'missing'};
  if(typeof value==='string'&&value.length>512)
    return {kind:'string',length:value.length};
  return {kind:'value',value};
}

export function worldCollectionLengths(world){
  return Object.fromEntries(Object.keys(world)
    .filter(key=>!HOST_FIELDS.has(key)&&!PRIVATE_KEYS.has(key)&&Array.isArray(world[key]))
    .map(key=>[key,world[key].length]));
}

export function normalizeWorldReads(requests=[]){
  if(!Array.isArray(requests)||requests.length>MAX_READS)throw new Error('World reads exceed the frame budget');
  return requests.map(request=>{
    const path=pathOf(request?.path,{allowRoot:true}),start=request.start??0,limit=request.limit??MAX_ENTRIES;
    if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(limit)||limit<1||limit>MAX_ENTRIES)
      throw new Error('Invalid world read window');
    if(request.mount===true){
      if(!path.length||start!==0||request.limit!=null&&limit!==MAX_ENTRIES)
        throw new Error('Mount a complete named record or field, without pagination');
      return {path,start,limit,copy:true,mount:true};
    }
    return request.copy===true?{path,start,limit,copy:true}:{path,start,limit};
  });
}

export function readWorldPages(world,requests){
  // Native functions often need an entire small record. Bound traversal
  // before serializing, including for virtualized knowledge arrays. Never
  // return a partial record that an author could mistake for a complete one.
  let nodes=4096,units=65536;
  function clone(value,depth=0){
    const fail=()=>{throw new Error('Choose a smaller record to copy or use paged reads');};
    if(depth>MAX_DEPTH||--nodes<0)fail();
    if(typeof value==='string')units-=value.length;
    if(units<0)fail();
    if(!container(value))return value;
    if(Array.isArray(value)){
      if(value.length>nodes)fail();
      const items=[];
      for(let i=0;i<value.length;i++)items.push(clone(value[i],depth+1));
      return items;
    }
    const result={};
    for(const key in value){
      if(!own(value,key)||PRIVATE_KEYS.has(key)||(value===world&&HOST_FIELDS.has(key)))continue;
      units-=key.length;
      result[key]=clone(value[key],depth+1);
    }
    return result;
  }
  return requests.map(({path,start,limit,copy,mount})=>{
    const value=at(world,path),item=descriptor(value);
    if(mount){
      if(value===undefined)throw new Error('Missing mount. Inspect its parent or create the field first');
      let parent=world;
      for(const key of path){
        if(Array.isArray(parent)!==(typeof key==='number'))
          throw new Error('Use numeric indices for arrays and strings for records');
        parent=parent[key];
      }
      return {path,...item,mount:true,value:clone(value)};
    }
    if(copy)return {path,...item,value:clone(value)};
    if(item.kind==='string')return {path,start,...item,value:value.slice(start,start+limit*80)};
    if(!container(value))return {path,start,...item};
    const entries=[];
    if(Array.isArray(value)){
      for(let i=start;i<Math.min(value.length,start+limit);i++)entries.push({key:i,...descriptor(value[i])});
      return {path,start,...item,entries,next:start+entries.length<value.length?start+entries.length:null};
    }
    let available=0;
    for(const key in value){
      if(!own(value,key)||PRIVATE_KEYS.has(key)||(!path.length&&HOST_FIELDS.has(key)))continue;
      if(available++<start)continue;
      if(entries.length===limit)return {path,start,...item,entries,next:start+limit};
      entries.push({key,...descriptor(value[key])});
    }
    return {path,start,...item,entries,next:null};
  });
}

function validateData(value,depth=0){
  if(depth>MAX_DEPTH)throw new Error('World value exceeds the checkpoint nesting budget');
  if(!container(value)){
    if(value===null||typeof value==='boolean'||typeof value==='string'||Number.isFinite(value))return;
    throw new Error('World values must be finite JSON data');
  }
  for(const key of Object.keys(value)){
    if(PRIVATE_KEYS.has(key))throw new Error('Guest values cannot contain private host keys');
    validateData(value[key],depth+1);
  }
}

export function normalizeSourceReads(reads=[]){
  if(!Array.isArray(reads)||reads.length>8)throw new Error('Request up to eight file windows per frame');
  return reads.map(item=>{
    const path=item?.path,start=item?.start??0;
    if(typeof path!=='string'||path.length>160||!Number.isSafeInteger(start)||start<0||
      !/^\/(source\/|workspace\/)/.test(path)||path.includes('..'))throw new Error('Invalid source window');
    return {path,start};
  });
}

export function normalizeWorldResult(result){
  if(!record(result)||typeof result.baseline!=='boolean'||!Array.isArray(result.edits)||result.edits.length>MAX_EDITS)
    throw new Error('Return {baseline, edits, reads?, realm?} within the world frame budget');
  const edits=result.edits.map(edit=>{
    const path=pathOf(edit?.path);
    if(edit.remove===true){
      if(own(edit,'value'))throw new Error('Choose a replacement or a removal');
      return {path,remove:true};
    }
    if(!own(edit,'value'))throw new Error('World edit is missing its value');
    validateData(edit.value);
    return {path,value:edit.value};
  });
  if(own(result,'realm'))validateData(result.realm);
  const {time}=result;
  if(time!==undefined&&time!==null&&(!record(time)||!Number.isFinite(time.minute)||!Number.isFinite(time.rate)
    ||!Number.isFinite(time.minute*60000)||!Number.isFinite(time.rate*60000)))
    throw new Error('Use finite minute and rate values for the simulation clock, or null to reset it');
  const software=result.software;
  if(software!==undefined&&(!record(software)||!Number.isSafeInteger(software.revision)||!Array.isArray(software.edits)||
    !software.edits.length||software.edits.length>MAX_EDITS||
    (software.install!==undefined&&(!record(software.install)||typeof software.install.path!=='string'))))
    throw new Error('Software publication requires {revision, edits, install?}');
  return {baseline:result.baseline,edits,reads:result.reads===undefined?undefined:normalizeWorldReads(result.reads),
    sourceReads:result.sourceReads===undefined?undefined:normalizeSourceReads(result.sourceReads),
    realm:result.realm,software,time:time==null?time:{minute:time.minute,rate:time.rate}};
}

function writeEdit(world,{path,value,remove},undo,detachedLists){
  const last=path.at(-1);
  let parent=at(world,path.slice(0,-1));
  if(!container(parent)||knowledgeStorage(parent))throw new Error('Replace a knowledge list or choose a regular world record');
  if(containsHostBinding(world,path))throw new Error('Keep external account bindings intact');
  if(path[0]==='citizens'&&(path.length<=2||path[2]==='kind')&&!remove){
    const records=path.length===1&&Array.isArray(value)?value:path.length===2?[value]:[];
    if(value==='HUMAN_LINKED'||records.some(c=>c?.kind==='HUMAN_LINKED'))
      throw new Error('External avatars must use the existing account binding');
  }
  if(path.length===1){
    if(COLLECTIONS.has(last)&&(remove||!Array.isArray(value)))throw new Error('Use an array for the world collection');
    if(RECORDS.has(last)&&(remove||!record(value)))throw new Error('Use an object for the world subsystem');
  }
  if(path[0]==='citizens'&&path[2]==='knowledge'&&path.length>3)
    throw new Error('Replace the citizen knowledge list as a unit');
  if(Array.isArray(parent)&&(!Number.isSafeInteger(last)||last<0||last>parent.length))
    throw new Error('Use an existing collection index or append at its length');
  const exists=own(parent,last),previous=parent[last];
  if(remove&&!exists)throw new Error('Cannot remove a missing world value');
  if(!remove&&exists&&Object.is(previous,value))return false;
  if(path[0]==='citizens'&&path[2]==='knownEntityIds'&&path.length===4&&Array.isArray(parent)&&!detachedLists.has(parent)){
    // Mature membership lists can use an append-only adapter. Edit a regular
    // array once per transaction so an append or removal can be rolled back.
    const citizen=world.citizens[path[1]],stored=parent;
    parent=Array.from(stored);
    detachedLists.add(parent);
    citizen.knownEntityIds=parent;
    undo.push(()=>{citizen.knownEntityIds=stored;});
  }
  if(Array.isArray(parent)&&remove){
    Array.prototype.splice.call(parent,last,1);
    undo.push(()=>Array.prototype.splice.call(parent,last,0,previous));
  }else if(Array.isArray(parent)&&last===parent.length){
    parent.push(value);
    undo.push(()=>parent.pop());
  }else{
    if(remove)delete parent[last];
    else parent[last]=value;
    undo.push(()=>{if(exists)parent[last]=previous;else delete parent[last];});
  }
  return true;
}

function validateCitizen(c){
  if(!record(c)||typeof c.id!=='string'||typeof c.kind!=='string'||typeof c.alive!=='boolean'||
    !coordinates(c.position)||!record(c.body)||!record(c.psychology)||!record(c.cognition)||
    !Array.isArray(c.body.diseases)||!Array.isArray(c.body.injuries)||
    !Array.isArray(c.knownEntityIds)||!Array.isArray(c.knowledge)||!Array.isArray(c.plans))
    throw new Error('Citizen record is incompatible with the world checkpoint and Observer');
}

function coordinates(position){return record(position)&&Number.isFinite(position.x)&&Number.isFinite(position.y);}

export function worldPresentation(value){
  const frame=value?.frame;
  if(!frame||!Number.isSafeInteger(frame.width)||!Number.isSafeInteger(frame.height)||
    frame.width<=0||frame.height<=0||frame.width*frame.height>160*160||
    typeof frame.rgba!=='string'||frame.rgba.length!==4*Math.ceil(frame.width*frame.height*4/3)||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(frame.rgba))return undefined;
  return {frame:{width:frame.width,height:frame.height,rgba:frame.rgba}};
}

function validateWaterworks(world){
  const works=world.livingWorld?.waterworks;
  if(works===undefined)return;
  if(!Array.isArray(works)||works.length>16)throw new Error('Waterworks must be an array of at most 16 channels or springs');
  const bounded=p=>coordinates(p)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const ids=new Set();
  for(const work of works){
    const source=world.resourceDeposits?.find(d=>d.id===work?.sourceId&&d.type==='water');
    if(!record(work)||typeof work.id!=='string'||!work.id||work.id.length>120||ids.has(work.id)||
      !['river','spring'].includes(work.kind)||!source||!bounded(source.position)||
      !Number.isFinite(work.halfWidth)||work.halfWidth<.25||work.halfWidth>3||
      (work.kind==='river'&&!bounded(work.to)))
      throw new Error('Invalid waterwork: choose a unique id, valid water source, width 0.25–3 and bounded river endpoint');
    ids.add(work.id);
  }
}

function validateAdapter(world,edits){
  const touched=new Map();
  for(const {path,remove} of edits){
    const [branch,index]=path;
    if(!touched.has(branch))touched.set(branch,new Set());
    // Removing an array element can shift accounts and records edited earlier.
    touched.get(branch).add(path.length===2&&remove?undefined:index);
  }
  if(touched.has('livingWorld')||touched.has('resourceDeposits'))validateWaterworks(world);
  for(const [branch,indices] of touched){
    if(branch==='presentation'&&world.presentation?.frame!==undefined&&!worldPresentation(world.presentation))
      throw new Error('Presentation requires a bounded RGBA frame');
    if(!COLLECTIONS.has(branch))continue;
    const collection=world[branch];
    const candidates=indices.has(undefined)?collection:[...indices].filter(index=>index<collection.length).map(index=>collection[index]);
    for(const entry of candidates){
      if(!record(entry))throw new Error('World collections contain object records');
      if(branch==='citizens')validateCitizen(entry);
      if((branch==='buildings'||branch==='resourceDeposits')&&!coordinates(entry.position))
        throw new Error('A geographic record needs finite coordinates');
      if(branch==='objects'&&!Number.isFinite(entry.quantity))throw new Error('An object needs a finite quantity');
    }
  }
}

export function applyWorldEdits(world,edits,{preview=false}={}){
  const undo=[],changed=[],detachedLists=new WeakSet();
  try{
    for(const edit of edits)if(writeEdit(world,edit,undo,detachedLists))changed.push(edit.path.map(String).join('.'));
    validateAdapter(world,edits);
  }catch(error){
    for(let i=undo.length-1;i>=0;i--)undo[i]();
    throw error;
  }
  if(preview)for(let i=undo.length-1;i>=0;i--)undo[i]();
  return changed;
}

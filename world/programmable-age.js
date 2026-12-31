import {appendEvent} from './ledger.js';

const WORKSPACE_BYTES=1024*1024;
export const WORKSPACE_FILE_LIMIT=256;
const FILE_BYTES=48*1024;
const encode=value=>new TextEncoder().encode(value);
const own=(record,key)=>Object.hasOwn(record,key);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const boundedText=(value,limit)=>typeof value==='string'?value.trim().slice(0,limit):'';

export function discoverProgramming(world,citizen,sourceRevision){
  if(world.programmableAge)return world.programmableAge;
  const event=appendEvent(world,'PROGRAMMING_DISCOVERED',citizen.id,{sourceRevision,language:'JavaScript'});
  return world.programmableAge={
    discovered:{eventId:event.id,actorId:citizen.id,worldMinute:event.worldMinute,sourceRevision},
    revision:0,files:{},sources:{},versions:[],releases:[],journal:[],projects:{},realm:{},installation:null,
  };
}

export function recordDevelopment(world,citizen,type,detail){
  const age=world.programmableAge;
  const event=appendEvent(world,type,citizen.id,detail);
  age.journal.push({id:event.id,type,actorId:citizen.id,worldMinute:event.worldMinute,...detail});
  if(age.journal.length>96)age.journal.shift();
  return event;
}

function filePath(path){
  if(typeof path!=='string'||path.length>160||!/^\/(?:workspace|source\/world)\/(?:[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(path))
    throw new Error('Write files under /workspace or /source/world using normal filenames');
  return path;
}

export async function writeWorldFiles(world,citizen,expected,edits,authoring='editor',mount={}){
  const age=world.programmableAge;
  if(age.revision!==expected)throw new Error('Workspace changed. Read the current revision and rebase the edit.');
  if(!Array.isArray(edits)||!edits.length)throw new Error('No file changes');
  const files={...age.files},sources={...age.sources},changes=[];
  let sourceBytes=Object.values(sources).reduce((sum,source)=>sum+encode(source).length,0);
  for(const edit of edits){
    const path=filePath(edit?.path),previous=files[path]??null;
    const current=worldFile({sources},mount,path,files);
    if(edit.restore===true){
      if(!own(mount,path)||!own(files,path))throw new Error('Choose a modified bundled module to restore');
      delete files[path];
      changes.push({path,previous,hash:null,restored:true});
      continue;
    }
    let hash=null;
    if(edit.source===null){
      if(typeof current!=='string')throw new Error('Cannot delete a missing file');
      // A tombstone shadows the bundled module even in a pinned installation.
      if(own(mount,path))files[path]=null;else delete files[path];
    }else{
      let source=edit.source;
      if(own(edit,'find')){
        if(typeof current!=='string'||typeof edit.find!=='string'||!edit.find||typeof edit.replace!=='string'||
          current.indexOf(edit.find)<0||current.indexOf(edit.find)!==current.lastIndexOf(edit.find))
          throw new Error('Choose one unique source fragment and provide a replacement string');
        source=current.replace(edit.find,()=>edit.replace);
      }
      if(typeof source!=='string')throw new Error('File source must be a string');
      const bytes=encode(source);
      if(bytes.length>FILE_BYTES)throw new Error('File exceeds the checkpoint transfer budget');
      hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      if(!own(sources,hash)){sources[hash]=source;sourceBytes+=bytes.length;}
      files[path]=hash;
    }
    if(previous!==hash||edit.source===null)changes.push({path,previous,hash});
  }
  if(!changes.length)throw new Error('No file changes');
  const version={revision:expected+1,parent:expected,authorId:citizen.id,worldMinute:world.clock.worldMinute,changes,authoring};
  if(Object.keys(files).length>WORKSPACE_FILE_LIMIT||sourceBytes+encode(JSON.stringify([...age.versions,version])).length>WORKSPACE_BYTES)
    throw new Error('Workspace history exceeds its reserved checkpoint storage');
  // A digest is asynchronous. Check again before publishing the replacement.
  if(age.revision!==expected)throw new Error('Workspace changed. Read the current revision and rebase the edit.');
  age.files=files;age.sources=sources;age.revision=version.revision;age.versions.push(version);
  recordDevelopment(world,citizen,'SOFTWARE_COMMITTED',{revision:version.revision,authoring,paths:changes.map(item=>item.path)});
  return version;
}

export function worldFile(age,sourceFiles,path,files=age.files){
  if(own(files,path))return files[path]===null?undefined:age.sources[files[path]];
  return own(sourceFiles,path)?sourceFiles[path]:undefined;
}

export function updateDevelopmentGoal(world,citizen,goal){
  const age=world.programmableAge,text=boundedText(goal,220);
  if(!text)return age.projects[citizen.id]||null;
  const current=age.projects[citizen.id];
  if(current?.goal===text)return current;
  const project={goal:text,actorId:citizen.id,worldMinute:world.clock.worldMinute,opened:[],feedback:null};
  age.projects[citizen.id]=project;
  recordDevelopment(world,citizen,'SOFTWARE_PROJECT_OPENED',{goal:text});
  return project;
}

export function recordWorldRelease(world,citizen,type,detail){
  const age=world.programmableAge;
  const releases=age.releases??=[];
  const release={type,actorId:citizen.id,worldMinute:world.clock.worldMinute,...detail};
  if(encode(JSON.stringify([...releases,release])).length>WORKSPACE_BYTES)
    throw new Error('Release history exceeds its reserved checkpoint storage');
  releases.push(release);
  const event=recordDevelopment(world,citizen,type,detail);
  release.eventId=event.id;
  return release;
}

// Rebuild the file references of a running revision without storing a
// separate copy of the workspace for every program in every checkpoint.
export function filesAtRevision(age,revision){
  if(revision===age.revision)return age.files;
  const files={};
  for(const version of age.versions){
    if(version.revision>revision)break;
    for(const {path,hash,restored} of version.changes){
      if(restored||(hash===null&&path.startsWith('/workspace/')))delete files[path];
      else files[path]=hash;
    }
  }
  return files;
}

export function applicationDirectory(age){
  return (age?.applications||[]).map(app=>({
    path:app.path,name:app.name,actorId:app.actorId,revision:app.revision,hash:app.hash,
    intervalMinutes:app.intervalMinutes,executions:app.executions,lastCaller:app.lastCaller,
    lastExecutionWorldMinute:app.lastExecutionWorldMinute,nextMinute:app.nextMinute,
    changes:app.changes,effects:app.effects,fault:app.fault,
    outputPreview:JSON.stringify(app.output).slice(0,320),
  }));
}

// Only public provenance leaves the scheduler. Inputs and read windows stay
// in the checkpoint until the selected tool gets its turn.
export function singularityStatus(world){
  if(!world.runtime?.singularityEnabled)return undefined;
  const pending=(world.programmableAge?.toolQueue??[]).map(({actorId,path,revision,from,nextMinute})=>
    ({actorId,path,revision,from,nextMinute}));
  return {enabled:true,pending,...(world.runtime.developmentCohort?{cohort:{size:world.runtime.developmentCohort.members.length,epoch:world.runtime.developmentCohort.epoch}}:{})};
}

export function publicProgrammableAge(world){
  const age=world.programmableAge;
  if(!age)return undefined;
  const installation=age.installation;
  const firstExecution=age.releases?.find(r=>r.firstExecutionWorldMinute!=null&&r.changes?.length);
  return {firstExecution,singularity:singularityStatus(world),applications:applicationDirectory(age),discovered:age.discovered,revision:age.revision,installation:installation?{
    path:installation.path,revision:installation.revision,actorId:installation.actorId,worldMinute:installation.worldMinute,
    scope:installation.scope||'environment',applied:installation.applied||0,changes:installation.changes||[],fault:installation.fault||null,
    effects:installation.effects,effectMinute:installation.effectMinute,
    lastChanges:installation.lastChanges,lastExecutionWorldMinute:installation.lastExecutionWorldMinute??null,replacesSimulation:installation.replacesSimulation===true,
  }:null,
  projects:Object.values(age.projects).sort((a,b)=>b.worldMinute-a.worldMinute).slice(0,24).map(p=>({
    actorId:p.actorId,goal:p.goal,worldMinute:p.worldMinute,feedback:p.feedback
  })),
  time:age.time,
  files:Object.entries(age.files).filter(([,hash])=>hash!==null).map(([path,hash])=>({path,hash})),
  versions:age.versions.slice(-24),releases:(age.releases||[]).slice(-24),journal:age.journal.slice(-40)};
}

export function validateRealmResult(previous,result){
  if(!object(result)||!object(result.environment)||!object(result.realm))throw new Error('Return an environment object and a realm object');
  function comparable(before,after,depth){
    if(depth>32)throw new Error('Environment structure exceeds the checkpoint nesting budget');
    if(typeof before==='number')return typeof after==='number'&&Number.isFinite(after);
    if(before===null)return after===null;
    if(Array.isArray(before))return Array.isArray(after);
    if(!object(before))return typeof before===typeof after;
    return object(after)&&Object.keys(before).every(key=>own(after,key)&&comparable(before[key],after[key],depth+1));
  }
  if(!comparable(previous.environment,result.environment,0))throw new Error('Environment is incompatible with the active kernel state');
  function checkDepth(value,depth=0){
    if(value===null||typeof value!=='object')return;
    if(depth>32)throw new Error('Guest state exceeds the checkpoint nesting budget');
    for(const child of Object.values(value))checkDepth(child,depth+1);
  }
  checkDepth(result.environment);
  checkDepth(result.realm);
  return {environment:result.environment,realm:result.realm};
}

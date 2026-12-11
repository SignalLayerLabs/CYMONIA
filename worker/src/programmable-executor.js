import wasm from './vendor/quickjs.wasm';
import {loadMachine} from './vendor/quickjs.js';
import {executeGuest} from './guest-javascript.js';
import {kernelSource,sourceRevision} from './kernel-source.generated.js';

let runtime;
function machine(){
  return runtime??=loadMachine(wasm).catch(error=>{runtime=null;throw error;});
}

export default {
  async fetch(request){
    if(request.method!=='POST'||new URL(request.url).pathname!=='/execute')return new Response(null,{status:404});
    const body=await request.text();
    if(body.length>3*1024*1024)return Response.json({error:'Guest request exceeds the transfer budget'},{status:413});
    let invocation;
    try{invocation=JSON.parse(body);}catch{return Response.json({error:'Invalid execution request'},{status:400});}
    if(!invocation||typeof invocation.files!=='object'||!invocation.files||!Array.isArray(invocation.knownImports))
      return Response.json({error:'Invalid execution request'},{status:400});
    if(invocation.sourceRevision&&invocation.sourceRevision!==sourceRevision)
      return Response.json({error:'Executor and world source versions differ during rollout'},{status:503});
    let engine;
    try{engine=await machine();}catch{return Response.json({error:'Guest executor initialization failed'},{status:503});}
    const {path,entry,input,files,mount,seed,minute,knownImports}=invocation;
    const source=invocation.sourceRevision===sourceRevision?kernelSource:mount||{};
    const seen=new Set(knownImports),imports={};
    try{
      const value=executeGuest(engine,{path,entry,input,seed,minute,readFile:name=>{
        if(Object.hasOwn(files,name))return files[name];
        if(!Object.hasOwn(source,name))return undefined;
        if(!seen.has(name))imports[name]=source[name];
        return source[name];
      }});
      return Response.json({value,imports});
    }catch(error){return Response.json({error:String(error?.message||error).slice(0,600)},{status:422});}
  },
};

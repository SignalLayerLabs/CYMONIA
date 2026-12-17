const MEMORY_BYTES=8*1024*1024;
const RESULT_CODE_UNITS=256*1024;
const STACK_BYTES=192*1024;
const EXECUTION_MS=150;
const INTERRUPT_POLLS=128;
const JOB_LIMIT=128;

export function guestPath(path,base='/'){
  if(typeof path!=='string'||path.length>256||!path||!/^[a-zA-Z0-9._/-]+$/.test(path))throw new Error('Invalid world path');
  const parts=path.startsWith('/')?[]:base.split('/').slice(1,-1);
  for(const part of path.split('/')){
    if(!part||part==='.')continue;
    if(part==='..'){
      if(!parts.length)throw new Error('Path outside the world filesystem');
      parts.pop();
    }else parts.push(part);
  }
  return '/'+parts.join('/');
}

function literal(value){
  return JSON.stringify(JSON.stringify(value));
}

export function executeGuest(machine,{path,entry,input,readFile,seed=1,minute=0}){
  const runtime=machine.newRuntime();
  let context;
  try{
    runtime.setMemoryLimit(MEMORY_BYTES);
    runtime.setMaxStackSize(STACK_BYTES);
    runtime.setModuleLoader(name=>{
      const source=readFile(name);
      return typeof source==='string'?source:{error:new Error('World file not found: '+name)};
    },(base,name)=>{
      if(!name.startsWith('.')&&!name.startsWith('/'))return {error:new Error('Use an absolute or relative world path')};
      return guestPath(name,base);
    });
    context=runtime.newContext();
    const deadline=performance.now()+EXECUTION_MS;
    let polls=0;
    runtime.setInterruptHandler(()=>++polls>INTERRUPT_POLLS||performance.now()>=deadline);
    function check(result){
      try{
        if(result.error){
          const error=context.dump(result.error);
          throw new Error(String(error?.message||error?.name||error).slice(0,600));
        }
      }finally{result.dispose();}
    }
    check(context.evalCode(`
      (() => {
        let seed = ${Number(seed)>>>0};
        const now = ${Math.trunc(minute*60000)};
        // The native simulation clones plain data in its design, cognition
        // and physics modules. Keep the operation entirely inside QuickJS.
        globalThis.structuredClone ??= function(value) {
          const seen = new Map();
          function copy(item) {
            if (typeof item === 'function' || typeof item === 'symbol') throw new TypeError('Expected world data');
            if (item === null || typeof item !== 'object') return item;
            if (seen.has(item)) return seen.get(item);
            const array = Array.isArray(item);
            const proto = Object.getPrototypeOf(item);
            if (!array && proto !== null && proto !== Object.prototype) throw new TypeError('Expected plain world data');
            const out = array ? new Array(item.length) : {};
            seen.set(item, out);
            for (const key of Object.keys(item)) Object.defineProperty(out, key, {
              value: copy(item[key]), enumerable: true, writable: true, configurable: true
            });
            return out;
          }
          return copy(value);
        };
        const OriginalDate = Date;
        globalThis.Date = class extends OriginalDate {
          constructor(...args) { super(...(args.length ? args : [now])); }
          static now() { return now; }
        };
        Math.random = () => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return seed / 4294967296;
        };
      })();
    `,'/sandbox.js'));
    const evaluation=context.evalCode(`
      import * as program from ${JSON.stringify(guestPath(path))};
      if (typeof program[${JSON.stringify(entry)}] !== "function") throw new Error("Missing export: " + ${JSON.stringify(entry)});
      const value = await program[${JSON.stringify(entry)}](JSON.parse(${literal(input)}));
      globalThis.__worldResult = JSON.stringify({value});
    `,'/entry.mjs',{type:'module'});
    if(evaluation.error)check(evaluation);
    try{
      check(runtime.executePendingJobs(JOB_LIMIT));
      if(runtime.hasPendingJob())throw new Error('Guest exceeded the job processing budget');
      const settled=context.getPromiseState(evaluation.value);
      if(settled.type==='rejected'){
        try{
          const error=context.dump(settled.error);
          throw new Error(String(error?.message||error?.name||error).slice(0,600));
        }finally{settled.error.dispose();}
      }
      if(settled.type==='fulfilled'&&!settled.notAPromise)settled.value.dispose();
      if(settled.type==='pending')throw new Error('Pending guest jobs require an unavailable external event');
    }finally{evaluation.dispose();}
    const result=context.getProp(context.global,'__worldResult');
    try{
      if(context.typeof(result)!=='string')throw new Error('Guest module did not return a serializable result');
      if(context.getLength(result)>RESULT_CODE_UNITS)throw new Error('Guest result exceeds the transfer budget');
      const codeUnits=context.getString(result);
      if(codeUnits.length>RESULT_CODE_UNITS)throw new Error('Guest result exceeds the transfer budget');
      return JSON.parse(codeUnits).value;
    }finally{result.dispose();}
  }finally{
    context?.dispose();
    runtime.dispose();
  }
}

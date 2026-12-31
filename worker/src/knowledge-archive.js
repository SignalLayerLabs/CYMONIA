import {bindEntityMembership,bindKnowledgeStorage,bindKnowledgeView} from '../../world/knowledge-storage.js';
import {hash32} from '../../world/rng.js';
import {deflateSync,inflateSync} from './vendor/fflate.js';
import {archiveDigest} from './archive-digest.js';
import {CompactStringIndex} from '../../world/compact-string-index.js';

const PAGE_UNITS=65536,CACHE_UNITS=524288,DIRTY_UNITS=524288;
const BACKING_BYTES=32*1024*1024;
const BIN_BYTES=1024*1024,BIN_CACHE_BYTES=2*1024*1024;
const VERIFY_BATCH_BINS=32,VERIFY_BATCH_BYTES=512*1024;
const INDEX_STRINGS=65536,INDEX_STRING_UNITS=2*1024*1024;
const MIN_COMPACT_KNOWN_ENTITIES=512;
const MIN_BASE_RECORDS=4096,MAX_BASE_BYTES=4*1024*1024;
const HOT_MEMBERSHIP_BYTES=1024*1024,HOT_MEMBERSHIP_STORES=32,HOT_MEMBERSHIP_DELTA=128,HOT_MEMBERSHIP_WARMUP=8;
const BASE_FIELDS=['concepts','entities','rows','offsets','sourceCounts','active'];
const DELTA_FORMAT='knowledge-index-delta-v1';
const encoder=new TextEncoder(),decoder=new TextDecoder();
async function digestHex(bytes){
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
const numeric=key=>typeof key==='string'&&/^(0|[1-9][0-9]*)$/.test(key);
// Parsed strings can retain their large Citizen JSON backing buffer in V8.
// Logical indexes must own small strings independently of evicted records.
const ownedString=value=>typeof value==='string'?JSON.parse(JSON.stringify(value)):value;
function undefinedConcepts(concepts){
  const absent=[];
  for(let i=0;i<concepts.length;i++)if(concepts.at(i)===undefined)absent.push(i);
  return absent;
}
function restoreAbsentConcepts(concepts,indices=[]){
  if(!Array.isArray(concepts)||!Array.isArray(indices))throw new Error('knowledge_absent_concept_mask_invalid');
  for(const index of indices){if(!Number.isSafeInteger(index)||index<0||index>=concepts.length||concepts[index]!==null)
    throw new Error('knowledge_absent_concept_mask_invalid');concepts[index]=undefined;}
}

// Keep the existing array interface while owning compact numeric storage.
// Cold restore owns exactly its existing rows. The first new observation can
// grow seven columns across every living citizen in the same pulse.
const columnStorage=new WeakMap();
const columnTypes={1:Uint8Array,2:Uint16Array,3:Uint16Array,4:Uint32Array};
function indexColumn(source=[],boolean=false,minimumBytes=2,encode=null){
  let length=source.length,capacity=length,width=boolean?1:minimumBytes;
  let data=new columnTypes[width](boolean?Math.ceil(capacity/8):capacity);
  // A third byte covers large shared dictionaries without widening millions
  // of positions to four bytes. Keep native search over the low words.
  let high=null;
  const read=boolean?index=>Boolean(data[index>>3]&(1<<(index&7))):
    index=>high?data[index]+high[index]*65536:data[index];
  function indexOf(value,fromIndex){
    const words=data.subarray(0,length);
    if(!high)return words.indexOf(value,fromIndex);
    const low=value&0xffff;
    for(let i=words.indexOf(low,fromIndex);i!==-1;i=words.indexOf(low,i+1)){
      if(read(i)===value)return i;
    }
    return -1;
  }
  function write(index,value){
    if(boolean?typeof value!=='boolean':!Number.isSafeInteger(value)||value<0||value>=0xffffffff)
      throw new Error('knowledge_index_value_invalid');
    const needed=boolean||value<=0xff?1:value<=0xffff?2:value<=0xffffff?3:4;
    if(index>=capacity||needed>width){
      if(index>=capacity)capacity=Math.max(64,capacity+Math.min(256,Math.ceil(capacity/2)),index+1);
      width=Math.max(width,needed);
      const size=boolean?Math.ceil(capacity/8):capacity;
      if(width===3){
        const nextHigh=new Uint8Array(size);
        if(high)nextHigh.set(high);
        high=nextHigh;
      }
      if(data.length!==size||!(data instanceof columnTypes[width])){
        const next=new columnTypes[width](size);
        next.set(data);
        if(width===4&&high){
          for(let i=0;i<high.length;i++)next[i]+=high[i]*65536;
          high=null;
        }
        data=next;
      }
    }
    if(boolean){
      const byte=index>>3,mask=1<<(index&7);
      if(value)data[byte]|=mask;else data[byte]&=~mask;
    }else{
      data[index]=value;
      if(high)high[index]=value>>>16;
    }
  }
  for(let i=0;i<length;i++)write(i,encode?encode(source[i],i):source[i]);
  const batch=(start,end)=>boolean||high?Array.from({length:end-start},(_,i)=>read(start+i)):
    Array.from(data.subarray(start,end));
  const column=numericArray(()=>length,read,(index,value)=>{
    write(index,value);length=Math.max(length,index+1);
  },batch);
  columnStorage.set(column,{batch,bytes:()=>data.byteLength+(high?.byteLength||0),
    read:index=>index<length?read(index):undefined,
    includes:(value,fromIndex)=>indexOf(value,fromIndex)!==-1,indexOf});
  return column;
}

function numericArray(size,read,write,batch){
  return new Proxy([],{
    get(target,key,receiver){if(key==='length')return size();
      if(key==='toJSON')return ()=>batch(0,size());
      if(numeric(key)){const index=Number(key);return index<size()?read(index):undefined;}
      return Reflect.get(target,key,receiver);},
    has(target,key){return numeric(key)?Number(key)<size():Reflect.has(target,key);},
    ownKeys(){return Array.from({length:size()},(_,i)=>String(i)).concat('length');},
    getOwnPropertyDescriptor(target,key){return numeric(key)&&Number(key)<size()?
      {value:undefined,writable:true,enumerable:true,configurable:true}:Reflect.getOwnPropertyDescriptor(target,key);},
    set(target,key,value){
      if(key==='length'){if(value!==size())throw new Error('knowledge_index_length_mutation');return true;}
      if(!numeric(key))throw new Error('knowledge_index_mutation');
      const index=Number(key);write(index,value);return true;
    }
  });
}

// Most restored records are consecutive offsets on the same page. Store the
// starts of these runs, retaining the original order and exact numeric values.
// Pass only the compact representation to the long-lived proxy closures.
function restoredColumn(source,width,step){
  if(source.length<MIN_BASE_RECORDS)return indexColumn(source,false,width);
  const runs=[];
  for(let i=0;i<source.length;i++){
    const value=source[i];
    if(!Number.isSafeInteger(value)||value<0||value>=0xffffffff)
      throw new Error('knowledge_index_value_invalid');
    if(i===0||value!==source[i-1]+step)runs.push(i,value);
    if(runs.length*4>=source.length*width*.75)return indexColumn(source,false,width);
  }
  return runColumn(Uint32Array.from(runs),source.length,width,step);
}

function runColumn(runs,length,width,step){
  let cursor=0,dense=null;
  const changed=new Map();
  function read(index){
    if(index>=length)return undefined;
    if(dense)return dense[index];
    const replacement=changed.get(index);
    if(replacement!==undefined)return replacement;
    const next=cursor+2;
    if(index<runs[cursor]||(next<runs.length&&index>=runs[next])){
      // Sequential scans usually need only the adjacent run.
      if(index>=runs[next]&&(next+2===runs.length||index<runs[next+2]))cursor=next;
      else{
        let lo=0,hi=runs.length/2;
        while(lo+1<hi){
          const mid=(lo+hi)>>>1;
          if(runs[2*mid]<=index)lo=mid;else hi=mid;
        }
        cursor=lo*2;
      }
    }
    return runs[cursor+1]+(index-runs[cursor])*step;
  }
  const batch=(start,end)=>Array.from({length:end-start},(_,i)=>read(start+i));
  function write(index,value){
    if(!Number.isSafeInteger(value)||value<0||value>=0xffffffff)
      throw new Error('knowledge_index_value_invalid');
    // Keep ordinary edits and appends sparse. A heavily rewritten column
    // returns to the bounded adaptive representation used by fresh records.
    if(!dense&&(index>length||changed.size>=length/64)){
      dense=indexColumn(batch(0,length),false,width);
      changed.clear();runs=null;
    }
    if(dense)dense[index]=value;
    else changed.set(index,value);
    length=Math.max(length,index+1);
  }
  const column=numericArray(()=>length,read,write,batch);
  columnStorage.set(column,{read,batch,bytes:()=>dense?columnStorage.get(dense).bytes():runs.byteLength+changed.size*64});
  return column;
}

export function knowledgeColumnBatch(column){return columnStorage.get(column)?.batch;}
export function knowledgeColumnRead(column){return columnStorage.get(column)?.read;}

export function checkpointColumn(length,at){
  const batch=(start,end)=>{
    const values=new Array(end-start);
    for(let i=start;i<end;i++)values[i-start]=at(i);
    return values;
  };
  const column={length,at,toJSON:()=>batch(0,length)};
  columnStorage.set(column,{batch});
  return column;
}

// The two largest logical columns contain many references to the same
// immutable strings. Keep ownership and ordering private in each column,
// while keeping a shared string dictionary for the live archive.
// Store the canonical string dictionary in blocks after restore. The lookup
// table retains the original numeric IDs. Offsets count UTF-16 code units,
// preserving even empty strings, supplementary characters and lone surrogates.
class ArchiveStrings {
  constructor(){
    this.blocks=[];
    this.tail=[];
    this.length=2; // null and undefined
  }
  push(value){
    this.tail.push(value);
    this.length++;
  }
  at(index){
    if(index===0)return null;
    if(index===1)return undefined;
    const offset=index-2,block=this.blocks[offset>>>9];
    if(!block)return this.tail[offset-this.blocks.length*512];
    if(Array.isArray(block))return block[offset&511];
    const i=offset&511;
    return block.text.slice(block.starts[i],block.starts[i+1]);
  }
  compact(){
    let start=0;
    while(this.tail.length-start>=512){
      const values=this.tail.slice(start,start+512);
      start+=512;
      let units=0;
      const starts=new Uint32Array(513);
      for(let i=0;i<512;i++)starts[i+1]=units+=values[i].length;
      // Avoid joining a pathological group of long citizen-defined strings.
      this.blocks.push(units>65536?values:{text:values.join(''),starts});
    }
    if(start)this.tail=this.tail.slice(start);
  }
}

class SharedStringColumn {
  constructor(archive,source=[],shareNestedStrings=true){
    this.archive=archive;
    this.shareNestedStrings=shareNestedStrings;
    this.other=new Map();
    this.load(source);
  }
  load(source){
    this.codes=indexColumn(source,false,2,(value,index)=>this.encode(value,index));
    this.readCode=columnStorage.get(this.codes).read;
    this.indexOfCode=columnStorage.get(this.codes).indexOf;
    this.restore=null;
  }
  park(restore){
    if(this.restore||this.length<=128)return;
    const length=this.length,start=length-128;
    const tail=Uint32Array.from({length:128},(_,i)=>this.readCode(start+i));
    this.codes=null;
    this.restore=restore;
    this.parkedLength=length;
    this.readCode=index=>{
      if(index>=start)return tail[index-start];
      this.load(restore());
      return this.readCode(index);
    };
    this.indexOfCode=(value,from)=>{
      this.load(restore());
      return this.indexOfCode(value,from);
    };
  }
  get length(){return this.codes?.length??this.parkedLength;}
  get byteLength(){return this.codes?columnStorage.get(this.codes).bytes():128*4;}
  encode(value,index){
    this.other.delete(index);
    if(value===null)return 0;
    if(typeof value==='string')return this.archive.stringCode(value);
    if(value!==undefined){
      const stored=this.shareNestedStrings&&Array.isArray(value)?value.map(item=>typeof item==='string'
        ?this.archive.columnStrings.at(this.archive.stringCode(item)):item):value;
      this.other.set(index,stored);
    }
    return 1;
  }
  set(index,value){
    if(this.restore)this.load(this.restore());
    this.codes[index]=this.encode(value,index);
  }
  at(index){
    const code=this.readCode(index);
    return code===1?this.other.get(index):this.archive.columnStrings.at(code);
  }
  matches(index,id,knownCode){
    const code=this.readCode(index);
    if(code!==1)return knownCode!==undefined&&code===knownCode;
    const value=this.other.get(index);
    return value===id||Array.isArray(value)&&value.includes(id);
  }
  *[Symbol.iterator](){
    const length=this.length;
    for(let i=0;i<length;i++)yield this.at(i);
  }
}

// Keep a small exact cache per resident instead of allocating two bitsets
// covering every code ever seen by the civilization. Missing or colliding
// keys fall back to the resident's own packed column, never to another
// resident's knowledge. Zero is empty, the sign stores presence.
class CodeMembership {
  constructor(){this.entries=new Int32Array(512);}
  // Four ways at the same fixed memory cost. Nearby objects and concepts
  // often collide in their low bits; retain a bounded MRU set per bucket.
  get(code){
    if(!Number.isSafeInteger(code)||code<0||code>=0x7fffffff)return undefined;
    const base=(code&127)*4,wanted=code+1;
    for(let i=base;i<base+4;i++){
      const entry=this.entries[i];
      if(Math.abs(entry)!==wanted)continue;
      for(let j=i;j>base;j--)this.entries[j]=this.entries[j-1];
      this.entries[base]=entry;
      return entry>0;
    }
    return undefined;
  }
  set(code,present){
    if(!Number.isSafeInteger(code)||code<0||code>=0x7fffffff)return present;
    const base=(code&127)*4,wanted=code+1;
    let i=base+3;
    for(let j=base;j<base+4;j++)if(Math.abs(this.entries[j])===wanted){i=j;break;}
    for(let j=i;j>base;j--)this.entries[j]=this.entries[j-1];
    this.entries[base]=present?wanted:-wanted;
    return present;
  }
}

function compactEntityList(archive,values){
  // Live membership appends IDs and keeps the existing ordered array reads.
  const column=new SharedStringColumn(archive,values,false),read=i=>column.at(i);
  let membership=null;const hotKey={};
  const has=value=>{
    const code=value===null?0:archive.columnStringCodes.get(value);
    if(code===undefined)return typeof value!=='string'&&Array.prototype.includes.call(list,value);
    membership??=new CodeMembership();
    return membership.get(code)??membership.set(code,archive.hotHasColumn(hotKey,code,column,null,1024)??(column.indexOfCode(code,0)!==-1));
  };
  const append=(...incoming)=>{
    for(const entry of incoming){
      const index=column.length;
      column.set(index,entry);
      const code=column.readCode(index);membership?.set(code,true);archive.updateHotConcept(hotKey,code,true);
    }
    return column.length;
  };
  const at=index=>{
    const offset=Math.trunc(index)||0;
    return read(offset<0?column.length+offset:offset);
  };
  const includes=(value,fromIndex)=>{
    if(membership&&fromIndex===undefined&&typeof value==='string')return has(value);
    const code=value===null?0:archive.columnStringCodes.get(value);
    if(code!==undefined)return column.indexOfCode(code,fromIndex)!==-1;
    if(typeof value==='string')return false;
    return Array.prototype.includes.call(list,value,fromIndex);
  };
  const list=new Proxy([],{
    get(target,key,receiver){
      if(key==='length')return column.length;
      if(key==='push')return append;
      if(key==='at')return at;
      if(key==='includes')return includes;
      if(key===Symbol.iterator)return ()=>column[Symbol.iterator]();
      if(numeric(key))return read(Number(key));
      return Reflect.get(target,key,receiver);
    },
    has(target,key){return numeric(key)?Number(key)<column.length:Reflect.has(target,key);},
    ownKeys(target){return Array.from({length:column.length},(_,i)=>String(i)).concat(Reflect.ownKeys(target));},
    getOwnPropertyDescriptor(target,key){
      if(numeric(key)&&Number(key)<column.length)
        return {value:read(Number(key)),writable:true,enumerable:true,configurable:true};
      return Reflect.getOwnPropertyDescriptor(target,key);
    },
    set(target,key,value){
      if(numeric(key)&&Number(key)<=column.length){
        const index=Number(key);
        if(index===column.length)append(value);
        else{column.set(index,value);membership=null;archive.dropHotMembership(hotKey);columnStorage.get(list).revision++;}
        return true;
      }
      if(key==='length'&&value===column.length)return true;
      throw new Error('known_entity_list_requires_contiguous_membership');
    },
  });
  columnStorage.set(list,{read,revision:0,releaseMembership:()=>{membership=null;archive.dropHotMembership(hotKey);},park:restore=>{archive.dropHotMembership(hotKey);column.park(restore);},batch:(start,end)=>{
    const result=new Array(end-start);
    for(let i=start;i<end;i++)result[i-start]=read(i);
    return result;
  }});
  bindEntityMembership(list,has);
  return list;
}

// Immutable compressed pages are packed once into durable bins. The guarded
// checkpoint owns the bin descriptors and logical order; caches are disposable.
export class KnowledgeArchive {
  constructor(sql,{hydrateEntry=()=>{},maxBackingBytes=BACKING_BYTES,maxBinCacheBytes=BIN_CACHE_BYTES,
    maxIndexStrings=INDEX_STRINGS,maxIndexStringUnits=INDEX_STRING_UNITS}={}){
    this.sql=sql;this.bins=new Map();this.binCache=new Map();this.binCacheBytes=0;this.maxBinCacheBytes=maxBinCacheBytes;
    this.sqlRowsRead=0;this.sqlRowsWritten=0;
    this.hydrateEntry=hydrateEntry;this.maxBackingBytes=maxBackingBytes;
    this.pages=new Map();this.backingBytes=0;this.nextPageId=1;this.citizenStores=new WeakMap();
    this.cache=new Map();this.cachedCodeUnits=0;this.stores=new Set();
    this.serializedCache=new Map();this.serializedCodeUnits=0;
    this.dirtyCodeUnits=0;this.pageRefs=new Map();this.pageCounts=new Map();this.pageReads=0;
    this.offsetCache=new Map();
    this.deadPages=new Set();
    this.entityMatchCache=new Map();this.entityMatchIndices=0;
    this.hotMembership=new Map();this.hotMembershipBytes=0;this.hotMembershipMisses=new WeakMap();
    this.columnStrings=new ArchiveStrings();this.columnStringCodes=new CompactStringIndex(this.columnStrings);
    this.indexStringPool=new Map();this.indexStringPoolUnits=0;this.indexStringPoolHits=0;
    this.maxIndexStrings=maxIndexStrings;this.maxIndexStringUnits=maxIndexStringUnits;
  }
  dispose(){
    this.pages.clear();this.cache.clear();this.serializedCache.clear();this.stores.clear();this.citizenStores=new WeakMap();
    this.pageRefs.clear();this.pageCounts.clear();this.offsetCache.clear();
    this.deadPages.clear();
    this.entityMatchCache.clear();this.entityMatchIndices=0;
    this.clearHotMembership();
    this.columnStrings=new ArchiveStrings();this.columnStringCodes=new CompactStringIndex(this.columnStrings);
    this.indexStringPool.clear();this.indexStringPoolUnits=0;this.indexStringPoolHits=0;
    this.bins.clear();this.binCache.clear();this.binCacheBytes=0;
    this.backingBytes=0;this.cachedCodeUnits=0;this.serializedCodeUnits=0;this.dirtyCodeUnits=0;
    this.hydrateEntry=()=>{};
  }
  stats(){
    let logicalIndexBytes=0,residentStringColumnBytes=0;
    for(const store of this.stores){
      residentStringColumnBytes+=store.concepts.byteLength+store.entities.byteLength;
      for(const column of [store.rows,store.offsets,store.sourceCounts,store.active])
        logicalIndexBytes+=columnStorage.get(column).bytes();
    }
    return {logicalIndexBytes,residentStringColumnBytes,hotMembershipBytes:this.hotMembershipBytes,residentIndexStrings:this.columnStrings.length-2,cachedCodeUnits:this.cachedCodeUnits,dirtyCodeUnits:this.dirtyCodeUnits,
    cachedPages:this.cache.size,pageReads:this.pageReads,livePages:this.pageRefs.size,
    serializedCodeUnits:this.serializedCodeUnits,compressedBytes:this.backingBytes+this.binCacheBytes,
    pendingCompressedBytes:this.backingBytes,cachedBinBytes:this.binCacheBytes,archivedCompressedBytes:[...this.bins.values()].reduce((n,b)=>n+b.size,0),
    maxCompressedBytes:this.maxBackingBytes,storage:this.sql?'packed-sqlite':'compressed-ram',sqlRowsRead:this.sqlRowsRead,sqlRowsWritten:this.sqlRowsWritten,
    indexStringPoolEntries:this.indexStringPool.size,indexStringPoolUnits:this.indexStringPoolUnits,indexStringPoolHits:this.indexStringPoolHits};}
  // Large residents have thousands of exact concept codes. A bounded LRU
  // of sorted numeric membership directories turns repeated cache misses into
  // binary searches. It stores no strings/evidence and never enters a seal.
  dropHotMembership(store){
    const entry=this.hotMembership.get(store);
    this.hotMembershipMisses.delete(store);
    if(entry){this.hotMembershipBytes-=entry.bytes;this.hotMembership.delete(store);}
  }
  clearHotMembership(){this.hotMembership.clear();this.hotMembershipBytes=0;this.hotMembershipMisses=new WeakMap();}
  hotHasConcept(store,code){
    return this.hotHasColumn(store,code,store.concepts,columnStorage.get(store.active).read,MIN_BASE_RECORDS);
  }
  hotHasColumn(store,code,column,active,minimum){
    const length=column.length,bytes=length*4;
    if(length<minimum||bytes>HOT_MEMBERSHIP_BYTES)return undefined;
    let entry=this.hotMembership.get(store);
    if(!entry){
      const misses=(this.hotMembershipMisses.get(store)||0)+1;
      this.hotMembershipMisses.set(store,misses);
      if(misses<HOT_MEMBERSHIP_WARMUP)return undefined;
      this.hotMembershipMisses.delete(store);
      while(this.hotMembershipBytes+bytes>HOT_MEMBERSHIP_BYTES||this.hotMembership.size>=HOT_MEMBERSHIP_STORES)
        this.dropHotMembership(this.hotMembership.keys().next().value);
      const codes=new Uint32Array(length);
      let count=0;
      for(let i=0;i<length;i++)if(!active||active(i)){
        const value=column.readCode(i);
        if(value!==1)codes[count++]=value;
      }
      entry={codes:codes.subarray(0,count).sort(),bytes,delta:new Map()};
      this.hotMembership.set(store,entry);this.hotMembershipBytes+=bytes;
    }else{
      this.hotMembership.delete(store);this.hotMembership.set(store,entry);
    }
    if(entry.delta.has(code))return entry.delta.get(code);
    let lo=0,hi=entry.codes.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(entry.codes[mid]<code)lo=mid+1;else hi=mid;}
    return entry.codes[lo]===code;
  }
  updateHotConcept(store,code,present){
    const entry=this.hotMembership.get(store);
    if(!entry)return;
    entry.delta.set(code,present);
    if(entry.delta.size>HOT_MEMBERSHIP_DELTA)this.dropHotMembership(store);
  }
  stringCode(value){
    const prior=this.columnStringCodes.get(value);
    if(prior!==undefined){this.indexStringPoolHits++;return prior;}
    // The permanent directory already interns these keys. A second LRU would
    // retain duplicate buckets and churn on every high-cardinality restore.
    const code=this.columnStrings.length,owned=ownedString(value);
    this.columnStrings.push(owned);this.columnStringCodes.set(owned,code);
    return code;
  }
  internIndexString(value){
    if(typeof value!=='string')return value;
    const prior=this.indexStringPool.get(value);
    if(prior!==undefined){this.indexStringPoolHits++;return prior;}
    const owned=ownedString(value);
    // Cache only immutable primitive values, never personal membership or
    // evidence. Eviction cannot change knowledge, sources, or array order.
    if(this.maxIndexStrings<1||owned.length>4096||owned.length>this.maxIndexStringUnits)return owned;
    this.indexStringPool.set(owned,owned);this.indexStringPoolUnits+=owned.length;
    while(this.indexStringPool.size>this.maxIndexStrings||this.indexStringPoolUnits>this.maxIndexStringUnits){
      const first=this.indexStringPool.keys().next().value;
      this.indexStringPoolUnits-=first.length;this.indexStringPool.delete(first);
    }
    return owned;
  }
  shareCitizenEntityIds(citizen){
    const ids=citizen.knownEntityIds;
    if(!Array.isArray(ids)||columnStorage.has(ids))return;
    if(ids.length>=MIN_COMPACT_KNOWN_ENTITIES){
      citizen.knownEntityIds=compactEntityList(this,ids);
      return;
    }
    for(let i=0;i<ids.length;i++)ids[i]=this.internIndexString(ids[i]);
  }
  dropEntityMatches(entry){
    this.entityMatchCache.delete(entry);this.entityMatchIndices-=entry.indices.length;
    entry.store.entityCache.delete(entry.id);entry.store.entityCacheIndices-=entry.indices.length;
  }
  retainEntityMatches(store,id,indices,length){
    const prior=store.entityCache.get(id);
    if(prior)this.dropEntityMatches(prior);
    // Both per-Citizen and whole-isolate bounds apply, including empty matches.
    // Large queries still return every record; only cache admission is limited.
    if(indices.length>8192)return;
    const entry={store,id,indices,length};
    store.entityCache.set(id,entry);store.entityCacheIndices+=indices.length;
    this.entityMatchCache.set(entry,entry);this.entityMatchIndices+=indices.length;
    while(store.entityCache.size>128||store.entityCacheIndices>8192)this.dropEntityMatches(store.entityCache.values().next().value);
    while(this.entityMatchCache.size>16384||this.entityMatchIndices>65536)this.dropEntityMatches(this.entityMatchCache.keys().next().value);
  }
  readBinBytes(id){
    const descriptor=this.bins.get(id);
    if(!descriptor)throw new Error('knowledge_bin_descriptor_missing');
    let row;
    try{row=[...this.sql.exec('SELECT data FROM knowledge_bins WHERE id=?',id)][0];this.sqlRowsRead++;}
    catch(error){throw new Error('knowledge_bin_load_failed',{cause:error});}
    if(!row)throw new Error('knowledge_bin_missing');
    const bytes=new Uint8Array(row.data);
    if(bytes.length!==descriptor.size)throw new Error('knowledge_bin_integrity');
    return bytes;
  }
  readBin(id){
    const cached=this.binCache.get(id);
    if(cached){this.binCache.delete(id);this.binCache.set(id,cached);return cached;}
    const bytes=this.readBinBytes(id);
    if(archiveDigest(bytes)!==this.bins.get(id).sha256)throw new Error('knowledge_bin_integrity');
    if(bytes.length<=this.maxBinCacheBytes){
      this.binCache.set(id,bytes);this.binCacheBytes+=bytes.length;
      while(this.binCacheBytes>this.maxBinCacheBytes){const first=this.binCache.keys().next().value;
        this.binCacheBytes-=this.binCache.get(first).length;this.binCache.delete(first);}
    }
    return bytes;
  }
  async verifyBacking(yieldRuntime=async()=>{}){
    this.releaseRestoreAliases();
    // Mature snapshots may reference thousands of small bins. Bound each
    // verification batch by rows and bytes without caching the cold archive.
    let batch=[],batchBytes=0;
    const verifyBatch=async()=>{
      await Promise.all(batch.map(async id=>{
        const sha256=await digestHex(this.readBinBytes(id));
        if(sha256!==this.bins.get(id).sha256)throw new Error('knowledge_bin_integrity');
      }));
      batch=[];
      batchBytes=0;
      await yieldRuntime();
    };
    for(const id of this.referencedBins()){
      const size=this.bins.get(id)?.size??0;
      if(batch.length&&(batch.length>=VERIFY_BATCH_BINS||batchBytes+size>VERIFY_BATCH_BYTES))await verifyBatch();
      batch.push(id);
      batchBytes+=size;
    }
    if(batch.length)await verifyBatch();
  }
  releaseRestoreAliases(){
    this.columnStrings.compact();
    // The duplicate concept columns only check aliasing during cold restore.
    // Keep the canonical citizen columns and the verified immutable page data.
    for(const page of this.pages.values())if(page.conceptAliases){page.conceptAliases=null;delete page.otherAliases;}
    if(this.pages.size>=8192)for(const page of this.pages.values())page.ends=null;
  }
  backingFingerprint(){
    const bins=this.referencedBins().sort().map(id=>[id,this.bins.get(id)?.size]);
    return archiveDigest(encoder.encode(JSON.stringify(bins)));
  }
  referencedBins(){
    const ids=new Set();
    for(const page of this.pages.values())if(page.binId!=null)ids.add(page.binId);
    for(const store of this.stores)if(store.base)ids.add(store.base.id);
    return [...ids];
  }
  // Cold columns only refer to an already verified immutable base. Keep this
  // closure outside attachCheckpoint so it cannot retain decoded JSON or bins.
  coldColumn(base,field){
    return ()=>{
      const bytes=this.readBin(base.id);
      // CompressionStream writes the fixed ten-byte gzip header. Only park
      // such bases, and check the content hash again before synchronous use.
      const raw=inflateSync(bytes.subarray(10,-8),{out:new Uint8Array(base.rawBytes)});
      if(raw.length!==base.rawBytes)throw new Error('knowledge_base_length_invalid');
      const saved=JSON.parse(decoder.decode(raw));
      if(field==='concepts')restoreAbsentConcepts(saved.concepts,saved.undefinedConcepts);
      return saved[field];
    };
  }
  async attachCheckpoint(citizen){
    const delta=citizen.knowledge;
    if(delta?.format!==DELTA_FORMAT)return this.attach(citizen);
    try{
      const {base,changes,pages,bins,fallbackIds}=delta;
      if(!/^[a-f0-9]{64}$/.test(base.id)||!Number.isSafeInteger(base.size)||base.size<1||base.size>BIN_BYTES||
        !Number.isSafeInteger(base.rawBytes)||base.rawBytes<1||base.rawBytes>MAX_BASE_BYTES||
        !Array.isArray(changes)||!Array.isArray(citizen.knownEntityIds))throw new Error('knowledge_base_invalid');
      this.bins.set(base.id,{id:base.id,size:base.size,sha256:base.id});
      const bytes=this.readBinBytes(base.id);
      if(await digestHex(bytes)!==base.id)throw new Error('knowledge_base_integrity');
      const decompressed=new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
      const raw=await new Response(decompressed).arrayBuffer();
      if(raw.byteLength!==base.rawBytes)throw new Error('knowledge_base_length_invalid');
      const saved=JSON.parse(decoder.decode(raw));
      if(!Array.isArray(saved.known)||saved.known.length!==base.knownLength||
        !BASE_FIELDS.every(field=>Array.isArray(saved[field])&&saved[field].length===base.length))
        throw new Error('knowledge_base_columns_invalid');
      citizen.knownEntityIds=saved.known.concat(citizen.knownEntityIds);
      restoreAbsentConcepts(saved.concepts,saved.undefinedConcepts);
      let previous=-1;
      for(const row of changes){
        const index=row.index;
        if(!Number.isSafeInteger(index)||index<=previous||index>saved.concepts.length)throw new Error('knowledge_delta_invalid');
        for(const field of BASE_FIELDS)saved[field][index]=row[field];
        previous=index;
      }
      if(saved.concepts.length!==delta.length)throw new Error('knowledge_delta_length_invalid');
      citizen.knowledge={...saved,format:'knowledge-packed-v2',undefinedConcepts:[],pages,bins,fallbackIds};
      this.restore(citizen);
      const store=this.citizenStores.get(citizen);
      store.bindBase(base,citizen.knownEntityIds);
      if(delta.recent){
        const recent=new Map();
        let units=0;
        for(const [index,text] of delta.recent){
          if(!Number.isSafeInteger(index)||index<0||index>=delta.length||typeof text!=='string'||
            (units+=text.length)>16384)throw new Error('knowledge_recent_invalid');
          recent.set(index,ownedString(text));
        }
        store.recentRecords=recent;
      }
      for(const row of changes)store.changedRows.add(row.index);
      if(citizen.alive===false&&bytes[3]===0){
        if(!changes.length){
          store.concepts.park(this.coldColumn(base,'concepts'));
          store.entities.park(this.coldColumn(base,'entities'));
        }
        if(citizen.knownEntityIds.length===base.knownLength)
          columnStorage.get(citizen.knownEntityIds)?.park(this.coldColumn(base,'known'));
      }
      return citizen.knowledge;
    }catch(error){
      throw new Error('knowledge_index_base_load_failed',{cause:error});
    }
  }
  async stageIndexes(citizens,stage,yieldRuntime){
    let written=0;
    const snapshot=[];
    for(const citizen of citizens){
      const store=this.citizenStores.get(citizen);
      if(!store||store.concepts.length<MIN_BASE_RECORDS){snapshot.push(citizen);continue;}
      const known=citizen.knownEntityIds;
      const invalidated=store.baseKnown!==known||store.knownRevision!==columnStorage.get(known)?.revision;
      if(!store.base||invalidated||store.changedRows.size>=MIN_BASE_RECORDS||
        known.length-store.base.knownLength>=MIN_BASE_RECORDS){
        const built=await store.encodeBase(known);
        if(!built){
          store.bindBase(null,null);
          snapshot.push(citizen);
          continue;
        }
        const {base,bytes}=built;
        await stage(bytes,base.id);
        written++;
        this.sqlRowsWritten++;
        this.bins.set(base.id,{id:base.id,size:base.size,sha256:base.id});
        store.bindBase(base,known);
        if(written%4===0)await yieldRuntime();
      }
      snapshot.push({...citizen,knownEntityIds:known.slice(store.base.knownLength)});
    }
    return {snapshot,written};
  }
  stagedBinCount(){
    this.flush();let count=0,size=0;
    for(const p of this.pages.values())if(p.bytes){if(size&&size+p.bytes.length>BIN_BYTES){count++;size=0;}
      size+=p.bytes.length;if(size>=BIN_BYTES){count++;size=0;}}
    return count+(size?1:0);
  }
  async stageBins(stage,yieldRuntime=async()=>{}){
    this.flush();let items=[],size=0;
    const flush=async()=>{
      if(!items.length)return;
      const data=new Uint8Array(size);let offset=0;
      for(const [,page] of items){data.set(page.bytes,offset);offset+=page.bytes.length;}
      const sha256=archiveDigest(data),id=await stage(data,sha256);
      this.bins.set(id,{id,size:data.length,sha256});this.sqlRowsWritten++;
      offset=0;
      for(const [,page] of items){const length=page.bytes.length;this.backingBytes-=length;
        delete page.bytes;page.binId=id;page.offset=offset;page.length=length;offset+=length;}
      items=[];size=0;await yieldRuntime();
    };
    for(const item of this.pages)if(item[1].bytes){const length=item[1].bytes.length;
      if(size&&size+length>BIN_BYTES)await flush();
      if(length>1_500_000)throw new Error('knowledge_bin_exceeds_row_limit');
      items.push(item);size+=length;if(size>=BIN_BYTES)await flush();}
    await flush();
  }
  readPage(id){
    if(this.serializedCache.size){this.serializedCache.clear();this.serializedCodeUnits=0;}
    let page=this.cache.get(id);
    if(page){this.cache.delete(id);this.cache.set(id,page);return page.records;}
    const text=this.pageText(id);
    const records=JSON.parse(text);
    if(!Array.isArray(records))throw new Error('knowledge_page_invalid');
    for(const entry of records)this.hydrateEntry(entry);
    page={records,units:text.length};this.pageReads++;
    // A single exceptionally large record is read without retaining its page.
    if(page.units<=CACHE_UNITS){
      this.cache.set(id,page);this.cachedCodeUnits+=page.units;
      while(this.cachedCodeUnits>CACHE_UNITS||this.cache.size>8){const first=this.cache.keys().next().value;
        this.cachedCodeUnits-=this.cache.get(first).units;this.cache.delete(first);}
    }
    return records;
  }
  pageText(id){
    const encoded=this.pages.get(id);
    if(!encoded)throw new Error('knowledge_page_missing');
    // Supply a bounded output buffer: malformed data cannot inflate unboundedly.
    const compressed=encoded.bytes||this.readBin(encoded.binId).subarray(encoded.offset,encoded.offset+encoded.length);
    const bytes=inflateSync(compressed,{out:new Uint8Array(encoded.rawBytes)});
    const text=decoder.decode(bytes);
    if(hash32(text)!==encoded.checksum)throw new Error('knowledge_page_checksum');
    return text;
  }
  pageEnds(id,text){
    const page=this.pages.get(id);
    if(!page)throw new Error('knowledge_page_missing');
    if(page.ends)return page.ends;
    const cached=this.offsetCache.get(id);
    if(cached)return cached;
    // The immutable page already contains all boundaries. Only top-level
    // separators count. Offsets are UTF-16 indices, as in the original writer.
    text??=this.pageText(id);
    const ends=new Uint32Array(this.pageCounts.get(id));
    let depth=0,quoted=false,count=0;
    for(let i=1;i<text.length-1;i++){
      const code=text.charCodeAt(i);
      if(quoted){
        if(code===92)i++;
        else if(code===34)quoted=false;
      }else if(code===34)quoted=true;
      else if(code===91||code===123)depth++;
      else if(code===93||code===125)depth--;
      else if(code===44&&depth===0)ends[count++]=i;
    }
    ends[count++]=text.length-1;
    if(count!==ends.length||depth||quoted||hash32(ends.join(','))!==page.endsChecksum)
      throw new Error('knowledge_page_offsets_invalid');
    this.offsetCache.set(id,ends);
    if(this.offsetCache.size>16)this.offsetCache.delete(this.offsetCache.keys().next().value);
    return ends;
  }
  readSerializedPage(id){
    let text=this.serializedCache.get(id);
    const page=this.pages.get(id);
    if(!page)throw new Error('knowledge_page_missing');
    const cached=text!==undefined;
    if(cached){this.serializedCache.delete(id);this.serializedCache.set(id,text);}
    else{text=this.pageText(id);this.pageReads++;}
    const ends=this.pageEnds(id,text);
    if(hash32(ends.join(','))!==page.endsChecksum||page.activeBits.length!==Math.ceil(ends.length/8)||
      !ends.length||ends[ends.length-1]!==text.length-1||text[0]!=='['||text.at(-1)!==']')throw new Error('knowledge_page_offsets_invalid');
    let start=1;
    for(const end of ends){if(end<=start||end>=text.length)throw new Error('knowledge_page_offsets_invalid');start=end+1;}
    if(!cached&&text.length<=CACHE_UNITS){
      this.serializedCache.set(id,text);this.serializedCodeUnits+=text.length;
      while(this.serializedCodeUnits>CACHE_UNITS||this.serializedCache.size>8){const first=this.serializedCache.keys().next().value;
        this.serializedCodeUnits-=this.serializedCache.get(first).length;this.serializedCache.delete(first);}
    }
    return text;
  }
  beginSerialization(){
    // A checkpoint needs the immutable text, not a second graph of decoded evidence.
    this.cache.clear();this.cachedCodeUnits=0;
  }
  releaseReadCaches({dropLookupIndexes=false}={}){
    this.offsetCache.clear();
    // Packed checkpoint encoding reads directory metadata, never bin bodies.
    // After staging, discard these reloadable copies before allocating gzip
    // and SQLite buffers. Pending pages and every durable descriptor remain.
    this.cache.clear();this.cachedCodeUnits=0;
    this.serializedCache.clear();this.serializedCodeUnits=0;
    this.binCache.clear();this.binCacheBytes=0;
    if(dropLookupIndexes){
      this.clearHotMembership();
      this.columnStrings.compact();
      this.entityMatchCache.clear();this.entityMatchIndices=0;
      for(const store of this.stores){
        store.conceptMembership=null;
        // A separate cache backs the known-entity array. Its canonical
        // codes survive a save and rebuild the lookup on the next query.
        columnStorage.get(store.baseKnown)?.releaseMembership?.();
        store.views.clear();
        store.entityCache.clear();store.entityCacheIndices=0;
      }
    }
  }
  recordUnits(id,offset){
    const ends=this.pageEnds(id);
    if(!ends||!Number.isInteger(offset)||offset<0||offset>=ends.length)throw new Error('knowledge_page_offsets_invalid');
    return ends[offset]-(offset?ends[offset-1]+1:1);
  }
  write(records,handles){
    const text=`[${records.join(',')}]`;
    const input=encoder.encode(text),bytes=deflateSync(input,{level:1}).slice();
    this.releaseDeadPages();
    if(this.backingBytes+bytes.byteLength>this.maxBackingBytes)throw new Error('knowledge_compressed_capacity_exceeded');
    const id=this.nextPageId++;
    const ends=new (text.length<65536?Uint16Array:Uint32Array)(records.length),activeBits=new Uint8Array(Math.ceil(records.length/8));
    let end=1;
    for(let offset=0;offset<handles.length;offset++){
      const {store,index}=handles[offset];
      end+=records[offset].length;ends[offset]=end;end++;
      if(store.active[index])activeBits[offset>>3]|=1<<(offset&7);
    }
    this.pages.set(id,{bytes,rawBytes:input.byteLength,checksum:hash32(text),ends,endsChecksum:hash32(ends.join(',')),activeBits});
    this.backingBytes+=bytes.byteLength;
    this.pageRefs.set(id,handles.length);
    this.pageCounts.set(id,handles.length);
    for(let offset=0;offset<handles.length;offset++){
      const {store,index}=handles[offset],old=store.rows[index];
      if(old)this.releasePage(old);
      store.rows[index]=id;store.offsets[index]=offset;
      if(store.base)store.changedRows.add(index);
      const pending=store.dirty.get(index);
      if(pending){this.dirtyCodeUnits-=pending.units;store.dirty.delete(index);}
    }
  }
  appendBatch(items){
    let records=[],handles=[],units=2;
    const flush=()=>{if(records.length)this.write(records,handles);records=[];handles=[];units=2;};
    for(const item of items){const text=JSON.stringify(item.entry);
      // Bound transient inflation per record. Oversized records fail closed;
      // private evidence is never trimmed and the full checkpoint stays intact.
      if(text.length>500_000&&encoder.encode(text).length>1_500_000)throw new Error('knowledge_record_exceeds_page_limit');
      if(units+text.length+1>PAGE_UNITS)flush();
      records.push(text);handles.push(item);units+=text.length+1;
      if(units>=PAGE_UNITS)flush();
    }
    flush();
  }
  attach(citizen){
    if(citizen.knowledge?.runtimeKnowledgeArchive===this){
      if(citizen.knownEntityIds?.length>=MIN_COMPACT_KNOWN_ENTITIES)this.shareCitizenEntityIds(citizen);
      return citizen.knowledge;
    }
    if(['knowledge-packed-v1','knowledge-packed-v2'].includes(citizen.knowledge?.format)){
      try{return this.restore(citizen);}
      catch(error){if(String(error?.message||error).startsWith('knowledge_'))throw error;
        throw new Error('knowledge_checkpoint_descriptor_invalid',{cause:error});}
    }
    this.shareCitizenEntityIds(citizen);
    if(citizen.knowledge!=null&&!Array.isArray(citizen.knowledge))throw new Error('knowledge_format_invalid');
    const source=citizen.knowledge||[],store=new ArchivedKnowledge(this);
    this.stores.add(store);
    try{
      this.appendBatch((function*(){for(let index=0;index<source.length;index++){
        const entry=source[index];store.indexEntry(index,entry);yield {store,index,entry};
      }})());
    }catch(error){this.releaseStore(store);throw error;}
    const old=this.citizenStores.get(citizen);
    citizen.knowledge=store.array;this.citizenStores.set(citizen,store);
    if(old)this.releaseStore(old);
    return store.array;
  }
  restore(citizen){
    const saved=citizen.knowledge,store=new ArchivedKnowledge(this);
    this.shareCitizenEntityIds(citizen);
    restoreAbsentConcepts(saved.concepts,saved.undefinedConcepts);
    const legacy=saved.format==='knowledge-packed-v1',legacyPages=new Map();
    if(!this.sql)throw new Error('knowledge_packed_storage_unavailable');
    for(const b of saved.bins){
      if(!/^[0-9a-f]{64}$/.test(b.id)||b.id!==b.sha256||!Number.isInteger(b.size)||b.size<1||b.size>1_500_000)throw new Error('knowledge_bin_descriptor_invalid');
      const prior=this.bins.get(b.id);
      if(prior&&(prior.sha256!==b.sha256||prior.size!==b.size))throw new Error('knowledge_bin_descriptor_conflict');
      this.bins.set(b.id,b);
    }
    for(const p of saved.pages){
      if(legacy){restoreAbsentConcepts(p.concepts,p.undefinedConcepts);legacyPages.set(p.id,p.concepts);}
      const {id,binId,offset,length,rawBytes,checksum,ends,endsChecksum,concepts,activeBits}=p,bin=this.bins.get(binId);
      const count=Array.isArray(ends)?ends.length:p.records;
      if(!Number.isSafeInteger(id)||id<1||!bin||!Number.isInteger(offset)||offset<0||!Number.isInteger(length)||length<1||offset+length>bin.size||
        !Number.isInteger(rawBytes)||rawBytes<2||rawBytes>1_500_002||!Number.isSafeInteger(count)||count<=0||count>PAGE_UNITS||
        legacy&&(!Array.isArray(concepts)||!Array.isArray(ends)||count!==concepts.length)||
        !Array.isArray(activeBits)||activeBits.length!==Math.ceil(count/8)||!Number.isInteger(endsChecksum)||
        (ends!==undefined&&(!Array.isArray(ends)||hash32(ends.join(','))!==endsChecksum)))throw new Error('knowledge_page_descriptor_invalid');
      const prior=this.pages.get(id);
      if(prior&&(prior.binId!==binId||prior.offset!==offset||prior.length!==length||prior.checksum!==checksum||prior.endsChecksum!==endsChecksum))throw new Error('knowledge_page_descriptor_conflict');
      if(!prior){
        const EndColumn=rawBytes<65536&&ends?.every(end=>Number.isSafeInteger(end)&&end>=0&&end<=0xffff)
          ?Uint16Array:Uint32Array;
        this.pages.set(id,{binId:bin.id,offset,length,rawBytes,checksum,ends:ends?new EndColumn(ends):null,endsChecksum,
          conceptAliases:new Uint16Array(count),activeBits:new Uint8Array(activeBits)});
        this.pageRefs.set(id,0);this.pageCounts.set(id,count);}
      this.nextPageId=Math.max(this.nextPageId,id+1);
    }
    const n=saved.concepts.length;
    for(const field of ['active','entities','rows','offsets','sourceCounts'])if(!Array.isArray(saved[field])||saved[field].length!==n)throw new Error('knowledge_index_invalid');
    store.concepts=new SharedStringColumn(this,saved.concepts);
    store.conceptMembership=null;
    store.entities=new SharedStringColumn(this,saved.entities);
    store.rows=restoredColumn(saved.rows,2,0);
    store.offsets=restoredColumn(saved.offsets,1,1);
    store.sourceCounts=restoredColumn(saved.sourceCounts,1,0);
    store.active=indexColumn(saved.active,true);
    store.fallbackIds=new Map(saved.fallbackIds.map(([index,id])=>[index,this.internIndexString(id)]));
    for(let i=0;i<n;i++){
      const rowId=store.rows[i],page=this.pages.get(rowId),offset=store.offsets[i];
      if(!page||!Number.isInteger(offset)||offset<0||offset>=this.pageCounts.get(rowId)||legacy&&legacyPages.get(rowId)[offset]!==store.concepts.at(i)||
        Boolean(page.activeBits[offset>>3]&(1<<(offset&7)))!==store.active[i]||!Number.isSafeInteger(store.sourceCounts[i])||store.sourceCounts[i]<0)throw new Error('knowledge_index_record_mismatch');
      if(page.conceptAliases){
        // Zero marks an unclaimed offset. The shifted dictionary code retains
        // both null and undefined as exact aliases across citizens.
        const code=store.concepts.readCode(i)+1,prior=page.conceptAliases[offset];
        if(prior&&(prior!==code||code===2&&page.otherAliases?.get(offset)!==store.concepts.at(i)))
          throw new Error('knowledge_index_record_mismatch');
        if(!prior){
          if(code>0xffff&&page.conceptAliases instanceof Uint16Array)page.conceptAliases=Uint32Array.from(page.conceptAliases);
          page.conceptAliases[offset]=code;
          if(code===2){
            const value=store.concepts.at(i);
            if(value!==undefined){page.otherAliases??=new Map();page.otherAliases.set(offset,value);}
          }
        }
      }else if(this.readPage(rowId)[offset]?.concept!==store.concepts.at(i))throw new Error('knowledge_index_record_mismatch');
      this.pageRefs.set(rowId,this.pageRefs.get(rowId)+1);
      store.sourceCount+=store.sourceCounts[i];
      if(store.active[i])store.activeCount++;
    }
    this.stores.add(store);this.citizenStores.set(citizen,store);citizen.knowledge=store.array;return store.array;
  }
  releaseStore(store){
    this.dropHotMembership(store);
    for(const entry of store.entityCache.values())this.dropEntityMatches(entry);
    for(const id of store.rows)if(id)this.releasePage(id);
    for(const pending of store.dirty.values())this.dirtyCodeUnits-=pending.units;
    this.stores.delete(store);this.releaseDeadPages();
  }
  flush(){
    const archive=this;
    this.appendBatch((function*(){for(const store of archive.stores)
      for(const [index,pending] of store.dirty)yield {store,index,entry:pending.entry};})());
  }
  reclaim(){
    // RAM handles describe every live record. GC runs synchronously between
    // mutations, never while the checkpoint stream is reading these pages.
    const fragmented=new Set([...this.pageRefs].filter(([id,count])=>count>0&&count<this.pageCounts.get(id)/2).map(([id])=>id));
    if(fragmented.size){
      const archive=this;
      this.appendBatch((function*(){for(const store of archive.stores)
        for(let index=0;index<store.rows.length;index++)if(fragmented.has(store.rows[index]))
          yield {store,index,entry:store.raw(index)};})());
    }
    this.releaseDeadPages();
  }
  releaseDeadPages(){
    const dead=this.deadPages;
    if(!dead.size)return;
    for(const id of dead){
      const serialized=this.serializedCache.get(id);
      if(serialized!==undefined){this.serializedCodeUnits-=serialized.length;this.serializedCache.delete(id);}
      this.backingBytes-=this.pages.get(id).bytes?.byteLength||0;this.pages.delete(id);
      const page=this.cache.get(id);if(page){this.cachedCodeUnits-=page.units;this.cache.delete(id);}
      this.pageRefs.delete(id);this.pageCounts.delete(id);this.offsetCache.delete(id);}
    dead.clear();
  }
  releasePage(id){
    const remaining=this.pageRefs.get(id)-1;this.pageRefs.set(id,remaining);
    if(remaining===0)this.deadPages.add(id);
  }
}

class ArchivedKnowledge {
  constructor(archive){
    this.archive=archive;this.concepts=new SharedStringColumn(archive);this.active=indexColumn([],true);this.entities=new SharedStringColumn(archive);
    this.rows=indexColumn();this.offsets=indexColumn();this.conceptMembership=new CodeMembership();this.fallbackIds=new Map();this.dirty=new Map();
    this.activeCount=0;this.sourceCount=0;this.sourceCounts=indexColumn([],false,1);this.views=new Map();
    this.entityCache=new Map();this.entityCacheIndices=0;
    const store=this;
    this.array=bindKnowledgeStorage(new Proxy([],{
      get(target,key,receiver){
        if(key==='runtimeKnowledgeArchive')return archive;
        if(key==='length')return store.concepts.length;
        if(numeric(key))return Number(key)<store.concepts.length?store.view(Number(key)):undefined;
        if(key==='push')return (...entries)=>{for(const entry of entries)store.replace(store.concepts.length,entry);return store.concepts.length;};
        return Reflect.get(target,key,receiver);
      },
      has(target,key){return numeric(key)?Number(key)<store.concepts.length:Reflect.has(target,key);},
      ownKeys(){return [...store.concepts.keys()].map(String).concat('length');},
      getOwnPropertyDescriptor(target,key){return numeric(key)&&Number(key)<store.concepts.length?
        {value:undefined,writable:true,enumerable:true,configurable:true}:Reflect.getOwnPropertyDescriptor(target,key);},
      set(target,key,value){
        if(numeric(key)){store.replace(Number(key),value);return true;}
        if(key==='length'&&value===store.concepts.length)return true;
        throw new Error('knowledge_archive_array_mutation_unsupported');
      }
    }),store);
  }
  bindBase(base,known){
    this.base=base;
    this.baseKnown=known;
    this.knownRevision=columnStorage.get(known)?.revision;
    this.changedRows=new Set();
  }
  async encodeBase(known){
    const column=columnStorage.get(known);
    if(!column)return null;
    const ids=column.batch(0,known.length);
    if(ids.some(id=>typeof id!=='string'))return null;
    const saved={known:ids,concepts:[...this.concepts],entities:[...this.entities],
      undefinedConcepts:undefinedConcepts(this.concepts),rows:this.rows,offsets:this.offsets,
      active:this.active,sourceCounts:this.sourceCounts};
    const raw=encoder.encode(JSON.stringify(saved));
    if(raw.byteLength>MAX_BASE_BYTES)return null;
    const compressed=new Response(raw).body.pipeThrough(new CompressionStream('gzip'));
    const bytes=new Uint8Array(await new Response(compressed).arrayBuffer());
    if(bytes.length>BIN_BYTES)return null;
    return {bytes,base:{id:await digestHex(bytes),size:bytes.length,rawBytes:raw.byteLength,
      length:this.concepts.length,knownLength:known.length}};
  }
  checkpointValue(directory){
    if(this.dirty.size)throw new Error('knowledge_checkpoint_unflushed');
    if(directory){
      if(directory.archive&&directory.archive!==this.archive)throw new Error('knowledge_checkpoint_archive_mismatch');
      directory.archive=this.archive;
    }
    const ids=new Set(),bins=new Set(),pages=[];
    const readRow=columnStorage.get(this.rows).read;
    for(let i=0,size=this.rows.length;i<size;i++)ids.add(readRow(i));
    // Restore walks citizens in wire order and already shares bin and page
    // maps. Write immutable descriptors with their first referencing citizen.
    for(const id of ids){
      if(directory?.pages.has(id))continue;
      const p=this.archive.pages.get(id);
      if(!p||p.bytes||p.binId==null)throw new Error('knowledge_checkpoint_unstaged');
      if(!directory?.bins.has(p.binId)){
        bins.add(p.binId);
        directory?.bins.add(p.binId);
      }
      const ends=directory?.incremental&&this.base?null:this.archive.pageEnds(id);
      pages.push({id,binId:p.binId,offset:p.offset,length:p.length,rawBytes:p.rawBytes,checksum:p.checksum,
        ...(ends?{ends:checkpointColumn(ends.length,i=>ends[i])}:{records:this.archive.pageCounts.get(id)}),endsChecksum:p.endsChecksum,
        // Typical masks fit a single small JSON record. Avoid a generator
        // and several captured closures per page in large archives.
        activeBits:p.activeBits.length<=32?Array.from(p.activeBits):checkpointColumn(p.activeBits.length,i=>p.activeBits[i])});
      directory?.pages.add(id);
    }
    if(directory?.incremental&&this.base){
      const changes=[...this.changedRows].sort((a,b)=>a-b).map(index=>({
        index,concepts:this.concepts.at(index),entities:this.entities.at(index),
        rows:this.rows[index],offsets:this.offsets[index],sourceCounts:this.sourceCounts[index],active:this.active[index],
      }));
      return {format:DELTA_FORMAT,base:this.base,changes,length:this.concepts.length,
        recent:this.recentRecords?[...this.recentRecords]:undefined,
        fallbackIds:[...this.fallbackIds],pages,bins:[...bins].map(id=>this.archive.bins.get(id))};
    }
    const concepts=checkpointColumn(this.concepts.length,i=>this.concepts.at(i));
    const entities=checkpointColumn(this.entities.length,i=>this.entities.at(i));
    return {format:'knowledge-packed-v2',concepts,undefinedConcepts:undefinedConcepts(this.concepts),active:this.active,entities,
      rows:this.rows,offsets:this.offsets,sourceCounts:this.sourceCounts,fallbackIds:[...this.fallbackIds],pages,
      bins:[...bins].map(id=>this.archive.bins.get(id))};
  }
  indexEntry(index,entry){
    this.recentRecords?.delete(index);
    const was=this.active[index],concept=this.concepts.at(index);
    const oldEntities=this.entities.at(index);
    const oldCode=this.concepts.readCode(index);
    if(was)this.activeCount--;
    this.concepts.set(index,entry.concept);this.active[index]=entry.active!==false;
    if(!entry.concept&&entry.id)this.fallbackIds.set(index,this.archive.internIndexString(entry.id));else this.fallbackIds.delete(index);
    const ids=[...new Set((entry.provenance||[]).map(source=>source.evidence?.entityId).filter(Boolean))];
    const oldIds=Array.isArray(oldEntities)?oldEntities:oldEntities==null?[]:[oldEntities];
    if(was!==this.active[index]||oldIds.length!==ids.length||oldIds.some((id,i)=>id!==ids[i])){
      for(const id of new Set([...oldIds,...ids])){
        const cached=this.entityCache.get(id);
        if(cached&&index<cached.length)this.archive.dropEntityMatches(cached);
      }
    }
    this.entities.set(index,ids.length>1?ids:ids[0]??null);
    const sources=entry.provenance?.length||0;
    this.sourceCount+=sources-(this.sourceCounts[index]||0);this.sourceCounts[index]=sources;
    if(this.active[index])this.activeCount++;
    const newCode=this.concepts.readCode(index);
    if(this.conceptMembership&&was&&oldCode!==1&&(oldCode!==newCode||!this.active[index])){
      const present=this.firstActiveConcept(oldCode,concept)!==-1;
      this.conceptMembership.set(oldCode,present);this.archive.updateHotConcept(this,oldCode,present);
    }
    if(this.active[index]&&newCode!==1){
      this.conceptMembership?.set(newCode,true);this.archive.updateHotConcept(this,newCode,true);
    }
  }
  raw(index){
    const pending=this.dirty.get(index);if(pending)return pending.entry;
    const entry=this.archive.readPage(this.rows[index])[this.offsets[index]];
    if(!entry||entry.concept!==this.concepts.at(index)||(entry.active!==false)!==this.active[index])
      throw new Error('knowledge_page_record_mismatch');
    return entry;
  }
  conceptCode(concept){
    return typeof concept==='string'?this.archive.columnStringCodes.get(concept):concept===null?0:1;
  }
  firstActiveConcept(code,concept){
    const readActive=columnStorage.get(this.active).read;
    for(let i=this.concepts.indexOfCode(code,0);i!==-1;i=this.concepts.indexOfCode(code,i+1)){
      if(!readActive(i))continue;
      const value=code===1?this.concepts.at(i):concept;
      if(value===concept||Number.isNaN(value)&&Number.isNaN(concept))return i;
    }
    return -1;
  }
  lookup(concept){
    const code=this.conceptCode(concept);
    if(code===undefined||code!==1&&!this.hasConceptCode(code,concept))return null;
    const index=this.firstActiveConcept(code,concept);
    return index===-1?null:this.view(index);
  }
  has(concept){
    const code=this.conceptCode(concept);
    return code!==undefined&&this.hasConceptCode(code,concept);
  }
  hasConceptCode(code,concept){
    if(code===1)return this.firstActiveConcept(code,concept)!==-1;
    this.conceptMembership??=new CodeMembership();
    return this.conceptMembership.get(code)??
      this.conceptMembership.set(code,this.archive.hotHasConcept(this,code)??(this.firstActiveConcept(code,concept)!==-1));
  }
  anyConcept(concept){
    for(let i=0;i<this.concepts.length;i++)if((this.concepts.at(i)||this.fallbackIds.get(i))===concept)return true;
    return false;
  }
  replace(index,entry){
    if(index>this.concepts.length)throw new Error('knowledge_archive_sparse_array');
    this.archive.hydrateEntry(entry);
    const old=this.dirty.get(index);
    const units=JSON.stringify(entry).length;
    this.archive.dirtyCodeUnits+=units-(old?.units||0);
    this.dirty.set(index,{entry,units});this.indexEntry(index,entry);
    if(this.archive.dirtyCodeUnits>=DIRTY_UNITS){
      this.archive.flush();
      // Durable partial pages cost no pending memory. Repacking them here
      // would scan the entire archive and inflate old bins during learning.
      // Unreferenced pages still leave the directory, and the checkpoint
      // collector removes bins after both durable slots release them.
      if(this.archive.sql)this.archive.releaseDeadPages();
      else this.archive.reclaim();
    }
  }
  change(index,path,key,value){
    // Clone only the changed record. Frozen evidence remains shared; its
    // immutability is part of the existing Citizen evidence contract.
    const raw=this.raw(index),copy=structuredClone(raw);
    let object=copy;for(const part of path)object=object[part];
    object[key]=value;this.replace(index,copy);
  }
  view(index){
    let view=this.views.get(index);if(view)return view;
    const store=this;
    function facade(path){
      const read=()=>{let value=store.raw(index);for(const part of path)value=value[part];return value;};
      const value=path.length?read():{};if(!value||typeof value!=='object'||Object.isFrozen(value))return value;
      const target=Array.isArray(value)?[]:{};
      return bindKnowledgeView(new Proxy(target,{
        get(_target,key){if(!path.length&&key==='concept')return store.concepts.at(index);
          const object=read(),item=object[key];
          if(typeof item==='function')return item;
          if(item&&typeof item==='object')return facade([...path,key]);return item;},
        set(_target,key,value){store.change(index,path,key,value);return true;},
        has(_target,key){return key in read();},
        ownKeys(){return Reflect.ownKeys(read());},
        getOwnPropertyDescriptor(_target,key){
          if(Array.isArray(target)&&key==='length')return Reflect.getOwnPropertyDescriptor(target,key);
          const d=Object.getOwnPropertyDescriptor(read(),key);return d?{...d,configurable:true}:undefined;
        }
      }),read);
    }
    view=facade([]);this.views.set(index,view);
    if(this.views.size>64)this.views.delete(this.views.keys().next().value);
    return view;
  }
  recent(limit){const entries=[];for(let i=this.concepts.length-1;i>=0&&entries.length<limit;i--)
    if(this.active[i])entries.push(this.view(i));return entries.reverse();}
  recentSnapshots(limit){
    // A public projection needs a few records from many different pages.
    // Retain detached text for that moving window, never whole evidence graphs.
    const records=[],next=new Map();
    let units=0;
    for(let i=this.concepts.length-1;i>=0&&records.length<limit;i--){
      if(!this.active[i])continue;
      const dirty=this.dirty.get(i);
      if(dirty){records.push(dirty.entry);continue;}
      let text=this.recentRecords?.get(i);
      if(!text){
        const id=this.rows[i],offset=this.offsets[i];
        const source=this.archive.readSerializedPage(id),ends=this.archive.pageEnds(id,source);
        text=ownedString(source.slice(offset?ends[offset-1]+1:1,ends[offset]));
      }
      const entry=JSON.parse(text);
      if(entry.concept!==this.concepts.at(i)||entry.active===false)throw new Error('knowledge_page_record_mismatch');
      records.push(entry);
      if(units+text.length<=16384){next.set(i,text);units+=text.length;}
    }
    this.recentRecords=next;
    return records.reverse();
  }
  activeConcepts(){
    const active=[];
    for(let i=0;i<this.concepts.length;i++)if(this.active[i])active.push(this.concepts.at(i));
    return active;
  }
  attendedConcepts(offset,limit){
    const size=this.concepts.length,concepts=[];
    const start=size>limit?offset%size:0;
    const readActive=columnStorage.get(this.active).read;
    for(let i=0;i<Math.min(size,limit*3)&&concepts.length<limit;i++){
      const index=(start+i)%size;
      if(readActive(index)){
        const concept=this.concepts.at(index);
        if(concept)concepts.push(concept);
      }
    }
    return concepts;
  }
  forEntity(id){
    const cacheable=typeof id==='string'&&id.length<=256;
    const cached=cacheable?this.entityCache.get(id):null,indices=cached?[...cached.indices]:[];
    const knownCode=id===null?0:this.archive.columnStringCodes.get(id);
    const length=this.entities.length;
    const start=cached?.length??0;
    if(start===length)return indices.map(i=>this.view(i));
    // Search packed single-ID codes natively even when a few entries carry
    // multi-entity provenance. The sparse exception map is exact; scanning
    // all historical records just because one is multi-entity is unnecessary.
    if(knownCode!==undefined&&knownCode!==1)
      for(let i=this.entities.indexOfCode(knownCode,start);i!==-1;i=this.entities.indexOfCode(knownCode,i+1))
        if(this.active[i])indices.push(i);
    if(id===undefined||knownCode===1){
      // Code 1 also represents undefined; preserve the old special-case
      // semantics, including entries without an exception-map value.
      for(let i=this.entities.indexOfCode(1,start);i!==-1;i=this.entities.indexOfCode(1,i+1))
        if(this.entities.matches(i,id,knownCode)&&this.active[i])indices.push(i);
    }else{
      let extra=false;
      for(const i of this.entities.other.keys())if(i>=start&&i<length&&this.entities.matches(i,id,knownCode)&&this.active[i]){
        indices.push(i);extra=true;
      }
      if(extra)indices.sort((a,b)=>a-b);
    }
    if(cacheable)this.archive.retainEntityMatches(this,id,indices,length);
    return indices.map(i=>this.view(i));
  }
  *serializedRecords(){
    // Group a bounded logical window by physical page, then emit original order.
    // Cross-Citizen dirty flushes otherwise cause repeated inflation on every record.
    this.archive.beginSerialization();
    for(let start=0;start<this.concepts.length;){
      let end=start,units=0;
      while(end<this.concepts.length&&end-start<2048){
        const size=this.dirty.get(end)?.units??this.archive.recordUnits(this.rows[end],this.offsets[end]);
        if(end>start&&units+size>1048576)break;
        units+=size;end++;
      }
      const strings=new Array(end-start),groups=new Map();
      for(let i=start;i<end;i++){
        const pending=this.dirty.get(i);
        if(pending){strings[i-start]=JSON.stringify(pending.entry);continue;}
        const id=this.rows[i];let indexes=groups.get(id);
        if(!indexes)groups.set(id,indexes=[]);indexes.push(i);
      }
      for(const [id,indexes] of groups){
        const text=this.archive.readSerializedPage(id),page=this.archive.pages.get(id);
        for(const i of indexes){
          const ends=this.archive.pageEnds(id,text);
          const offset=this.offsets[i],end=ends[offset],begin=offset?ends[offset-1]+1:1;
          const active=Boolean(page.activeBits[offset>>3]&(1<<(offset&7)));
          // V8 slices otherwise pin every inflated page touched by a sparse window.
          const record=ownedString(text.slice(begin,end)),entry=JSON.parse(record);
          if(!entry||entry.concept!==this.concepts.at(i)||active!==this.active[i]||active!==(entry.active!==false))
            throw new Error('knowledge_page_record_mismatch');
          strings[i-start]=record;
        }
      }
      yield* strings;start=end;
    }
  }
  *records(){for(let i=0;i<this.concepts.length;i++)yield this.raw(i);}
}

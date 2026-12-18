import {stableId} from './rng.js';

export const MAX_CITIZEN_MEMORIES=128;

export function trimCitizenMemories(citizen){
  const memories=citizen.memories;
  // Mature citizens have a separate, durable learned knowledge archive.
  // Keep more than the twelve recent episodes used in a cognitive turn.
  const limit=citizen.knowledge?.length>=4096?32:MAX_CITIZEN_MEMORIES;
  if(!Array.isArray(memories)||memories.length<=limit)return 0;
  const trimmed=memories.length-limit;
  memories.splice(0,trimmed);
  return trimmed;
}

export function recordMemory(citizen,{kind='episodic',content,source=null,confidence=.7,salience=.5,worldMinute=0}={}){
  const m={id:stableId('mem',citizen.id,citizen.memories.length,worldMinute,JSON.stringify(content)),kind,content,source,confidence:Math.max(0,Math.min(1,confidence)),salience:Math.max(0,Math.min(1,salience)),createdWorldMinute:worldMinute,lastRecalledWorldMinute:worldMinute};
  citizen.memories.push(m);
  trimCitizenMemories(citizen);
  return m;
}

export function decayMemories(citizen,nowMinute){
  const memories=citizen.memories;
  let retained=0;
  for(const m of memories){
    const age=Math.max(0,nowMinute-m.lastRecalledWorldMinute);
    m.confidence=Math.max(.05,m.confidence-age/5_000_000*(1-m.salience*.8));
    if(m.salience>.8||m.confidence>.08)memories[retained++]=m;
  }
  memories.length=retained;
  trimCitizenMemories(citizen);
}

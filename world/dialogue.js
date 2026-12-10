const DIALOGUE_LIMIT=96;
const SIGNALS=new Set(['attention','danger','need','point','accept','reject']);
const STANCES=new Set(['supports','opposes','uncertain','sacred','taboo','causal','identity','normative']);
const TYPES=new Set(['COMMUNICATION','BELIEF_SHARED','CONCEPT_TAUGHT','PROCEDURE_TRANSMITTED']);

function text(value,limit){
  return typeof value==='string'&&value?value.slice(0,limit):null;
}
function concepts(values,limit){
  return Array.isArray(values)?values.slice(0,limit).map(value=>text(value,160)):[];
}

function dialogueEntry(event){
  const payload=event?.payload;
  if(!TYPES.has(event?.type)||!payload?.receiverId||event.actorId===payload.receiverId)return null;
  const entry={eventId:event.id,worldMinute:event.worldMinute,senderId:event.actorId,receiverId:payload.receiverId};
  if(event.type==='COMMUNICATION'){
    if(SIGNALS.has(payload.primitiveSignal))return {...entry,kind:'signal',signal:payload.primitiveSignal};
    const words=Array.isArray(payload.tokens)?payload.tokens.slice(0,6).map(word=>text(word,48)):null;
    if(!words?.some(Boolean))return null;
    return {...entry,kind:'speech',words,
      senderConcepts:concepts(payload.senderConcepts,words.length),receiverConcepts:concepts(payload.receiverInterpretations,words.length)};
  }
  if(event.type==='BELIEF_SHARED')return {...entry,kind:'belief',
    stance:STANCES.has(payload.stanceCode)?payload.stanceCode:null,senderConcepts:concepts(payload.conceptIds,12)};
  if(event.type==='CONCEPT_TAUGHT')return {...entry,kind:'lesson',senderConcepts:[text(payload.conceptId,160)]};
  return {...entry,kind:'procedure',imperfect:payload.imperfect===true};
}

function dialogueFromLedger(ledger,end){
  const entries=[];
  for(let i=end-1;i>=0&&entries.length<DIALOGUE_LIMIT;i--){
    const entry=dialogueEntry(ledger[i]);
    if(entry)entries.push(entry);
  }
  return entries;
}

// Archive only conversations leaving the hot ledger. Existing snapshots need no migration.
export function retainPrunedDialogue(world,dropCount){
  const entries=dialogueFromLedger(world.ledger,dropCount);
  if(entries.length)world.dialogueArchive=[...entries,...(world.dialogueArchive||[])].slice(0,DIALOGUE_LIMIT);
}

export function recentDialogue(world){
  const entries=dialogueFromLedger(world.ledger||[],world.ledger?.length||0);
  return [...entries,...(world.dialogueArchive||[])].slice(0,DIALOGUE_LIMIT);
}

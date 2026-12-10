import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceWorldTo,createSovereignGenesis,publicWorld,verifyLedger,compactLedger,appendEvent} from '../world/index.js';
import {activeAction} from '../world/actions.js';
import {applyAcceptedPlan} from '../world/cognition.js';
import {learn} from '../world/epistemics.js';
import {communicate} from '../world/language.js';
import {adoptBelief,shareBelief} from '../world/beliefs.js';
import {resourceConceptId} from '../world/perception.js';
import {decodeWorldSnapshot,encodeWorldSnapshotParts} from '../worker/src/persistence.js';

test('the public dialogue exposes only spoken material, with canonical senders, meanings and signals',()=>{
  const world=createSovereignGenesis({realEpochMs:0});
  assert.equal(publicWorld(world).dialogue,undefined);
  const [sender,recipient]=world.citizens;
  world.citizens=[sender,recipient];
  sender.knownEntityIds.push(recipient.id);
  const water=world.resourceDeposits.find(deposit=>deposit.type==='water'),concept=resourceConceptId(water);
  learn(sender,concept,{kind:'observation',entityId:water.id});
  const spoken=communicate(world,sender,recipient,{concept},0);
  const belief=adoptBelief(world,sender,{conceptIds:[concept],stanceCode:'supports'},undefined,0);
  shareBelief(world,sender,recipient,belief.id,0);
  world.privateHumanIntents[sender.id]={intent:'private input'};
  appendEvent(world,'EXTERNAL_DIRECTION_RECEIVED',sender.id,{receiverId:recipient.id,tokens:['private input']},[],0);
  applyAcceptedPlan(world,sender,{concepts:[],actions:[
    {type:'COMMUNICATE',durationMinutes:3,targetId:recipient.id,payload:{primitiveSignal:'danger'}},
    {type:'TEACH',durationMinutes:3,targetId:recipient.id,payload:{concept}}
  ]},0);
  for(let i=0;i<2;i++)advanceWorldTo(world,activeAction(world,sender).endsWorldMinute*1000);
  const dialogue=publicWorld(world).dialogue;
  assert.deepEqual(dialogue.entries.map(entry=>entry.kind),['lesson','signal','belief','speech']);
  assert.ok(dialogue.entries.every(entry=>entry.senderId===sender.id&&entry.receiverId===recipient.id));
  assert.equal(dialogue.entries[1].signal,'danger');
  assert.equal(dialogue.entries[2].stance,'supports');
  assert.deepEqual(dialogue.entries[3].words,spoken.tokens);
  assert.deepEqual(dialogue.entries[3].senderConcepts,[concept]);
  assert.deepEqual(dialogue.entries[3].receiverConcepts,[null]);
  assert.equal(dialogue.referents[concept],water.id);
  assert.ok(!JSON.stringify(dialogue).includes('private input'));
});

test('recent exchanges remain bounded, ordered and readable across pruning and binary checkpoints',async()=>{
  const world=createSovereignGenesis({realEpochMs:0});
  const [speaker,listener]=world.citizens;
  const ids=[];
  for(let i=0;i<120;i++){
    ids.push(appendEvent(world,'COMMUNICATION',speaker.id,{receiverId:listener.id,primitiveSignal:'need'},[],i).id);
    appendEvent(world,'ACTION_COMPLETED',listener.id,{},[],i);
  }
  world.clock.worldMinute=120;
  const expected=ids.slice(-96).reverse();
  assert.deepEqual(publicWorld(world).dialogue.entries.map(entry=>entry.eventId),expected);
  compactLedger(world,10);
  assert.ok(world.dialogueArchive.length<=96);
  assert.ok(verifyLedger(world));
  const saved=await encodeWorldSnapshotParts(world,{binaryParts:true});
  const restored=await decodeWorldSnapshot(saved.parts);
  assert.deepEqual(publicWorld(restored).dialogue.entries.map(entry=>entry.eventId),expected);
  assert.ok(verifyLedger(restored));
});

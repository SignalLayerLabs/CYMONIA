import test from 'node:test';
import assert from 'node:assert/strict';
import {createSovereignGenesis} from '../world/genesis.js';
import {completeDueActions} from '../world/actions.js';
import {applyAcceptedPlan,continuePlan,survivalFallback} from '../world/cognition.js';
import {riverCenterX,terrainAt,nearestDryLandPoint,isSleepUnsafeTerrainKind,structureOccupancyAt} from '../world/terrain.js';

test('a planned sleep on unsafe terrain is preceded by physical escape instead of throwing',()=>{
  const world=createSovereignGenesis({seed:20260915,realEpochMs:0}),citizen=world.citizens[0];
  // The resource marker is not guaranteed to sit on the dynamic river center.
  // Place the Citizen on the canonical procedural river itself.
  citizen.position={x:riverCenterX(world,50),y:50};
  assert.equal(terrainAt(world,citizen.position.x,citizen.position.y).kind,'river');
  const plan=applyAcceptedPlan(world,citizen,{source:'reflex',concepts:[],actions:[{type:'SLEEP',durationMinutes:240,purpose:'survival',concepts:[]}]},0);
  assert.equal(plan.actions[0].type,'MOVE');
  assert.equal(plan.actions[1].type,'SLEEP');
  assert.equal(world.actions.at(-1).type,'MOVE');
});

test('a blocked shore cannot redirect a sleeper back to the river indefinitely',()=>{
  const w=createSovereignGenesis({seed:20260915,realEpochMs:0}),c=w.citizens[0];
  c.position={x:riverCenterX(w,50),y:50};
  const shore=nearestDryLandPoint(w,c.position);
  w.buildings.push({id:'shore',position:shore,massKg:100});
  const plan=applyAcceptedPlan(w,c,{actions:[{type:'SLEEP',durationMinutes:240}]},0);
  const move=w.actions.at(-1),p=move.targetPosition;
  assert.ok(move.physics.distance>0);
  assert.equal(structureOccupancyAt(w,p.x,p.y),null);
  assert.equal(isSleepUnsafeTerrainKind(terrainAt(w,p.x,p.y).kind),false);
  completeDueActions(w,move.endsWorldMinute);
  assert.equal(continuePlan(w,c,move,move.endsWorldMinute),true);
  assert.equal(w.actions.at(-1).type,'SLEEP');
  assert.equal(plan.actions.length,2);
});

test('an old stalled sleep plan yields to critical needs instead of inserting more moves',()=>{
  const w=createSovereignGenesis({seed:20260915,realEpochMs:0}),c=w.citizens[0];
  c.position={x:riverCenterX(w,50),y:50};
  const plan=applyAcceptedPlan(w,c,{source:'reflex',actions:[
    {type:'MOVE',purpose:'survival',targetPosition:c.position,durationMinutes:2},
    {type:'SLEEP',durationMinutes:240}
  ]},0);
  const move=w.actions.at(-1);
  completeDueActions(w,move.endsWorldMinute);
  c.body.hydration=0;
  assert.equal(continuePlan(w,c,move,move.endsWorldMinute),false);
  assert.equal(plan.actions.length,2);
  assert.equal(plan.status,'interrupted');
  assert.equal(c.currentActionId,null);
  assert.notEqual(survivalFallback(w,c).actions.at(-1).type,'SLEEP');
});

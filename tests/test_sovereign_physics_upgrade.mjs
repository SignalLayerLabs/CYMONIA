import test from 'node:test';
import assert from 'node:assert/strict';
import {terrainAt, travelProfile, carriedMassKg, resolveAccessibleTarget, structureOccupancyAt} from '../world/terrain.js';
import {createSovereignGenesis} from '../world/genesis.js';

function world(){
  return {
    seed:20260915,
    buildings:[{id:'b1',position:{x:60,y:60},massKg:500}],
    objects:[
      {id:'pack',holderId:'c1',quantity:20,massPerUnitKg:1,kind:'gathered_material'},
      {id:'shelter',kind:'temporary_shelter',quantity:1,position:{x:50,y:50},properties:{thermalProtection:.7,precipitationProtection:.85}},
    ],
  };
}
const citizen={id:'c1',position:{x:40,y:40},body:{massKg:70}};

test('terrain model exposes visible physical classes with different movement costs',()=>{
  const w=world();
  let water=null, meadow=null;
  for(let y=5;y<95&&!water;y+=1)for(let x=5;x<95&&!water;x+=1){const t=terrainAt(w,x,y);if(t.kind==='river')water=t;if(t.kind==='meadow')meadow=t;}
  assert.ok(water,'expected deterministic river terrain');
  assert.ok(meadow,'expected meadow terrain');
  assert.ok(water.movementCost>meadow.movementCost);
  assert.equal(typeof water.moisture,'number');
});

test('carried mass increases travel time',()=>{
  const w=world();
  const target={x:48,y:40};
  const loaded=travelProfile(w,citizen,target);
  const empty=travelProfile({...w,objects:[]},citizen,target);
  assert.ok(carriedMassKg(w,citizen)>0);
  assert.ok(loaded.minimumMinutes>empty.minimumMinutes);
  assert.ok(loaded.loadFactor>1);
});

test('terrain cost affects travel duration over same geometric distance',()=>{
  const w=world();
  let riverPoint=null, grassPoint=null;
  for(let y=20;y<80&&!riverPoint;y+=1)for(let x=20;x<80&&!riverPoint;x+=1){if(terrainAt(w,x,y).kind==='river')riverPoint={x,y};}
  for(let y=20;y<80&&!grassPoint;y+=1)for(let x=20;x<80&&!grassPoint;x+=1){if(terrainAt(w,x,y).kind==='meadow')grassPoint={x,y};}
  assert.ok(riverPoint&&grassPoint);
  const nearRiver={...citizen,position:{x:riverPoint.x-3,y:riverPoint.y}};
  const riverTrip=travelProfile(w,nearRiver,{x:riverPoint.x+3,y:riverPoint.y});
  const grassStart={x:grassPoint.x-3,y:grassPoint.y};
  const grassTrip=travelProfile(w,{...citizen,position:grassStart},{x:grassPoint.x+3,y:grassPoint.y});
  assert.ok(riverTrip.averageTerrainCost>grassTrip.averageTerrainCost);
});

test('movement target is kept outside unrelated structure core',()=>{
  const w=world();
  const resolved=resolveAccessibleTarget(w,citizen,{x:60,y:60},null);
  assert.ok(Math.hypot(resolved.x-60,resolved.y-60)>=1.5);
});

test('backend and Observer terrain models stay classification-compatible',async()=>{
  const {terrainAtPublic}=await import('../site/terrain-model.js');
  const w=world();w.worldId='sovereign-20260915';w.seed=20260915;
  for(const [x,y] of [[10,10],[44,48],[61,54],[36,61],[80,25]])assert.equal(terrainAt(w,x,y).kind,terrainAtPublic(w,x,y).kind);
});

test('route detours around occupied structure core',()=>{
  const w=world(),c={...citizen,position:{x:50,y:60}};
  const profile=travelProfile(w,c,{x:70,y:60});
  assert.ok(profile.path.length>=3,'expected a detour waypoint');
  const wp=profile.path[1];
  assert.ok(Math.hypot(wp.x-60,wp.y-60)>1.5);
});


test('weather and physical capacity influence travel time without changing destination semantics',()=>{
  const clear=createSovereignGenesis({seed:505,realEpochMs:0}),slow=clear.citizens[0];
  slow.position={x:70,y:70};slow.genome.physicalCapacity=.7;clear.environment.precipitation=0;clear.environment.soilMoisture=.4;
  const target={x:78,y:70},slowTrip=travelProfile(clear,slow,target);
  const wet=createSovereignGenesis({seed:505,realEpochMs:0}),fit=wet.citizens[0];
  fit.position={x:70,y:70};fit.genome.physicalCapacity=1.3;wet.environment.precipitation=1;wet.environment.soilMoisture=.9;
  const wetFitTrip=travelProfile(wet,fit,target);
  assert.ok(slowTrip.capabilityFactor>wetFitTrip.capabilityFactor);
  assert.ok(wetFitTrip.weatherFactor>slowTrip.weatherFactor);
  assert.deepEqual(wetFitTrip.targetPosition,target);
});


test('completed houses expose a solid canonical collision volume',()=>{
  const w=world();
  w.buildings=[{id:'house',kind:'structure',position:{x:60,y:60},footprintRadius:2.8,massKg:80,condition:1}];
  assert.ok(structureOccupancyAt(w,62.4,60),'house body must be solid away from the old 1.55 core');
  const c={...citizen,position:{x:50,y:60}},profile=travelProfile(w,c,{x:70,y:60});
  assert.ok(profile.path.length>=3,'MOVE should detour around a house');
  for(let i=0;i<profile.path.length-1;i++){
    for(let n=1;n<80;n++){
      const t=n/80,x=profile.path[i].x+(profile.path[i+1].x-profile.path[i].x)*t,y=profile.path[i].y+(profile.path[i+1].y-profile.path[i].y)*t;
      assert.equal(structureOccupancyAt(w,x,y),null,`route crossed solid house at ${x},${y}`);
    }
  }
});

test('unrelated citizens detour around active construction sites',()=>{
  const w=world();
  w.projects=[{id:'p1',status:'construction',site:{x:60,y:60},footprintRadius:2.5}];
  const c={...citizen,position:{x:50,y:60}},profile=travelProfile(w,c,{x:70,y:60});
  assert.ok(profile.path.length>=3);
  assert.ok(profile.path.some(p=>Math.abs(p.y-60)>1));
});

test('route sampling reuses shelter candidates in a dense world',()=>{
  const w=createSovereignGenesis({realEpochMs:0}),c=w.citizens[0],target={x:83,y:79};
  c.position={x:72,y:79};
  const expected=travelProfile(w,c,target);
  let visited=0;
  for(let i=0;i<1000;i++)w.objects.push({id:`loose:${i}`,get kind(){visited++;return 'gathered_material';},quantity:1,position:{x:80,y:79}});
  assert.deepEqual(travelProfile(w,c,target),expected);
  assert.equal(visited,1000,'non-obstacles should be filtered once per route, not once per sample');
  w.objects.push({id:'new-shelter',kind:'temporary_shelter',quantity:1,position:{x:78,y:79}});
  assert.ok(travelProfile(w,c,target).path.length>expected.path.length,'later routes must see newly placed shelters');
});

test('concurrent plans share a single ordered object scan only until the batch ends',async()=>{
  const {withDecisionObjects}=await import('../world/decision-objects.js');
  const w=world(),target={x:70,y:45};
  let visits=0;
  const item={id:'extra',holderId:'c1',quantity:1,massPerUnitKg:2,get kind(){visits++;return 'bundle';}};
  w.objects.push(item);
  const reference=travelProfile(w,citizen,target);
  visits=0;
  assert.throws(()=>withDecisionObjects(w,()=>{
    assert.deepEqual(travelProfile(w,citizen,target),reference);
    assert.deepEqual(travelProfile(w,citizen,target),reference);
    assert.equal(carriedMassKg(w,citizen),22);
    throw Error('abort');
  }),/abort/);
  assert.equal(visits,1);
  item.holderId='c2';
  assert.equal(carriedMassKg(w,citizen),20);
  assert.equal(withDecisionObjects(w,()=>carriedMassKg(w,{id:'c2'})),2);
  w.buildings[0].footprintRadius=10;
  assert.equal(structureOccupancyAt(w,67,60).entity.id,'b1');
});

test('dense worlds stagger passive scans while retaining action and body timing',async()=>{
  const {advanceWorldTo,startAction,REAL_MS_PER_WORLD_MINUTE}=await import('../world/index.js');
  const w=createSovereignGenesis({realEpochMs:0});
  while(w.objects.length<8192)w.objects.push({id:'empty:'+w.objects.length,quantity:0});
  const initial=w.citizens.map(c=>c.body.ageMinutes);
  for(const c of w.citizens)startAction(w,c,{type:'REST',durationMinutes:6},0);
  const cursors=()=>w.citizens.map(c=>c.objectAttentionCursor||0);
  advanceWorldTo(w,REAL_MS_PER_WORLD_MINUTE);
  assert.ok(cursors().some(Boolean)&&cursors().some(n=>!n));
  for(let i=2;i<=5;i++)advanceWorldTo(w,i*REAL_MS_PER_WORLD_MINUTE);
  assert.ok(cursors().every(n=>n===256));
  advanceWorldTo(w,6*REAL_MS_PER_WORLD_MINUTE);
  assert.ok(cursors().every(n=>n===512));
  assert.ok(w.citizens.every((c,i)=>c.body.ageMinutes===initial[i]+6));
  assert.ok(w.actions.slice(0,w.citizens.length).every(a=>a.status==='completed'));
});

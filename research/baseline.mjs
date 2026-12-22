import {createSovereignGenesis,advanceWorldTo,verifyLedger} from '../world/index.js';
for(const seed of [1701,1702,1703,1704,1705,1706,1707,1708]){
 const w=createSovereignGenesis({seed,realEpochMs:0});w.citizens.length=4;
 const before=w.citizens.map(c=>JSON.stringify(c.cognition.brain.weights));
 for(let step=1;step<=36;step++)advanceWorldTo(w,step*12000);
 console.log(JSON.stringify({seed,alive:w.citizens.filter(c=>c.alive).length,weightsChanged:w.citizens.filter((c,i)=>before[i]!==JSON.stringify(c.cognition.brain.weights)).length,actions:w.ledger.filter(e=>e.type==='ACTION_COMPLETED').length,messages:w.ledger.filter(e=>e.type==='COMMUNICATION').length,experiments:w.experiments.length,ledger:verifyLedger(w),head:w.ledgerHead}))
}

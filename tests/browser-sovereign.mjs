import assert from 'node:assert/strict';

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || 'playwright'
);

const browser = await chromium.launch({ headless: true });
const url = process.env.CYMONIA_URL || 'http://127.0.0.1:8765';

const page = await browser.newPage({
  viewport: { width: 1440, height: 900 }
});

const errors = [];
let stateCalls = 0;

page.on('pageerror', error => {
  errors.push(error.message);
});

/*
 * Browser smoke must be deterministic and must not depend on external CDNs.
 * The production shell keeps Pixi/Matter, while this integration test
 * intentionally exercises the Canvas fallback.
 */
await page.route('https://cdn.jsdelivr.net/**', async route => {
  await route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: ''
  });
});

const epoch = Date.now() - 10_200;

const liveWorld = {
  version: 2,
  worldId: 'sovereign-browser-smoke',
  clock: {
    worldMinute: 10,
    realEpochMs: epoch
  },
  environment: {
    temperatureC: 18,
    precipitation: 0.12,
    dayPhase: 0.4,
    seasonPhase: 0.2
  },
  citizens: [
    {
      id: 'genesis:001',
      kind: 'GENESIS',
      selfName: null,
      observerDisplayName: null,
      alive: true,
      position: { x: 10, y: 10 },
      birthWorldMinute: -10000000,
      deathWorldMinute: null,
      body: {
        hydration: 80,
        calories: 80,
        sleepPressure: 20,
        health: 100,
        ageMinutes: 12000000,
        diseases: 0,
        injuries: 0
      },
      psychology: {
        curiosity: 0.7,
        empathy: 0.6
      },
      knowledge: [],
      language: {
        primitiveSignals: ['attention'],
        lexicon: {}
      },
      knownEntityIds: ['genesis:001'],
      relationships: {},
      possessions: [],
      activeGoal: null,
      currentAction: {
        id: 'act:test',
        type: 'MOVE',
        purpose: 'explore',
        startedWorldMinute: 10,
        endsWorldMinute: 90,
        fromPosition: { x: 10, y: 10 },
        targetPosition: { x: 18, y: 10 },
        targetId: null
      }
    }
  ],
  objects: [],
  resourceDeposits: [],
  buildings: [],
  organizations: [],
  claims: [],
  projects: [],
  history: [],
  recentLedger: [],
  ledgerHead: 'test'
};

let releaseDetails;
const detailsPending=new Promise(resolve=>{releaseDetails=resolve;});
await page.route('**/api/v2/scene',route=>route.fulfill({
  json:{ok:true,projection:'scene',world:liveWorld}
}),{times:1});
await page.route('**/api/v2/state', async route => {
  await detailsPending;
  stateCalls++;

  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      world: liveWorld
    })
  });
});

/*
 * Python http.server has no websocket endpoint.
 * Keep the socket stable for this browser integration test.
 * WebSocket reconnect semantics have their own unit coverage.
 */
await page.addInitScript(() => {
  window.WebSocket = class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor() {
      this.readyState = MockWebSocket.CONNECTING;

      setTimeout(() => {
        this.readyState = MockWebSocket.OPEN;
        this.onopen?.({ type: 'open' });
      }, 0);
    }

    send() {}

    close() {
      if (this.readyState === MockWebSocket.CLOSED) return;

      this.readyState = MockWebSocket.CLOSED;
      this.onclose?.({
        type: 'close',
        code: 1000,
        wasClean: true
      });
    }
  };
});

let releaseAvatar;
const avatarPending=new Promise(resolve=>{releaseAvatar=resolve;});
await page.route('**/api/v2/avatar',async route=>{
  await avatarPending;
  await route.fulfill({status:401,body:'{}'});
},{times:1});

try {
  await page.goto(`${url}/`, {
    waitUntil: 'domcontentloaded',
    timeout: 15000
  });

  await page.waitForSelector('#worldCanvas', {
    state: 'visible',
    timeout: 10000
  });

  /*
   * A population of exactly 1 proves that the canonical fixture was accepted.
   * Genesis replay contains 100 Citizens, so replay cannot satisfy this check.
   */
  await page.waitForFunction(
    () => document.querySelector('#populationValue')?.textContent === '1',
    null,
    { timeout: 10000 }
  );

  // A slow GitHub login must not block the first live frame.
  assert.equal(await page.locator('#worldLoader').evaluate(el=>el.classList.contains('ready')),true);
  await page.waitForFunction(()=>document.querySelector('#truthText').innerText.includes('LOADING DETAILS'));
  releaseDetails();
  releaseAvatar();
  await page.waitForFunction(()=>document.querySelector('#truthText').innerText==='LIVE · CANONICAL WORLD');
  assert.ok(
    stateCalls >= 1,
    'canonical state endpoint must be requested'
  );

  assert.equal(
    await page.locator(
      '.hud,.world-grid,.analysis-grid,.agents-panel,.ledger-panel,#researchView,#participateView,#protocolView'
    ).count(),
    0
  );

  assert.ok(
    await page.locator('#worldCanvas').isVisible()
  );

  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollHeight > innerHeight + 2
    ),
    false
  );

  await page.waitForFunction(
    () => typeof window.render_game_to_text === 'function',
    null,
    { timeout: 5000 }
  );

  const first = JSON.parse(
    await page.evaluate(() => window.render_game_to_text())
  );

  assert.equal(first.citizens.length, 1);
  assert.equal(first.citizens[0].id, 'genesis:001');

  const before = first.citizens[0].x;

  await page.waitForTimeout(500);

  const second = JSON.parse(
    await page.evaluate(() => window.render_game_to_text())
  );

  const after = second.citizens[0].x;

  assert.equal(after,before,'position must stay confirmed between snapshots');
  const dateBefore=await page.locator('#worldDate').innerText();
  await page.waitForTimeout(1250);
  assert.equal(await page.locator('#worldDate').innerText(),dateBefore,'wall time must not invent canonical minutes');
  liveWorld.clock.worldMinute=11;
  liveWorld.citizens[0].position={x:11,y:10};
  await page.waitForFunction(()=>document.querySelector('#worldDate').textContent==='YEAR 1 · DAY 1 · 00:11',{timeout:15000});
  const updated=JSON.parse(await page.evaluate(()=>window.render_game_to_text()));
  assert.equal(updated.worldMinute,11);
  assert.equal(updated.citizens[0].x,11);

  await page.locator('#historyOpen').click();

  assert.ok(
    await page.locator('#societyHistory').isVisible()
  );

  assert.ok(
    await page.locator('#worldCanvas').isVisible()
  );

  await page.locator('#historyClose').click();

  assert.equal(
    await page.locator('#societyHistory').isVisible(),
    false
  );

  // A long outage can rebase the epoch while the canonical year has not yet
  // ended. Once confirmed playback drains, either epoch must show the same
  // durable date; extra local time cannot announce an uncommitted new year.
  await page.clock.install();
  liveWorld.clock={worldMinute:525599,realEpochMs:Date.now()-525660000};
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#populationValue')?.textContent==='1');
  await page.clock.fastForward(121000);
  assert.equal(await page.locator('#worldDate').innerText(),'YEAR 1 · DAY 365 · 23:59');
  liveWorld.clock.realEpochMs=Date.now()-525599000;
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#populationValue')?.textContent==='1');
  await page.clock.fastForward(121000);
  assert.equal(await page.locator('#worldDate').innerText(),'YEAR 1 · DAY 365 · 23:59');
  liveWorld.clock={worldMinute:525600,realEpochMs:Date.now()-525600000};
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#populationValue')?.textContent==='1');
  await page.clock.fastForward(121000);
  assert.equal(await page.locator('#worldDate').innerText(),'YEAR 2 · DAY 1 · 00:00');

  // Guests can discover existing GitHub citizens without creating one or
  // treating dead citizens as missing. Names remain text, not account HTML.
  await page.route('**/api/v2/avatar',route=>route.fulfill({status:401,contentType:'application/json',body:'{"ok":false}'}));
  const recoveredId='repair:fixture:001';
  liveWorld.citizens.push(
    {...structuredClone(liveWorld.citizens[0]),id:'human:living',kind:'HUMAN_LINKED',observerDisplayName:'GitHub <member>',position:{x:70,y:70},currentAction:null},
    {...structuredClone(liveWorld.citizens[0]),id:'human:dead',kind:'HUMAN_LINKED',observerDisplayName:'Past member',alive:false,deathWorldMinute:30,currentAction:null},
    {...structuredClone(liveWorld.citizens[0]),id:recoveredId,kind:'SYSTEM_RECOVERY',selfName:'Legacy Name',currentAction:null,
      returned:{returnMinute:17,deathMinute:12,cause:'disease_or_biology',conditions:{calories:0,hydration:25,sleepPressure:100}}}
  );
  liveWorld.resourceDeposits.push({id:'water-dialogue',type:'water',quantity:2,position:{x:12,y:12}});
  liveWorld.clock.worldMinute++;
  liveWorld.dialogue={
    entries:[
      {eventId:'dialogue:signal',worldMinute:20,senderId:'human:living',receiverId:recoveredId,kind:'signal',signal:'danger'},
      {eventId:'dialogue:word',worldMinute:19,senderId:'genesis:001',receiverId:recoveredId,kind:'speech',
        words:['nuto'],senderConcepts:['concept:water'],receiverConcepts:[null]},
    ],
    referents:{'concept:water':'water-dialogue'}
  };
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#populationValue')?.textContent==='3');
  assert.equal(await page.locator('#githubCitizenCount').innerText(),'1 CITIZEN');
  await page.locator('#agentOpen').click();
  assert.ok(await page.locator('#avatarGuest').isVisible());
  assert.equal(await page.locator('#githubCitizenList button').count(),2);
  assert.ok((await page.locator('#githubCitizenList').innerText()).includes('GitHub <member>'));
  assert.equal(await page.locator('#githubCitizenList member').count(),0);
  await page.locator('[data-github-citizen="human:living"]').click();
  assert.equal(await page.locator('#agentWindow').isVisible(),false);
  assert.equal(JSON.parse(await page.evaluate(()=>window.render_game_to_text())).selectedId,'human:living');
  assert.ok((await page.locator('#inspectorBody').innerText()).includes('GitHub <member>'));
  await page.locator('#agentOpen').click();
  await page.locator('[data-github-citizen="human:dead"]').click();
  assert.ok((await page.locator('#inspectorBody').innerText()).includes('DEAD'));
  assert.equal(JSON.parse(await page.evaluate(()=>window.render_game_to_text())).selectedId,'human:dead');
  await page.locator('#closeInspector').click();

  await page.locator('#worldCanvas').evaluate((canvas,id)=>canvas.dispatchEvent(new CustomEvent('worldselect',{detail:{id}})),recoveredId);
  assert.equal(await page.locator('#inspectorBody h2').innerText(),'01');
  assert.match(await page.locator('#inspectorBody').innerText(),/Final calories 0/);
  assert.equal(JSON.parse(await page.evaluate(()=>window.render_game_to_text())).selectedId,recoveredId);
  await page.locator('#closeInspector').click();

  await page.locator('#dialogueOpen').click();
  assert.equal(await page.locator('#historyCategory').inputValue(),'dialogue');
  const dialogue=page.locator('#historyTimeline .dialogue-entry');
  assert.equal(await dialogue.count(),2);
  assert.match(await dialogue.first().innerText(),/GitHub <member> → 01[\s\S]*Warns of danger/);
  assert.match(await dialogue.last().innerText(),/02 → 01[\s\S]*“nuto”[\s\S]*Water source[\s\S]*Listener did not recognize the words/);
  assert.equal(await page.locator('#historyTimeline member').count(),0);
  await page.locator('#historySearch').fill('water source');
  assert.equal(await dialogue.count(),1);
  assert.match(await dialogue.first().innerText(),/nuto/);
  await page.locator('#historySearch').clear();
  await page.locator('#historyClose').click();

  await page.setViewportSize({
    width: 390,
    height: 844
  });

  await page.locator('#agentOpen').click();
  assert.ok(await page.locator('[data-github-citizen="human:living"]').isVisible());
  await page.locator('[data-github-citizen="human:living"]').click();
  assert.ok(await page.locator('#inspector').isVisible());

  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth
    ),
    false
  );

  await page.locator('#closeInspector').click();
  await page.locator('#historyOpen').click();
  await page.locator('#historyCategory').selectOption('dialogue');
  assert.ok(await dialogue.first().isVisible());
  assert.equal(await page.locator('#historyTimeline').evaluate(element=>element.scrollWidth>element.clientWidth),false);

  // The panel reads code by hash and renders it as text.
  const sourceHash='a'.repeat(64),source='export const markup = "<script>fixture</script>";';
  liveWorld.clock.worldMinute++;
  liveWorld.programmableAge={
    singularity:{enabled:true,pending:[{actorId:recoveredId,from:'/workspace/old.js',path:'/workspace/new.js',revision:2,nextMinute:100}]},
    applications:[{name:'<script>App</script>',hash:sourceHash,path:'/workspace/peer.js',revision:2,
      actorId:recoveredId,lastCaller:recoveredId,executions:7,lastExecutionWorldMinute:24,outputPreview:'<img src=x>'}],
    discovered:{actorId:recoveredId,worldMinute:20},revision:1,projects:[{actorId:recoveredId,goal:'Change the seasonal cycle'}],
    installation:{path:'/workspace/climate.js',revision:1,actorId:recoveredId,applied:4,changes:['temperatureC']},
    releases:[{type:'WORLD_PROGRAM_RAN',revision:1,actorId:recoveredId,worldMinute:20,
      firstExecutionWorldMinute:20,changes:['environment.temperatureC'],goal:'<script>fixture</script>',path:'/workspace/climate.js',hash:sourceHash,
      effects:[{path:'citizens.0.psychology.curiosity',before:0.2,after:0.6}]}],
    files:[{path:'/workspace/climate.js',hash:sourceHash}],
    versions:[{revision:1,parent:0,authorId:recoveredId,changes:[{path:'/workspace/climate.js',hash:sourceHash}]}],
    journal:[{type:'SOFTWARE_TEST_PASSED',preview:true,actorId:recoveredId,worldMinute:20},
      {type:'WORLD_RULE_EXECUTED',actorId:recoveredId,worldMinute:20,path:'/workspace/climate.js'}]
  };
  await page.route(`**/api/v2/age/source/${sourceHash}`,route=>route.fulfill({json:{ok:true,source}}));
  liveWorld.environment={...liveWorld.environment,temperatureC:18.75};
  liveWorld.presentation={frame:{width:1,height:1,rgba:'/wAA/w=='}};
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('.truth-badge').dataset.mode==='LIVE');
  await page.locator('#worldPresentation').waitFor({state:'visible'});
  const pixel=await page.locator('#worldPresentation').evaluate(canvas=>
    [...canvas.getContext('2d').getImageData(0,0,1,1).data]);
  assert.deepEqual(pixel,[255,0,0,255]);
  await page.locator('#programmableOpen').click();
  assert.match(await page.locator('#programmableSummary').innerText(),/4 executions/);
  assert.match(await page.locator('#programmableSummary').innerText(),/Singularity/);
  assert.match(await page.locator('#programmableSummary').innerText(),/old.js → .*new.js/);
  assert.match(await page.locator('#programmableSummary').innerText(),/Previewed a program without applying changes/);
  assert.match(await page.locator('.age-delta').first().innerText(),/0.2 → 0.6/);
  assert.match(await page.locator('.age-app').innerText(),/7 executions/);
  assert.match(await page.locator('.age-app').innerText(),/Output · <img src=x>/);
  assert.equal(await page.locator('.age-execution script, .age-app img').count(),0);
  await page.locator('#programmableSummary [data-age-hash]').first().click();
  await page.locator('#programmableCode code').waitFor();
  assert.equal(await page.locator('#programmableCode code').textContent(),source);
  await page.locator('#programmableClose').click();
  await page.goto(`${url}/?view=code&revision=1`,{waitUntil:'domcontentloaded'});
  await page.locator('#programmableAge .age-execution').first().waitFor();
  assert.match(await page.locator('#programmableSummary').innerText(),/Current public values/);
  assert.match(await page.locator('#programmableSummary').innerText(),/18\.75/);

  liveWorld.civilization={eventId:'lesson',worldMinute:20,recipients:2,livingRecipients:2,
    returned:{minute:17,population:1,knownCauses:1,emptyCalories:1},
    exploration:{pursuing:1,returned:2},teaching:'A shared teaching',currentTeaching:'A shared teaching',
    statements:[{eventId:'v1',actorId:recoveredId,text:'<script>test</script>',worldMinute:22}]};
  await page.goto(`${url}/?view=civilization`,{waitUntil:'domcontentloaded'});
  await page.locator('.civilization-record').waitFor();
  assert.equal(await page.locator('#historyCategory').inputValue(),'civilization');
  assert.match(await page.locator('#historyTimeline').innerText(),/A shared teaching/);
  assert.match(await page.locator('#historyTimeline').innerText(),/The return/);
  assert.match(await page.locator('#historyTimeline').innerText(),/1 with a destination · 2 with a recorded arrival/);
  assert.match(await page.locator('#historyTimeline .dialogue-line').innerText(),/<script>test/);
  assert.equal(await page.locator('#historyTimeline script').count(),0);
  await page.locator('#historySearch').fill('absent text');
  assert.match(await page.locator('#historyTimeline').innerText(),/No matching statements/);

  await page.route('**/api/v2/state',route=>route.fulfill({status:503,body:'World unavailable'}));
  await page.goto(`${url}/?view=conversations`,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('.truth-badge')?.dataset.mode==='REPLAY');
  assert.equal(await page.locator('#worldPresentation').isVisible(),false);
  assert.equal(await dialogue.count(),2);
  assert.match(await page.locator('#historyTimeline [role="status"]').innerText(),/Last confirmed conversations/);
  assert.match(await dialogue.first().innerText(),/GitHub <member> → 01/);

  assert.deepEqual(
    errors,
    [],
    `browser page errors: ${errors.join(' | ')}`
  );

  console.log(
    'PASS: canonical state rendering, fractional movement, durable year rollover, guest GitHub roster and locate/inspect, game-only shell, history, mobile containment and zero page errors.'
  );
} finally {
  await browser.close();
}

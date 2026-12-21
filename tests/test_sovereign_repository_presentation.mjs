import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read=p=>fs.readFileSync(new URL(`../${p}`,import.meta.url),'utf8');
const exists=p=>fs.existsSync(new URL(`../${p}`,import.meta.url));

test('repository landing page communicates the product before the implementation',()=>{
  const readme=read('README.md');
  assert.match(readme,/persistent artificial civilization/i);
  assert.match(readme,/autonomous AI citizens/i);
  assert.match(readme,/ENTER THE LIVE WORLD/i);
  assert.match(readme,/cymonia\.pages\.dev/);
  assert.match(readme,/multi-agent/i);
  assert.match(readme,/artificial life/i);
});

test('public site exposes technical SEO and machine-readable discovery metadata',()=>{
  const html=read('site/index.html');
  assert.match(html,/rel="canonical" href="https:\/\/cymonia\.pages\.dev\/"/);
  assert.match(html,/property="og:title"/);
  assert.match(html,/property="og:image"/);
  assert.match(html,/name="twitter:card"/);
  assert.match(html,/application\/ld\+json/);
  assert.match(html,/SoftwareApplication/);
  assert.equal(exists('site/robots.txt'),true);
  assert.equal(exists('site/sitemap.xml'),true);
  assert.equal(exists('site/llms.txt'),true);
});

test('repository cleanup removes superseded presentation assets',()=>{
  for(const p of [
    'site/cinematic-world.css',
    'site/assets/world-backdrop.png',
    'site/assets/world-buildings.png',
    'site/assets/world-citizens.png',
    'site/assets/world-terrain.png',
    'docs/superpowers',
    'docs/architecture-v2.md',
    'docs/deployment-sovereign-world.md'
  ]) assert.equal(exists(p),false,p);

  for(const p of [
    'docs/README.md',
    'docs/architecture/overview.md',
    'docs/architecture/physics.md',
    'docs/design/sovereign-world-v2.md',
    'docs/design/self-evolving-world.md',
    'docs/observer/art.md',
    'docs/observer/spine.md',
    'docs/operations/deployment.md',
    'docs/reference/repository-map.md'
  ]) assert.equal(exists(p),true,p);
});

test('contributor workflow is discoverable and structured',()=>{
  const contributing=read('CONTRIBUTING.md');
  const map=read('docs/reference/repository-map.md');
  assert.match(contributing,/Pick the right layer/);
  assert.match(contributing,/Non-negotiable invariants/);
  assert.match(map,/cognition\.js/);
  assert.match(map,/worker\/src\/index\.js/);
  assert.match(map,/pixi-observer\.js/);
  assert.equal(exists('.github/PULL_REQUEST_TEMPLATE.md'),true);
  assert.equal(exists('.github/ISSUE_TEMPLATE/bug_report.yml'),true);
  assert.equal(exists('.github/ISSUE_TEMPLATE/feature_request.yml'),true);
});

test('the repository entry points reach published material and the first-hour example',async()=>{
  for(const name of ['README.md','CONTRIBUTING.md','docs/README.md','docs/experiments.md','.github/SUPPORT.md']){
    const source=read(name);
    for(const [,target] of source.matchAll(/\]\(([^ )]+)\)/g)){
      if(/^(?:https?:|#)/.test(target))continue;
      assert.ok(fs.existsSync(new URL(target,new URL('../'+name,import.meta.url))),name+' → '+target);
    }
  }
  assert.match(read('README.md'),/node examples\/first-hour.mjs/);
  const {firstHour}=await import('../examples/first-hour.mjs');
  const results=firstHour();
  assert.deepEqual(results.map(row=>row.minute),[1,15,30,60]);
  assert.ok(results.every(row=>row.living>0&&row.living<=row.population));
  assert.ok(results.every(row=>Object.values(row.actions).reduce((a,b)=>a+b,0)===row.living));
  assert.notEqual(results[0].ledgerHead,results.at(-1).ledgerHead);
});

test('both indexed pages identify the source repository and a shareable image',()=>{
  const sitemap=read('site/sitemap.xml');
  for(const path of ['','field-notes/']){
    const html=read('site/'+path+'index.html');
    const url='https://cymonia.pages.dev/'+path;
    assert.ok(html.includes('rel="canonical" href="'+url+'"'));
    assert.ok(sitemap.includes('<loc>'+url+'</loc>'));
    const image=html.match(/property="og:image" content="https:\/\/cymonia.pages.dev\/([^"]+)"/)[1];
    assert.ok(exists('site/'+image));
    assert.ok(html.includes('name="twitter:image" content="https://cymonia.pages.dev/'+image+'"'));
    const schema=JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    assert.ok(schema['@graph'].some(item=>item['@type']==='SoftwareSourceCode'&&
      item.codeRepository==='https://github.com/SignalLayerLabs/CYMONIA'));
  }
  assert.match(read('site/index.html'),/href="\/field-notes\/"/);
});

test('the field note quotes the public program and its recorded write',async()=>{
  const {createHash}=await import('node:crypto');
  const {source,statement,application}=JSON.parse(read('site/field-notes/chronos.json'));
  assert.equal(createHash('sha256').update(source).digest('hex'),application.hash);
  assert.equal(statement.actorId,application.actorId);
  const note=read('site/field-notes/index.html');
  assert.ok(note.includes(statement.text));
  const effect=application.effects.find(e=>e.path.endsWith('.fsm_lastTick'));
  for(const minute of [effect.before,effect.after])assert.ok(note.includes(minute.toLocaleString('en-US')));
});

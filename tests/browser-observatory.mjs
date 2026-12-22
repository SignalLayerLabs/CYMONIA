import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({args:['--no-sandbox']});
try{
  const page=await browser.newPage({viewport:{width:1360,height:910}});
  const errors=[],requests=[];
  page.on('pageerror',error=>errors.push(String(error)));
  page.on('request',req=>requests.push(req.url()));
  await page.goto(process.env.CYMONIA_URL+'/observatory.html');
  await page.locator('#history tbody tr').first().waitFor({timeout:8000});
  assert.equal(await page.locator('#comparison tbody tr').count(),6);
  assert.equal(await page.locator('#history tbody tr').count(),36);
  assert.ok(await page.locator('#trials details').count()>0);
  await page.locator('#arm').selectOption('A');
  assert.match(await page.locator('#trials').innerText(),/No program trials/);
  await page.locator('#arm').selectOption('F');
  await page.locator('#seed').selectOption('1704');
  await page.locator('#resident').selectOption('genesis:003');
  await page.locator('[data-selection="1704-F-genesis:003"]').waitFor();
  await page.locator('#trials details').first().locator('summary').click();
  assert.match(await page.locator('#trials pre').first().innerText(),/export function predict/);
  for(const width of [1360,390]){
    await page.setViewportSize({width,height:840});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(url=>!url.includes('/api/')));
  console.log('PASS: offline research data, case selection, source inspection and responsive layout');
}finally{await browser.close();}

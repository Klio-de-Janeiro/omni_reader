import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root=path.resolve('dist'),base='https://omni.test';
const browser=await chromium.launch({headless:true,executablePath:process.env.OMNI_CHROMIUM});
const errors=[];
await mkdir('test-results/shell',{recursive:true});
async function context(android=false){
  const context=await browser.newContext(android?{viewport:{width:390,height:844},isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36 OmniAndroid/0.3.0'}:{viewport:{width:1440,height:1000}});
  await context.addInitScript(android?()=>{
    window.prompt=(_message,data)=>JSON.parse(data).action==='system-theme'?'{"dark":true}':JSON.parse(data).action==='pending'?'null':'ok';
  }:()=>{window.omniDesktop={onFiles:()=>{},fullscreen:async()=>{}};});
  await context.route(base+'/**',async route=>{
    const file=path.resolve(root,'.'+new URL(route.request().url()).pathname);
    if(!file.startsWith(root+path.sep))return route.abort();
    const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.png':'image/png','.svg':'image/svg+xml','.wasm':'application/wasm'};
    try{await route.fulfill({body:await readFile(file),contentType:types[path.extname(file)]||'application/octet-stream'});}catch{await route.fulfill({status:404,body:'Not found'});}
  });
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base+'/index.html');
  await page.waitForFunction(()=>!!document.querySelector('#file-input').onchange);
  return {context,page};
}
const visibleActions=page=>page.evaluate(()=>[...document.querySelectorAll('button,a,[role="button"],input:not([hidden]),select')].filter(el=>el.checkVisibility()&&!el.closest('[inert]')&&!el.disabled).map(el=>el.id));
try{
  const desktop=await context(),page=desktop.page;
  await page.getByRole('button',{name:'Скрыть боковую панель',exact:true}).click();
  assert.equal(await page.locator('#sidebar').isVisible(),false);
  await page.reload();await page.getByRole('button',{name:'Показать боковую панель',exact:true}).click();
  assert.equal(await page.locator('#sidebar').isVisible(),true);
  await page.locator('#app-settings').click();
  await page.locator('#theme-mode').selectOption('normal');
  assert.equal(await page.locator('html').getAttribute('data-theme'),'normal');
  await page.locator('#remember').check();
  await page.locator('#theme-settings').click();
  await page.locator('#theme-dialog-mode').selectOption('neon');
  await page.locator('#theme-hue').fill('285');
  await page.locator('#theme-close').click();
  assert.equal(await page.locator('#settings-dialog').getAttribute('open'),'');
  await page.locator('#settings-close').click();
  await page.getByRole('button',{name:'Скрыть боковую панель',exact:true}).click();
  await page.locator('#file-input').setInputFiles({name:'layout.txt',mimeType:'text/plain',buffer:Buffer.from('Layout check')});
  await page.locator('#focus-exit').click();
  assert.equal(await page.locator('#sidebar').isVisible(),false);
  await page.getByRole('button',{name:'Показать боковую панель',exact:true}).click();
  await page.screenshot({path:'test-results/shell/desktop.png'});
  await desktop.context.close();

  const phone=await context(true),mobile=phone.page;
  assert.deepEqual(await visibleActions(mobile),['dropzone']);
  assert.equal(await mobile.locator('#dropzone').getAttribute('aria-label'),'Открыть файл');
  assert.equal(await mobile.locator('#sidebar-toggle').isVisible(),false);
  await mobile.screenshot({path:'test-results/shell/android-home.png',fullPage:true});
  const chooser=mobile.waitForEvent('filechooser');await mobile.getByRole('button',{name:'Открыть файл',exact:true}).click();
  await (await chooser).setFiles({name:'phone.txt',mimeType:'text/plain',buffer:Buffer.from('Android settings check')});
  await mobile.locator('#focus-settings').click();
  await mobile.locator('#theme-mode').selectOption('normal');
  await mobile.locator('#remember').check();
  assert.equal(await mobile.locator('#settings-library .file-open').count(),1);
  await mobile.locator('#theme-settings').click();await mobile.locator('#theme-dialog-mode').selectOption('system');
  await mobile.locator('#theme-close').click();
  await mobile.locator('#help').click();await mobile.locator('#help-close').click();
  await mobile.locator('#hotkeys-settings').click();await mobile.locator('#shortcuts-close').click();
  await mobile.screenshot({path:'test-results/shell/android-settings.png',fullPage:true});
  await mobile.locator('#settings-close').click();await mobile.locator('#focus-exit').click();
  assert.equal(await mobile.locator('#files-toggle').isVisible(),false);
  await mobile.locator('#reader-settings').click();await mobile.locator('#settings-close').click();
  await mobile.locator('#close').click();
  assert.deepEqual(await visibleActions(mobile),['dropzone']);
  await mobile.reload();assert.deepEqual(await visibleActions(mobile),['dropzone']);
  assert.equal(await mobile.locator('#remember').isChecked(),true);
  assert.equal(await mobile.locator('html').getAttribute('data-theme'),'system');
  for(const viewport of [{width:320,height:720},{width:844,height:390},{width:800,height:1100}]){
    await mobile.setViewportSize(viewport);assert.deepEqual(await visibleActions(mobile),['dropzone']);
    assert.ok(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await mobile.setViewportSize({width:390,height:844});
  await mobile.locator('#file-input').setInputFiles('tests/fixtures/sample.tex');
  await mobile.locator('.latex-editor').waitFor();assert.equal(await mobile.locator('#focus-settings').isVisible(),true);
  await mobile.locator('#focus-settings').click();await mobile.locator('#settings-close').click();
  assert.deepEqual(errors,[]);
  await writeFile('test-results/shell/result.json',JSON.stringify({passed:true,checks:['desktop sidebar persistence and fullscreen restoration','settings and nested dialogs','Android one home action','Android settings and files remain accessible','persisted theme and autosave','320px, landscape and tablet layout','settings in TeX focus mode']},null,2));
  console.log('Desktop sidebar and Android home/settings browser checks passed.');
}finally{await browser.close();}

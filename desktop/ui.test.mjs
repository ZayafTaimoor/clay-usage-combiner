import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startPreview } from './preview.test.mjs';

const edge=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA]
  .filter(Boolean).map(root=>join(root,'Microsoft','Edge','Application','msedge.exe')).find(existsSync);

async function until(check,description) {
  for(let i=0;i<150;i++) {
    const result=await check();
    if (result) return result;
    await delay(80);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

// DevTools connects only to the new browser's ephemeral localhost port, never an existing tab.
async function browser(t) {
  const profile=await mkdtemp(join(tmpdir(),'clay-edge-test-'));
  const child=spawn(edge,['--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions',
    '--disable-background-networking','--disable-component-update','--disable-sync','--disable-breakpad',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server',
    '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],
    {stdio:'ignore',windowsHide:true});
  const closed=new Promise(resolve=>child.once('close',resolve));
  let socket, id=0;
  t.after(async()=>{
    if (socket?.readyState===WebSocket.OPEN) {
      socket.send(JSON.stringify({id:++id,method:'Browser.close'}));
      await Promise.race([closed,delay(2000,undefined,{ref:false})]);
      socket.close();
    }
    if (child.exitCode===null) child.kill();
    await closed;
    await rm(profile,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  });
  await once(child,'spawn');
  const port=await until(async()=>{
    assert.equal(child.exitCode,null,'Edge exited during startup');
    const file=await readFile(join(profile,'DevToolsActivePort'),'utf8').catch(()=>null);
    return Number(file?.split('\n')[0]);
  },'the isolated Edge profile');
  const base=`127.0.0.1:${port}`;
  const tab=await until(async()=>{
    const pages=await (await fetch(`http://${base}/json/list`)).json();
    return pages.find(p=>p.type==='page' && p.url==='about:blank');
  },'a blank page');
  socket=new WebSocket(`ws://${base}/devtools/page/${tab.id}`);
  await once(socket,'open',{signal:AbortSignal.timeout(5000)});
  const pending=new Map();
  socket.onmessage=event=>{
    const message=JSON.parse(event.data);
    pending.get(message.id)?.(message);
  };
  function send(method,params={}) {
    const request=++id;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error(`No response for ${method}`)),8000);
      pending.set(request,({result,error})=>{
        pending.delete(request);
        clearTimeout(timer);
        if (error) reject(Error(`${method}: ${error.message}`)); else resolve(result);
      });
      socket.send(JSON.stringify({id:request,method,params}));
    });
  }
  async function evaluate(expression) {
    const {result,exceptionDetails}=await send('Runtime.evaluate',{expression,returnByValue:true});
    if (exceptionDetails) throw Error(result.description || exceptionDetails.text);
    return result.value;
  }
  const wait=expression=>until(()=>evaluate(expression),expression);
  async function key(key,windowsVirtualKeyCode,modifiers=0) {
    // Enter needs its text so Edge activates the focused button, as a real keypress does.
    const text=key==='Enter'?'\r':undefined;
    for(const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode,modifiers,...(type==='keyDown'&&text?{text}:{})});
  }
  return {send,evaluate,wait,key};
}

test('offline Edge: setup, Drive keyboard flow, themes, reduced motion and workspace drafts',{
  skip:edge?false:'Local Microsoft Edge is required',timeout:90000
},async t=>{
  const {origin,token,headers,folder}=await startPreview(t,{fakeTools:true});
  const {send,evaluate,wait,key}=await browser(t);
  const backgrounds=[];
  for (const [width,height,theme,motion] of [[390,844,'dark','reduce'],[1280,800,'light','no-preference']]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height,mobile:width<600,deviceScaleFactor:1});
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme},{name:'prefers-reduced-motion',value:motion}]});
    const path=backgrounds.length?'/setup':'/';
    await send('Page.navigate',{url:origin+(path==='/'?'#'+token:path)});
    await wait(`location.pathname==='${path}' && document.body?.classList.contains('setup') && !!document.querySelector('#drive-open') && !location.hash`);
    assert.equal(await evaluate(`document.documentElement.classList.contains('dark')`),theme==='dark');
    assert.ok(await evaluate(`document.documentElement.scrollWidth<=innerWidth`),'setup fits the viewport');
    await evaluate(`document.querySelector('#drive-open').focus()`);
    await key('Enter',13);
    const input=`document.querySelector('#clay-drive[open] input[aria-label="GitHub App public client ID"]')`;
    await wait(`!!${input}`);
    assert.ok(await evaluate(`(() => {
      const dialog=document.querySelector('#clay-drive'), rect=dialog.getBoundingClientRect();
      return dialog.matches(':modal') && rect.left>=0 && rect.right<=innerWidth && dialog.scrollWidth<=dialog.clientWidth;
    })()`),'Drive is modal and fits without horizontal scrolling');
    backgrounds.push(await evaluate(`getComputedStyle(document.querySelector('#clay-drive')).backgroundColor`));
    if (motion==='reduce') assert.ok(await evaluate(`document.querySelector('#clay-drive').getAnimations().every(a=>a.effect.getTiming().duration<=1)`),'Drive respects reduced motion');
    await evaluate(`${input}.focus()`);
    await send('Input.insertText',{text:'not-a-client-id'});
    assert.equal(await evaluate(`${input}.value`),'not-a-client-id'); // No login or submission.
    await key('Escape',27);
    await wait(`!document.querySelector('#clay-drive').open && document.activeElement.id==='drive-open'`);
  }
  assert.notEqual(...backgrounds,'Drive follows light and dark themes');

  const setup=await fetch(origin+'/api/setup',{method:'POST',headers,body:JSON.stringify({action:'pick',dropped:folder})});
  assert.deepEqual((await setup.json()).folders,[folder]);
  await send('Page.navigate',{url:origin+'/'});
  async function selectProject() {
    await wait(`document.body?.classList.contains('clay-workspace') && !!document.querySelector('.clay-project')`);
    await key('Escape',27); // Dismiss the first-run guide if present.
    await evaluate(`document.querySelector('.cw-project').click()`);
    await wait(`!!document.querySelector('.cw-dialog[open] .cw-choice')`);
    await evaluate(`document.querySelector('.cw-dialog .cw-choice').click()`);
  }
  await selectProject();
  const composer=`document.querySelector('.clay-form textarea.chat-input-placeholder')`;
  await wait(`!!${composer}`);
  await evaluate(`${composer}.focus()`);
  await send('Input.insertText',{text:'Synthetic unsent draft'});
  await key('k',75,2);
  await wait(`document.activeElement.matches('.cw-dialog[open] .cw-search')`);
  await key('Escape',27);
  await wait(`!document.querySelector('.cw-dialog').open`);
  assert.equal(await evaluate(`${composer}.value`),'Synthetic unsent draft');

  // Composer controls: per-chat Bypass (off by default, confirmed, badge), provider effort sliders.
  await wait(`!!document.querySelector('#clay-controls .cc-bypass')`);
  assert.equal(await evaluate(`document.querySelector('.cc-bypass').getAttribute('aria-pressed')`),'false');
  assert.equal(await evaluate(`window.clayChatOptions().bypass`),false);
  await evaluate(`window.confirm=()=>false; document.querySelector('.cc-bypass').click()`);
  assert.equal(await evaluate(`document.querySelector('.cc-bypass').getAttribute('aria-pressed')`),'false','declining the warning keeps Bypass off');
  await evaluate(`window.confirm=()=>true; document.querySelector('.cc-bypass').click()`);
  assert.equal(await evaluate(`window.clayChatOptions().bypass`),true);
  assert.equal(await evaluate(`document.querySelector('#clay-bypass-badge').hidden`),false);
  await evaluate(`document.querySelector('.cc-bypass').click()`);
  assert.equal(await evaluate(`document.querySelector('#clay-bypass-badge').hidden`),true);
  assert.equal(await evaluate(`document.querySelector('.cc-effort output').textContent`),'High','Claude defaults to High');
  await evaluate(`(() => { const s=document.querySelector('.cc-effort input'); s.value='4'; s.dispatchEvent(new Event('input')); })()`);
  assert.equal(await evaluate(`window.clayChatOptions().effort`),'max');
  await evaluate(`localStorage.setItem('claude-model','gpt-test'); window.dispatchEvent(new StorageEvent('storage',{key:'claude-model'}))`);
  assert.equal(await evaluate(`document.querySelector('.cc-effort output').textContent`),'Medium','GPT has its own levels');
  await evaluate(`(() => { const s=document.querySelector('.cc-effort input'); s.value='0'; s.dispatchEvent(new Event('input')); })()`);
  assert.equal(await evaluate(`window.clayChatOptions().effort`),'minimal');
  assert.equal(await evaluate(`localStorage.getItem('clay-effort:claude-test')`),'max','levels are saved per model');

  // Live progress panel follows the running prompt in at most five lines.
  await evaluate(`(() => {
    window.dispatchEvent(new CustomEvent('clay-send',{detail:{options:{sessionId:null}}}));
    const ws=detail=>window.dispatchEvent(new CustomEvent('clay-ws',{detail}));
    ws({kind:'tool_use',toolName:'TodoWrite',toolInput:{todos:[{content:'Plan',activeForm:'Planning',status:'completed'},{content:'Build',activeForm:'Building',status:'in_progress'}]}});
    ws({kind:'tool_use',toolName:'Edit',toolInput:{file_path:'C:/x/app.js'}});
  })()`);
  const lines=await evaluate(`[...document.querySelectorAll('#clay-progress > div:not(.bar)')].map(d=>d.textContent)`);
  assert.equal(await evaluate(`document.querySelector('#clay-progress').hidden`),false);
  assert.ok(lines.length>=3 && lines.length<=5,JSON.stringify(lines));
  assert.match(lines[1],/^Chunk 2\/2: Building/);
  assert.equal(lines[2],'Now: Edit · app.js');
  await evaluate(`window.dispatchEvent(new CustomEvent('clay-ws',{detail:{kind:'complete'}}))`);
  assert.match(await evaluate(`document.querySelector('#clay-progress > div').textContent`),/^Done/);
  assert.ok(await evaluate(`document.documentElement.scrollWidth<=innerWidth`),'controls fit the viewport');
});

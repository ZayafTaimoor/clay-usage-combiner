import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const runtime=join(import.meta.dirname,'target','Clay-Drive-Next','runtime');

// Shared with the headless smoke test. Never launch Clay.exe or use the desktop profile.
export async function startPreview(t,{fakeTools=false}={}) {
  const root=await mkdtemp(join(tmpdir(),'clay-preview-test-'));
  const cwd=join(root,'profile');
  const gateway=createServer((req,res)=>{
    if (req.method==='GET' && req.url==='/v1/models') return res.end(JSON.stringify({data:fakeTools?[{id:'claude-test'},{id:'gpt-test'}]:[]}));
    // Free quota probe: exhausted GPT answers like the real gateway.
    if (req.method==='POST' && req.url==='/v1/messages/count_tokens') {
      let body='';
      req.on('data',c=>body+=c).on('end',()=>{
        const {model}=JSON.parse(body);
        if (model.startsWith('gpt-')) res.writeHead(429,{'content-type':'application/json'}).end(JSON.stringify({type:'error',error:{type:'rate_limit_error',
          message:`All credentials for model ${model} are cooling down via provider codex (last error: usage_limit_reached: The usage limit has been reached) (retry after 1h0m0s)`}}));
        else res.end('{"input_tokens":1}');
      });
      return;
    }
    res.writeHead(403).end();
  });
  let child, closed;
  t.after(async()=>{
    if (child?.exitCode===null) child.kill();
    await closed; // Windows holds the working directory open until the child exits.
    gateway.close();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  gateway.listen(0,'127.0.0.1');
  await once(gateway,'listening');
  const temp=createServer();
  temp.listen(0,'127.0.0.1');
  await once(temp,'listening');
  const port=temp.address().port;
  await new Promise(resolve=>temp.close(resolve));
  const origin=`http://127.0.0.1:${port}`;
  const token=randomBytes(32).toString('hex');
  await mkdir(join(cwd,'Accounts'),{recursive:true});
  await mkdir(join(cwd,'.claude','projects'),{recursive:true});
  await mkdir(join(root,'Sample'));
  const folder=await realpath(join(root,'Sample'));
  if (fakeTools) {
    // Setup checks for regular files; these empty placeholders cannot run a command.
    await mkdir(join(cwd,'Git','bin'),{recursive:true});
    await mkdir(join(cwd,'.local','bin'),{recursive:true});
    await writeFile(join(cwd,'Git','bin','bash.exe'),'');
    await writeFile(join(cwd,'.local','bin','claude.exe'),'');
    await writeFile(join(cwd,'Accounts','fake.json'),'{"type":"claude"}');
  }
  const env={SystemRoot:process.env.SystemRoot,ProgramFiles:cwd,LOCALAPPDATA:cwd,APPDATA:cwd,
    HOME:cwd,USERPROFILE:cwd,CLAY_PROFILE:cwd,TEMP:cwd,TMP:cwd,PORT:String(port),CLAY_SESSION:token,
    ANTHROPIC_API_KEY:'test-only',ANTHROPIC_BASE_URL:`http://127.0.0.1:${gateway.address().port}`,
    CLAUDE_CONFIG_DIR:join(cwd,'.claude'),DATABASE_PATH:join(cwd,'desktop.db'),NODE_ENV:'production'};
  const offline=`const localFetch=globalThis.fetch; globalThis.fetch=(url,opts)=>{
    if (!String(url).startsWith(process.env.ANTHROPIC_BASE_URL+'/v1/')) return Promise.reject(Error('External request blocked in preview test'));
    return localFetch(url,{...opts,redirect:'error'});
  };`;
  child=spawn(join(runtime,'node.exe'),['--no-global-search-paths','--import=data:text/javascript,'+encodeURIComponent(offline),join(runtime,'ui/server/desktop.mjs')],
    {cwd,windowsHide:true,env,stdio:['ignore','ignore','pipe']});
  closed=new Promise(resolve=>child.once('close',resolve));
  await once(child,'spawn');
  let errors='';
  child.stderr.on('data',chunk=>errors+=chunk);
  const headers={Origin:origin,Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  for(let i=0;i<100 && child.exitCode===null;i++) {
    if ((await fetch(origin+'/health').catch(()=>null))?.ok) return {origin,token,headers,folder,cwd};
    await delay(100);
  }
  assert.fail(`Staged desktop did not start: ${errors}`);
}

if (import.meta.main) test('staged desktop serves Drive and workspace with a protected local API',async t=>{
  const {origin,headers,cwd,folder}=await startPreview(t);
  const post=(route,body,extra)=>fetch(origin+'/api/'+route,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
  const status=extra=>post('drive',{action:'status'},extra);
  assert.equal((await status({Authorization:''})).status,401);
  assert.equal((await status({Origin:'https://example.invalid'})).status,403);
  assert.equal((await (await status()).json()).configured,false);
  assert.deepEqual((await (await fetch(origin+'/api/setup',{headers})).json()).folders,[]);
  assert.equal((await post('drive',{action:'readiness',key:'not-linked'})).status,404);
  const drop=async dropped=>(await post('setup',{action:'pick',dropped})).json();
  assert.deepEqual((await drop(cwd)).folders,[],'cannot drop the private profile');
  assert.deepEqual((await drop(folder)).folders,[folder]);
  assert.deepEqual((await drop(folder)).folders,[folder],'duplicate drops are idempotent');
  assert.equal((await fetch(origin+'/api/projects/unknown/sessions',{headers})).status,404);
  for(const asset of ['/setup','/setup.js','/setup.css','/clay.css','/connection.js','/assets/drive-ui.js','/assets/workspace.js','/assets/workspace.css','/assets/clay-models.js','/assets/composer.mjs','/assets/controls.js','/assets/updates.js']) {
    const result=await fetch(origin+asset);
    assert.equal(result.status,200,asset);
    const text=await result.text();
    if (asset==='/connection.js') assert.match(text,/super\(target\.href, 'clay\.' \+ sessionStorage/);
    if (asset==='/assets/composer.mjs') assert.doesNotMatch(text,/provider === 'claude' && isImage\(file\)/);
    if (asset==='/assets/clay-models.js') assert.match(text,/window\.clayModels\.DEFAULT/);
  }
  const chat=await (await fetch(origin+'/assets/clay.js')).text();
  for(const hook of ['window.clayWorkspace?.bind(V)','"data-clay-session":t.id','window.clayWorkspace.useDraft(b,e?.name,t?.id,E,$,ye,t?.drive)']) assert.ok(chat.includes(hook),hook);
  assert.ok(chat.includes('window.claySetModel='),'live model switch hook');
  const sdk=await readFile(join(runtime,'ui/server/claude-sdk.js'),'utf8');
  assert.match(sdk,/const skip = bypass === true && permissionMode === 'bypassPermissions';/);
  assert.match(sdk,/allowDangerouslySkipPermissions: skip/);
  assert.match(sdk,/sdkOptions\.effort = effort/);
  assert.deepEqual(await (await fetch(origin+'/api/quota',{headers})).json(),{limited:{},fallback:'claude-opus-5-5'});
  assert.equal((await fetch(origin+'/api/quota')).status,401);
  const update=async action=>(await post('update',{action})).json();
  assert.equal((await update('status')).current,'0.3.0');
  assert.equal((await post('update',{action:'nope'})).status,400);
  assert.match((await update('check')).error,/blocked/,'update check fails safely offline');
  assert.match((await update('install')).error,/Download the update first/);
  for(const file of ['drive.mjs','threads.mjs','quota.mjs','updater.mjs']) assert.equal((await fetch(origin+'/server/'+file)).status,404);
});

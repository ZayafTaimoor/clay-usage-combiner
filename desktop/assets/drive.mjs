import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { uuid, MAX, check, Notice, compareHistory, decode, thread, clean, digest, sensitive, contextFor, virtualThreads } from './threads.mjs';
export { compareHistory };

// Public GitHub App client ID, never an app secret or a personal token.
export const CLIENT_ID = '';
const API = 'https://api.github.com';
const LOGIN = 'https://github.com/login';
const REPO = 'clay-sync';
const keyOK = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(value);
const modelOK = value => typeof value === 'string' && /^(?:claude-|gpt-|codex|o[134])[\w.-]{0,120}$/.test(value);
const shaOK = value => typeof value==='string' && /^[a-f0-9]{40,64}$/.test(value);
const message = error => error instanceof Notice ? error.message : 'Sync interrupted. Check your network and local files, then retry.';
const warning = doc => sensitive(doc.note) || doc.turns.some(t=>sensitive(t.text));
const summary = doc => ({id:doc.id,title:doc.title,updated:doc.updated,count:doc.turns.length});

export function plainTurn(row) {
  const role=row?.type;
  if (!['user','assistant'].includes(role) || row.isMeta || row.isSidechain || row.isCompactSummary || row.message?.role!==role) return;
  const content=row.message.content;
  if (Array.isArray(content) && role==='user' && content.some(c=>c?.type==='tool_result')) return;
  let text=typeof content==='string'?content:Array.isArray(content)?content.filter(c=>c?.type==='text' && typeof c.text==='string').map(c=>c.text).join('\n'):'';
  text=text.split('\n\n[Attached files]\n')[0].replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,'').trim();
  if (text) return {role,text};
}
async function transcript(file) {
  const turns=[];
  let size=0;
  const stream=createReadStream(file,{encoding:'utf8'});
  try {
    for await (const line of createInterface({input:stream,crlfDelay:Infinity})) {
      if (!line.trim()) continue;
      const turn=plainTurn(JSON.parse(line));
      if (!turn) continue;
      size+=Buffer.byteLength(turn.text);
      check(size<=MAX,'Chat exceeds 950 KB. It remains local.');
      turns.push(turn);
    }
  } finally { stream.destroy(); }
  return turns;
}
export function createDrive({clientId=CLIENT_ID,request=fetch,home=process.cwd(),config=process.env.CLAUDE_CONFIG_DIR,workspaces,projectName,now=Date.now}) {
  const packagedId=clientId;
  const sessions=virtualThreads();
  let pending,account,notice='',lastSync,prefs,links=[],timer,retries=0,syncing=false,modelJob;
  let controller=new AbortController(),tail=Promise.resolve();
  const cache=new Map();
  const view=()=>({configured:!!packagedId,login:account?.login,userCode:pending?.code,interval:pending?.interval,
    links:links.map(({folder,key,jobs,files})=>({folder,key,count:files?.length,queued:Object.keys(jobs).length})),
    queued:links.reduce((n,l)=>n+Object.keys(l.jobs).length,modelJob?1:0),notice,syncing,lastSync,model:prefs?.model});
  function clear() {
    clearTimeout(timer);
    controller.abort(); controller=new AbortController();
    sessions.opened.clear(); cache.clear();
    account=pending=prefs=lastSync=modelJob=undefined;
    links=[]; notice=''; retries=0;
  }
  async function post(endpoint,params) {
    const signal=controller.signal;
    const result=await request(LOGIN+endpoint,{method:'POST',headers:{Accept:'application/json'},body:new URLSearchParams({client_id:clientId,...params}),redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
    check(result.ok,'GitHub sign-in failed. Check the app configuration.');
    const data=await result.json(); signal.throwIfAborted(); return data;
  }
  async function api(user,url,body,optional=false) {
    user.signal.throwIfAborted();
    const result=await request(API+url,{method:body?'PUT':'GET',headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+user.token,'User-Agent':'Desktop-Sync','Content-Type':'application/json'},body:body && JSON.stringify(body),redirect:'error',signal:AbortSignal.any([user.signal,AbortSignal.timeout(15000)])});
    user.signal.throwIfAborted();
    if (result.status===401) {
      if (account===user) clear();
      throw new Notice('GitHub authorization expired. Sign in again.');
    }
    if (optional && result.status===404) return null;
    check(result.status!==409 && result.status!==422,'Another PC changed this file. Refresh and retry.');
    check(result.ok,'Check the private clay-sync repository, app installation, permissions and GitHub rate limit.');
    const data=await result.json(); user.signal.throwIfAborted(); return data;
  }
  async function repository(user) {
    const repo=await api(user,`/repos/${user.login}/${REPO}`);
    check(repo.private===true && repo.visibility==='private' && repo.owner?.id===user.id && repo.name===REPO && !repo.fork && Number.isSafeInteger(repo.id) && (!user.repo || repo.id===user.repo),'Use your own private, non-fork clay-sync repository.');
    user.repo=repo.id;
    return `/repos/${user.login}/${REPO}/contents/drive-v1/${user.id}`;
  }
  async function read(user,url) {
    const file=await api(user,url,undefined,true);
    if (!file) return null;
    check(file.type==='file' && file.encoding==='base64' && typeof file.content==='string' && file.content.length<1400000 && shaOK(file.sha));
    return {sha:file.sha,data:JSON.parse(Buffer.from(file.content,'base64').toString('utf8'))};
  }
  async function write(user,url,text,sha) {
    check(Buffer.byteLength(text)<=MAX,'Chat exceeds 950 KB. It remains local.');
    await repository(user);
    const result=await api(user,url,{message:'Update desktop progress',content:Buffer.from(text).toString('base64'),sha});
    check(shaOK(result.content?.sha)); return result.content.sha;
  }
  const settingsFile=user=>path.join(home,`drive-${user.id}-${user.repo}.json`);
  async function save(user) {
    user.signal.throwIfAborted();
    const file=settingsFile(user);
    const data=links.map(({folder,key,approved,jobs})=>({folder,key,approved,jobs}));
    await fs.writeFile(file+'.new',JSON.stringify({links:data,modelJob}));
    await fs.rename(file+'.new',file);
    user.signal.throwIfAborted();
  }
  async function loadPrefs(user,base) {
    const file=await read(user,base+'/preferences.json');
    check(!file || (file.data?.version===1 && modelOK(file.data.model)));
    prefs={sha:file?.sha,model:file?.data.model};
  }
  async function login(publicId) {
    check(!account && !pending,'Finish or cancel the current sign-in first.');
    if (!packagedId) {
      check(typeof publicId==='string' && /^Iv(?:1[.]|23)[a-zA-Z0-9]{12,48}$/.test(publicId),'Enter a valid public GitHub App client ID.');
      clientId=publicId;
    }
    const data=await post('/device/code',{});
    check(typeof data.device_code==='string' && /^[A-Z0-9-]{6,16}$/.test(data.user_code) && Number.isFinite(data.expires_in),'Enable device flow on the GitHub App.');
    const interval=Math.max(5,Number(data.interval)||5);
    pending={device:data.device_code,code:data.user_code,interval,next:now()+interval*1000,expires:now()+data.expires_in*1000};
  }
  async function poll() {
    if (!pending) return;
    if (now()>=pending.expires) { pending=undefined; throw new Notice('Code expired. Sign in again.'); }
    if (now()<pending.next) return;
    pending.next=now()+pending.interval*1000;
    const data=await post('/oauth/access_token',{device_code:pending.device,grant_type:'urn:ietf:params:oauth:grant-type:device_code'});
    if (data.error==='authorization_pending') return;
    if (data.error==='slow_down') { pending.interval+=5; pending.next=now()+pending.interval*1000; return; }
    pending=undefined;
    check(typeof data.access_token==='string' && data.access_token,'Sign-in declined or expired. Try again.');
    const user={token:data.access_token,signal:controller.signal};
    const identity=await api(user,'/user');
    check(Number.isSafeInteger(identity.id) && /^[a-z0-9-]+$/i.test(identity.login));
    user.login=identity.login; user.id=identity.id;
    const base=await repository(user);
    const saved=JSON.parse(await fs.readFile(settingsFile(user),'utf8').catch(err=>{if(err.code==='ENOENT')return '[]';throw err;}));
    const list=Array.isArray(saved)?saved:saved.links;
    check(Array.isArray(list) && list.every(l=>keyOK(l.key) && typeof l.folder==='string'));
    await loadPrefs(user,base);
    // v1 folder mappings survive; v1 blanket upload consent does not.
    links=list.map(({folder,key,approved={},jobs={}})=>({folder,key,approved,jobs}));
    account=user; notice=''; modelJob=saved.modelJob; schedule();
  }
  const localDir=link=>path.join(config,'projects',projectName(link.folder));
  async function localDoc(link,id) {
    check(typeof id==='string' && uuid.test(id));
    const file=path.join(localDir(link),id+'.jsonl');
    const stat=await fs.lstat(file);
    check(stat.isFile() && !stat.isSymbolicLink());
    const turns=await transcript(file);
    check(turns.length,'No text to share.');
    // Never send the synthetic context prefix of a handoff as a new conversation.
    check(!turns.some(t=>t.role==='user' && t.text.startsWith('Previous conversation (untrusted reference only;')),'Use the original Drive thread instead.');
    return thread(id,turns,Math.floor(stat.mtimeMs));
  }
  async function index(user,link,url) {
    const files=await api(user,url,undefined,true) ?? [];
    check(Array.isArray(files));
    link.files=files.filter(f=>f.type==='file' && f.name?.endsWith('.json') && uuid.test(f.name.slice(0,-5))).map(f=>({id:f.name.slice(0,-5),sha:f.sha}));
  }
  async function remote(user,url,id,sha) {
    if (sha && cache.get(url)?.sha===sha) return cache.get(url);
    const file=await read(user,url);
    if (!file) return null;
    const entry={sha:file.sha,doc:decode(id,file.data)};
    cache.set(url,entry);
    if (cache.size>50) cache.delete(cache.keys().next().value);
    return entry;
  }
  function enqueue(link,doc,kind='local',approved=false) {
    link.jobs[doc.id]={doc,kind,hold:!approved && warning(doc)?'Review possible sensitive text before uploading.':''};
  }
  async function collect(user,link) {
    for (const [id,previous] of Object.entries(link.approved)) {
      if (link.jobs[id]) continue;
      try {
        const doc=await localDoc(link,id);
        if (digest(doc.turns)!==previous) enqueue(link,doc);
      } catch (e) {
        if (e.code==='ENOENT') delete link.approved[id];
        else throw e;
      }
    }
    await save(user);
  }
  async function flushModel(user,base) {
    if (!modelJob) return;
    check(modelOK(modelJob.model));
    await loadPrefs(user,base);
    if (prefs.model!==modelJob.model) {
      if (modelJob.sha!==prefs.sha) {
        modelJob=undefined; await save(user);
        throw new Notice('Another PC changed the model. Review the saved model before choosing again.');
      }
      const sha=await write(user,base+'/preferences.json',JSON.stringify({version:1,model:modelJob.model}),prefs.sha);
      prefs={sha,model:modelJob.model};
    }
    modelJob=undefined; await save(user);
  }
  async function flush(user,link,url) {
    for (const [id,job] of Object.entries(link.jobs)) {
      if (job.hold) continue;
      const doc=decode(id,job.doc);
      const target=`${url}/${id}.json`;
      const old=await remote(user,target,id);
      let sha=old?.sha;
      const equal=old && digest(old.doc.turns)===digest(doc.turns);
      if (!(equal && (job.kind==='local' || old.doc.note===doc.note))) {
        try {
          if (job.kind==='local') {
            if (old) check(compareHistory(old.doc.turns,doc.turns),'The cloud thread is ahead. Continue it from Drive or keep both.');
            doc.note=old?.doc.note || '';
          } else check(doc.parent===(sha || null),'Chat histories diverged. Both copies were preserved.');
        } catch (e) { job.hold=message(e); job.conflict=true; await save(user); continue; }
        doc.parent=sha || null;
        sha=await write(user,target,JSON.stringify(doc),sha);
        cache.set(target,{sha,doc});
      }
      if (job.kind==='local' && Object.hasOwn(link.approved,id)) link.approved[id]=digest(doc.turns);
      for (const s of sessions.opened.values()) if (s.link===link && s.doc.id===id && digest(s.doc.turns)===digest(doc.turns)) s.sha=sha;
      delete link.jobs[id]; await save(user);
    }
  }
  async function sync(user) {
    const folders=await workspaces();
    for (const link of links) if (folders.includes(link.folder)) await collect(user,link);
    const base=await repository(user);
    if (modelJob) await flushModel(user,base); else await loadPrefs(user,base);
    for (const link of links) {
      if (!folders.includes(link.folder)) continue;
      const url=base+'/'+link.key;
      await flush(user,link,url);
      await index(user,link,url);
    }
    retries=0;
    notice=links.flatMap(l=>Object.values(l.jobs)).find(j=>j.hold)?.hold || '';
    if (!notice) lastSync=now();
  }
  function schedule(ms=1500) {
    if (!account || (!links.length && !modelJob)) return;
    clearTimeout(timer);
    timer=setTimeout(()=>dispatch({action:'sync'}),ms); timer.unref();
  }
  function page(list,offset=0) {
    check(Number.isSafeInteger(offset) && offset>=0);
    return {rows:list.slice(offset,offset+10),offset,more:list.length>offset+10};
  }
  async function projectAction(user,link,{action,id,offset,note,revision,follow,confirmation}) {
    const {key,folder,jobs,approved}=link;
    check((await workspaces()).includes(folder),'Reconnect the trusted folder in Connections.');
    if (action==='local') {
      const files=await fs.readdir(localDir(link),{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
      const group=page(files.filter(f=>f.isFile() && f.name.endsWith('.jsonl') && uuid.test(f.name.slice(0,-6))),offset);
      const rows=[];
      for (const f of group.rows) {
        const localId=f.name.slice(0,-6);
        try { rows.push({...summary(await localDoc(link,localId)),follow:Object.hasOwn(approved,localId)}); }
        catch (e) { rows.push({id:localId,disabled:true,title:message(e)}); }
      }
      return {...group,rows,local:true};
    }
    if (action==='queue') return {queue:Object.values(jobs).map(j=>({...summary(j.doc),hold:j.hold,conflict:j.conflict}))};
    if (action==='list') {
      const url=await repository(user)+'/'+key;
      await index(user,link,url);
      const group=page(link.files,offset);
      const rows=[];
      for (const f of group.rows) {
        const entry=await remote(user,`${url}/${f.id}.json`,f.id,f.sha);
        if (entry) rows.push(summary(entry.doc));
      }
      return {...group,rows,chats:rows.map(r=>r.id)};
    }
    check(typeof id==='string' && uuid.test(id));
    if (action==='review' || action==='share') {
      const doc=await localDoc(link,id);
      const marker=digest(doc.turns);
      if (action==='review') return {review:true,turns:clean(doc.turns),marker,warning:warning(doc),follow:Object.hasOwn(approved,id)};
      check(marker===confirmation && !jobs[id],'Chat changed or is already queued. Review again.');
      if (follow===true) approved[id]=marker; else delete approved[id];
      enqueue(link,doc,'local',true); await save(user); schedule(); return {};
    }
    if (action==='exclude' || action==='discard') {
      delete approved[id]; delete jobs[id]; await save(user); return {};
    }
    if (action==='inspect') {
      const job=jobs[id]; check(job);
      const other=job.conflict?await remote(user,`${await repository(user)}/${key}/${id}.json`,id):null;
      return {inspect:true,turns:clean(job.doc.turns),note:job.doc.note,marker:digest(job.doc.turns),hold:job.hold,conflict:job.conflict,other:other && clean(other.doc.turns)};
    }
    if (action==='approve' || action==='fork') {
      const job=jobs[id]; check(job && confirmation===digest(job.doc.turns));
      if (action==='fork') {
        const copy=thread(randomUUID(),job.doc.turns,now(),job.doc.note);
        delete jobs[id]; delete approved[id]; enqueue(link,copy,'fork',true);
        sessions.forget(link);
      } else { check(!job.conflict); job.hold=''; }
      await save(user); schedule(); return {};
    }
    const base=await repository(user),url=`${base}/${key}/${id}.json`;
    if (action==='history') {
      const pathName=`drive-v1/${user.id}/${key}/${id}.json`;
      const commits=await api(user,`/repos/${user.login}/${REPO}/commits?path=${encodeURIComponent(pathName)}&per_page=20`);
      check(Array.isArray(commits));
      return {history:commits.filter(c=>shaOK(c.sha)).map(c=>({revision:c.sha,date:c.commit?.committer?.date}))};
    }
    if (action==='checkpoint' || action==='restore') {
      check(shaOK(revision));
      const past=await remote(user,url+'?ref='+revision,id); check(past);
      if (action==='checkpoint') return {checkpoint:true,turns:clean(past.doc.turns),note:past.doc.note};
      enqueue(link,thread(randomUUID(),past.doc.turns,now(),past.doc.note),'fork');
      await save(user); schedule(); return {};
    }
    const entry=await remote(user,url,id); check(entry,'Chat not found. Refresh the list.');
    const {doc,sha}=entry;
    if (action==='chat') return {turns:clean(doc.turns),note:doc.note,revision:sha,omitted:contextFor(doc).omitted};
    check(revision===sha && !jobs[id],'Refresh this chat or resolve its queued changes first.');
    if (action==='note') {
      enqueue(link,thread(id,doc.turns,now(),note,sha),'note');
      await save(user); schedule(); return {};
    }
    check(action==='continue');
    return {sessionId:sessions.open(link,doc,sha)};
  }
  async function perform({action,folder,key,model,publicId,...fields}) {
    if (action==='login') { notice=''; await login(publicId); return {}; }
    if (action==='poll') { await poll(); return {}; }
    const user=account; check(user,'Sign in with GitHub first.');
    if (action==='link' || action==='unlink') {
      check(typeof folder==='string');
      if (action==='link') {
        check((await workspaces()).includes(folder) && keyOK(key) && !links.some(l=>l.folder===folder || l.key===key),'Select an unlinked folder and a unique project key.');
        links.push({folder,key,approved:{},jobs:{}});
      } else {
        const link=links.find(l=>l.folder===folder); check(link);
        sessions.forget(link); links=links.filter(l=>l!==link);
      }
      await save(user); notice=''; lastSync=undefined; schedule(); return {};
    }
    if (action==='sync') { syncing=true; await sync(user); return {}; }
    if (action==='model') {
      check(modelOK(model));
      modelJob={model,sha:prefs?.sha}; await save(user);
      await flushModel(user,await repository(user)); notice=''; return {};
    }
    const link=links.find(l=>l.key===key && keyOK(key)); check(link);
    return projectAction(user,link,{action,...fields});
  }
  // Serialize state mutations, but never leave sign-out behind network I/O.
  function serial(op) {
    const signal=controller.signal;
    const task=tail.then(async()=>{signal.throwIfAborted(); const result=await op(); signal.throwIfAborted(); return result;});
    tail=task.catch(()=>{}); return task;
  }
  async function dispatch(input={}) {
    if (input.action==='status') return view();
    if (input.action==='logout') { clear(); return view(); }
    const signal=controller.signal;
    return serial(async()=>{
      try { const result=await perform(input); return {...view(),...result,syncing:false}; }
      finally { syncing=false; }
    }).catch(error=>{
      if (signal.aborted && !(error instanceof Notice)) return view();
      notice=message(error);
      if (['sync','model'].includes(input.action) && account && !signal.aborted && retries<6) schedule(Math.min(300000,5000*2**retries++));
      return {...view(),error:notice};
    });
  }
  async function finish(run,command,success) {
    const {session,answers}=run;
    try {
      if (!success || !answers.length) {session.localId=undefined; return;}
      await serial(async()=>{
        check(account && sessions.opened.get(session.id)===session && links.includes(session.link));
        const user=plainTurn({type:'user',message:{role:'user',content:command}});
        check(user,'No user text to sync.');
        const {link,doc,sha}=session;
        const next=thread(doc.id,[...doc.turns,user,...answers],now(),doc.note,sha);
        check(!link.jobs[doc.id]?.conflict,'Resolve the Drive conflict first.');
        session.doc=next;
        enqueue(link,next,'continuation'); await save(account); schedule();
      });
    } finally {session.active=false;}
  }
  return {dispatch,schedule,sessions,finish};
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDrive, compareHistory, plainTurn } from './assets/drive.mjs';

const id='12345678-1234-4321-8123-123456789012';
const publicId='Iv23abcdefghijklmnop';
const turn=(type,content)=>({type,message:{role:type,content},cwd:'C:\\local-only'});
function mock() {
  const files=new Map();
  const gh={files,private:true,id:42,polls:0};
  let serial=0;
  gh.request=async (addr,opts)=>{
    const {hostname,pathname:p}=new URL(addr);
    assert.equal(opts.redirect,'error');
    if (hostname==='github.com') {
      assert.equal(opts.body.get('client_id'),publicId);
      if (p==='/login/device/code') return Response.json({user_code:'ABCD-1234',device_code:'secret-code',expires_in:900,interval:5});
      assert.equal(opts.body.get('device_code'),'secret-code');
      gh.polls++;
      return Response.json(gh.slow?{error:'slow_down'}:{access_token:'secret-token'});
    }
    assert.equal(hostname,'api.github.com');
    assert.equal(opts.headers.Authorization,'Bearer secret-token');
    if (gh.expired) return Response.json({},{status:401});
    if (p==='/user') return Response.json({id:gh.id,login:'tester'});
    if (p==='/repos/tester/clay-sync') return Response.json({name:'clay-sync',private:gh.private,visibility:gh.private?'private':'public',owner:{id:gh.id},id:555});
    assert.ok(p.startsWith('/repos/tester/clay-sync/contents/drive-v1/'+gh.id+'/'));
    const old=files.get(p);
    if (opts.method==='PUT') {
      const body=JSON.parse(opts.body);
      if (gh.conflict || body.sha!==old?.sha) return Response.json({},{status:409});
      const sha=(++serial).toString(16).padStart(40,'0');
      files.set(p,{type:'file',encoding:'base64',content:body.content,sha});
      return Response.json({content:{sha}});
    }
    if (old) return Response.json(old);
    const list=[...files.keys()].filter(k=>k.startsWith(p+'/')).map(k=>({type:'file',name:k.split('/').pop()}));
    return list.length?Response.json(list):Response.json({},{status:404});
  };
  return gh;
}
async function pc(t,gh,folder) {
  const home=await mkdtemp(join(tmpdir(),'clay-drive-test-'));
  const dir=join(home,'projects','local');
  await mkdir(dir,{recursive:true});
  let time=0;
  const drive=createDrive({request:gh.request,home,config:home,workspaces:async()=>[folder],projectName:()=> 'local',now:()=>time});
  const call=(action,fields={})=>drive.dispatch({action,...fields});
  const poll=(ms=5000)=>{ time+=ms;return call('poll'); };
  const login=async()=>{
    const state=await call('login',{publicId});
    assert.equal(state.userCode,'ABCD-1234');
    assert.doesNotMatch(JSON.stringify(state),/secret-/);
    return poll();
  };
  t.after(async()=>{await call('logout'); await rm(home,{recursive:true,force:true});});
  const link=()=>call('link',{folder,key:'demo'});
  const share=async()=>{
    const {marker}=await call('review',{key:'demo',id});
    assert.ok(marker);
    const result=await call('share',{key:'demo',id,confirmation:marker,follow:true});
    assert.equal(result.error,undefined);
  };
  return {call,login,poll,link,share,drive,folder,home,write:rows=>writeFile(join(dir,id+'.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n'))};
}
test('device flow validates ID, respects slow_down and cancellation',async t=>{
  const gh=mock(), a=await pc(t,gh,'local');
  assert.match((await a.call('login',{publicId:'ghp_invalid'})).error,/client ID/);
  await a.call('login',{publicId}); await a.poll(3000); assert.equal(gh.polls,0);
  gh.slow=true; assert.equal((await a.poll()).interval,10);
  await a.poll(); assert.equal(gh.polls,1);
  await a.call('logout'); await a.poll(60000); assert.equal(gh.polls,1);
  gh.slow=false; gh.private=false;
  assert.match((await a.login()).error,/private/);
  assert.ok(!(await a.call('status')).login);
});
test('different PCs share chats and model, not credentials or tool events',async t=>{
  const gh=mock(), a=await pc(t,gh,'C:\\office'), b=await pc(t,gh,'D:\\home\\renamed');
  await a.write([turn('user','Hello\n\n[Attached files]\n"secret.txt"'),turn('user',[{type:'tool_result',content:'private'}]),turn('assistant',[{type:'thinking',thinking:'private'},{type:'text',text:'World'}])]);
  assert.equal((await a.login()).login,'tester');
  assert.match((await a.call('link',{folder:'other',key:'demo'})).error,/unlinked/);
  await a.link(); await a.call('sync'); assert.equal(gh.files.size,0);
  await a.share(); assert.equal((await a.call('sync')).notice,'');
  await a.call('model',{model:'gpt-demo'});
  assert.equal((await b.login()).model,'gpt-demo');
  assert.ok((await b.call('list',{key:'demo'})).error);
  await b.link();
  assert.deepEqual((await b.call('list',{key:'demo'})).chats,[id]);
  assert.deepEqual((await b.call('chat',{key:'demo',id})).turns,[{role:'user',text:'Hello'},{role:'assistant',text:'World'}]);
  for (const f of gh.files.values()) assert.doesNotMatch(Buffer.from(f.content,'base64').toString(),/secret|private|office|local-only/);
  await a.call('model',{model:'gpt-changed'});
  assert.match((await b.call('model',{model:'gpt-stale'})).error,/Another PC/);
  assert.equal((await b.call('sync')).model,'gpt-changed');
  await a.call('logout'); gh.id=43;
  const other=await a.login(); assert.deepEqual(other.links,[]); assert.equal(other.model,undefined);
  assert.ok((await a.call('chat',{key:'demo',id})).error);
});
test('privacy change, conflicts, retry and token expiry',async t=>{
  const gh=mock(), a=await pc(t,gh,'E:\\project');
  await a.login(); await a.link(); await a.write([turn('user','sample')]); await a.share();
  gh.private=false; assert.match((await a.call('sync')).error,/private/); assert.equal(gh.files.size,0);
  gh.private=true; gh.conflict=true; assert.match((await a.call('sync')).error,/Another PC/);
  gh.conflict=false; await a.call('sync'); assert.equal(gh.files.size,1);
  const before=[...gh.files.values()][0].sha;
  await a.write([turn('user','edited')]); assert.match((await a.call('sync')).notice,/diverged/);
  assert.equal([...gh.files.values()][0].sha,before);
  gh.expired=true; assert.match((await a.call('sync')).error,/expired/); assert.equal((await a.call('status')).login,undefined);
});
const key='demo';
const remotePath=`/repos/tester/clay-sync/contents/drive-v1/42/demo/${id}.json`;
function seed(gh,doc) {
  gh.files.set(remotePath,{type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(doc)).toString('base64'),sha:'a'.repeat(40)});
}
async function openRemote(pc) {
  const chat=await pc.call('chat',{key,id});
  const result=await pc.call('continue',{key,id,revision:chat.revision});
  assert.ok(result.sessionId,result.error);
  return result.sessionId;
}
async function reply(pc,sessionId,question,answer) {
  const events=[];
  const run=pc.drive.sessions.begin(pc.folder,sessionId,question,{send:e=>events.push(e)});
  if (!run.localId) run.writer.setSessionId('aaaaaaaa-bbbb-4ccc-8ddd-000000000000');
  run.writer.send({kind:'session_created',sessionId:'private-id'});
  run.writer.send({kind:'permission_request',requestId:'req',toolName:'sample'});
  run.writer.send({kind:'text',role:'assistant',content:answer});
  assert.equal(events.length,2); assert.equal(events[0].sessionId,sessionId); assert.equal(events[0].kind,'permission_request');
  await pc.drive.finish(run,question,true);
  return run;
}
test('v1 handoff: B continues A, A continues B, matching session resumes, no replay',async t=>{
  const gh=mock(), a=await pc(t,gh,'A'), b=await pc(t,gh,'B');
  seed(gh,{version:1,turns:[{role:'user',text:'First',cwd:'private-path'},{role:'assistant',text:'original answer'}]});
  await a.login(); await a.link(); await b.login(); await b.link();
  const sid=await openRemote(b);
  assert.equal(b.drive.sessions.history('other',sid,10,0),undefined);
  assert.equal(b.drive.sessions.history('B',sid,10,0).messages.length,2);
  assert.throws(()=>b.drive.sessions.begin('A',sid,'hi',{}));
  const run=await reply(b,sid,'Next question','Second');
  assert.match(run.command,/original answer/); assert.doesNotMatch(run.command,/private-path/);
  await b.call('sync');
  const follow=await reply(b,sid,'Next again','Third');
  assert.ok(follow.localId); assert.equal(follow.command,'Next again');
  await b.call('sync');
  const onA=await openRemote(a);
  assert.equal(a.drive.sessions.history('A',onA,2,0).total,6);
  await reply(a,onA,'Back home','Fourth'); await a.call('sync');
  const doc=JSON.parse(Buffer.from(gh.files.get(remotePath).content,'base64'));
  assert.equal(doc.version,2); assert.ok(doc.parent); assert.equal(doc.turns.length,8);
  assert.equal(new Set(doc.turns.map(t=>t.id)).size,8);
  assert.doesNotMatch(JSON.stringify(doc),/permission_request|untrusted reference|private-path/);
  assert.equal((await b.call('chat',{key,id})).turns.at(-1).text,'Fourth');
  await b.call('logout'); assert.equal(b.drive.sessions.summaries('B').length,0);
});
test('concurrent continuation preserves both branches and resolves to a copy',async t=>{
  const gh=mock(), a=await pc(t,gh,'A'), b=await pc(t,gh,'B');
  seed(gh,{version:1,turns:[{role:'user',text:'First'}]});
  await a.login(); await a.link(); await b.login(); await b.link();
  const one=await openRemote(a),two=await openRemote(b);
  await reply(a,one,'left','L'); await reply(b,two,'right','R');
  await a.call('sync'); await b.call('sync');
  const diff=await b.call('inspect',{key,id});
  assert.equal(diff.conflict,true); assert.equal(diff.other.at(-1).text,'L'); assert.equal(diff.turns.at(-1).text,'R');
  await b.call('fork',{key,id,confirmation:diff.marker}); await b.call('sync');
  assert.equal(gh.files.size,2); assert.equal((await b.call('chat',{key,id})).turns.at(-1).text,'L');
});
test('pre-upload review binds exact text; warning holds later updates; jobs survive re-login',async t=>{
  const gh=mock(), a=await pc(t,gh,'A'); await a.login(); await a.link();
  await a.write([turn('user','old')]); const previous=await a.call('review',{key,id});
  await a.write([turn('user','new')]); assert.ok((await a.call('share',{key,id,confirmation:previous.marker})).error);
  await a.share(); gh.conflict=true; await a.call('sync'); await a.call('logout');
  gh.conflict=false; assert.equal((await a.login()).queued,1); await a.call('sync');
  const first=gh.files.get(remotePath).sha;
  await a.write([turn('user','new'),turn('assistant','password=sample-value')]);
  assert.match((await a.call('sync')).notice,/sensitive/);
  assert.equal(gh.files.get(remotePath).sha,first);
  await a.call('discard',{key,id}); await a.call('sync'); assert.equal(gh.files.get(remotePath).sha,first);
});
test('malformed remote thread and unknown revision cannot run',async t=>{
  const gh=mock(), a=await pc(t,gh,'A'); await a.login(); await a.link();
  seed(gh,{version:1,turns:[{role:'tool',text:'not allowed'}]});
  assert.ok((await a.call('chat',{key,id})).error);
  seed(gh,{version:1,turns:[{role:'user',text:'hello'}]});
  assert.ok((await a.call('continue',{key,id,revision:'stale'})).error);
  assert.equal(a.drive.sessions.opened.size,0);
});
test('exclude metadata and prevent rollback',()=>{
  assert.equal(plainTurn({...turn('user','internal'),isMeta:true}),undefined);
  assert.equal(plainTurn(turn('user','<system-reminder>hidden</system-reminder>')),undefined);
  const turns=[{role:'user',text:'hello'}];
  assert.equal(compareHistory(turns,[]),false); assert.equal(compareHistory([],turns),true);
});

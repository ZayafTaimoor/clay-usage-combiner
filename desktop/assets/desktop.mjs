import express from 'express';
import multer from 'multer';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import fs from 'node:fs/promises';
import { action, projectName, readiness, status, tools, workspaces } from './accounts.mjs';
import { storeChatFiles } from './chat-files.mjs';
import { createDrive } from './drive.mjs';
import { FALLBACK, createQuota, effortFor, isGpt, notice, watch } from './quota.mjs';
import { createUpdater } from './updater.mjs';
import { getSessions } from './projects.js';
import { claudeAdapter } from './providers/claude/adapter.js';
import { createNormalizedMessage } from './providers/types.js';
import { queryClaudeSDK, abortClaudeSDKSession, isClaudeSDKSessionActive, getActiveClaudeSDKSessions, resolveToolApproval, getPendingApprovalsForSession, reconnectSessionWriter } from './claude-sdk.js';

const {CLAY_SESSION:token, PORT:port} = process.env;
delete process.env.CLAY_SESSION;
if (!/^[a-f0-9]{64}$/.test(token) || !process.env.DATABASE_PATH || !process.env.ANTHROPIC_API_KEY) throw Error('Launch from Clay Desktop.');
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const dist = path.resolve(import.meta.dirname,'../dist');
const validId = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const route = fn => (req,res,next) => fn(req,res).catch(next);
const app = express();
app.disable('x-powered-by');
app.set('query parser','simple');
app.use((req,res,next) => {
  if (req.headers.host !== host || (req.headers.origin !== undefined && req.headers.origin !== origin) || (req.method !== 'GET' && req.headers.origin !== origin)) return res.sendStatus(403);
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
    'Content-Security-Policy':`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' ws://${host}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'`});
  next();
});
app.get('/health', (_,res) => res.json({status:'ok'}));
app.get(['/','/setup','/session/:id'],(_,res) => res.sendFile(path.join(dist,'index.html')));
app.use('/api',(req,res,next) => {
  if (req.headers.authorization !== 'Bearer '+token) return res.sendStatus(401);
  req.user = {id:1,username:'Clay'};
  next();
});
app.use(express.json({limit:'4kb'}));
let queries = 0;
const drive = createDrive({workspaces,projectName});
const quota = createQuota({file:path.join(path.dirname(process.env.DATABASE_PATH),'quota.json'),base:process.env.ANTHROPIC_BASE_URL,key:process.env.ANTHROPIC_API_KEY});
app.get('/api/quota',route(async (_,res) => res.json({limited:await quota.list(),fallback:FALLBACK})));
const updater = createUpdater({home:path.dirname(process.env.DATABASE_PATH)});
app.post('/api/update',route(async (req,res) => {
  const step = {status:async()=>updater.status(),check:updater.check,download:updater.download,install:updater.install}[req.body?.action];
  if (!step) return res.sendStatus(400);
  try { res.json(await step()); }
  catch (error) { res.json({...updater.status(),error:error.message}); }
}));
app.post('/api/drive',route(async (req,res) => {
  if (req.body?.action === 'readiness') {
    const state=await drive.dispatch({action:'status'});
    const link=state.links.find(l=>l.key===req.body.key);
    if (!link) return res.sendStatus(404);
    return res.json({...state,readiness:await readiness(link.folder)});
  }
  if (req.body?.action === 'browser') {
    await action({action:'help',provider:'github'},false);
    return res.json(await drive.dispatch({action:'status'}));
  }
  res.json(await drive.dispatch(req.body));
}));
app.get('/api/setup', route(async (_,res) => res.json(await status())));
app.post('/api/setup', route(async (req,res) => {
  const error = req.body.action !== 'open' ? await action(req.body,queries > 0) : undefined;
  res.json({...await status(),error});
}));
app.get('/api/auth/status',(_,res) => res.json({needsSetup:false,isAuthenticated:true}));
app.get('/api/auth/user',(req,res) => res.json({user:req.user}));
app.get('/api/user/onboarding-status',(_,res) => res.json({hasCompletedOnboarding:true}));
const project = async name => (await workspaces()).find(dir => projectName(dir) === name);
const limit = req => Math.max(1,Math.min(100,Number(req.query.limit) || 50));
const offset = req => Math.max(0,Number(req.query.offset) || 0);
async function sessionPage(dir,limit,offset) {
  const cloud=drive.sessions.summaries(dir);
  const local=await getSessions(projectName(dir),limit,Math.max(0,offset-cloud.length));
  const sessions=[...cloud.slice(offset),...local.sessions.filter(s=>drive.sessions.visible(s.id)===s.id)].slice(0,limit);
  const total=local.total+cloud.length;
  return {...local,sessions,total,offset,limit,hasMore:offset+limit<total};
}
async function projects() {
  return Promise.all((await workspaces()).map(async dir => {
    const name = projectName(dir);
    const {sessions,total,hasMore} = await sessionPage(dir,10,0);
    return {name,displayName:path.basename(dir),path:dir,fullPath:dir,sessions,sessionMeta:{total,hasMore},cursorSessions:[],codexSessions:[],geminiSessions:[]};
  }));
}
app.get('/api/projects',route(async (_,res) => res.json(await projects())));
app.get('/api/projects/:name/sessions',route(async (req,res) => {
  const dir=await project(req.params.name);
  if (!dir) return res.sendStatus(404);
  res.json(await sessionPage(dir,limit(req),offset(req)));
}));
app.get('/api/sessions/:id/messages',route(async (req,res) => {
  const name = req.query.projectName;
  const dir=await project(name);
  if (!validId(req.params.id) || !dir) return res.sendStatus(404);
  const history=drive.sessions.history(dir,req.params.id,limit(req),offset(req));
  res.json(history || await claudeAdapter.fetchHistory(req.params.id,{projectName:name,limit:limit(req),offset:offset(req)}));
}));
const upload = multer({dest:process.env.TEMP,limits:{fileSize:50*1024*1024,files:5,fields:0}}).array('files',5);
app.post('/api/projects/:name/files/upload', (req,res,next) => {
  if (req.query.attachment !== '1') return res.sendStatus(403);
  project(req.params.name).then(dir => {
    if (!dir) return res.sendStatus(404);
    upload(req,res,err => {
      if (err || !req.files?.length) return res.status(400).json({error:'Attach up to five files of 50 MB each.'});
      storeChatFiles(req,res,dir).catch(next);
    });
  }).catch(next);
});
app.use('/api',(_,res) => res.status(404).json({error:'Not available in Clay Desktop.'}));
app.get(/^\/(?:assets\/[\w.-]+\.(?:js|mjs|css|woff2?|ttf)|(?:icons\/)?[\w-]+\.(?:png|svg)|(?:setup|clay)\.css|(?:setup|connection)\.js)$/,express.static(dist,{index:false,redirect:false}));
app.use((err,req,res,next) => res.status(500).json({error:'Unable to complete the request. Check your workspace and reopen Clay.'}));
const server = app.listen(Number(port),'127.0.0.1');
const sockets = new WebSocketServer({server,maxPayload:1024*1024,perMessageDeflate:false,
  verifyClient:({req}) => req.url === '/ws' && req.headers.host === host && req.headers.origin === origin && req.headers['sec-websocket-protocol'] === 'clay.'+token});
sockets.on('connection', ws => {
  const writer = {ws,isWebSocketWriter:true,send(data){if(this.ws.readyState===1)this.ws.send(JSON.stringify(data));},updateWebSocket(socket){this.ws=socket;}};
  ws.on('error',() => ws.close());
  ws.on('message',async raw => {
    let id;
    try {
      const data = JSON.parse(raw);
      id = data.sessionId || data.options?.sessionId || null;
      if (id && !validId(id)) throw Error();
      const provider = 'claude';
      const localId=drive.sessions.local(id);
      switch (data.type) {
        case 'get-active-sessions': return writer.send({type:'active-sessions',sessions:{claude:getActiveClaudeSDKSessions().map(drive.sessions.visible),cursor:[],codex:[],gemini:[]}});
        case 'check-session-status': {
          const isProcessing = isClaudeSDKSessionActive(localId);
          if (isProcessing) reconnectSessionWriter(localId,ws);
          return writer.send({type:'session-status',sessionId:id,provider,isProcessing});
        }
        case 'get-pending-permissions': return writer.send({type:'pending-permissions-response',sessionId:id,data:getPendingApprovalsForSession(localId)});
        case 'claude-permission-response': return resolveToolApproval(data.requestId,{allow:data.allow === true,updatedInput:data.updatedInput,message:data.message});
        case 'abort-session': {
          const success = await abortClaudeSDKSession(localId);
          return writer.send(createNormalizedMessage({kind:'complete',aborted:true,success,sessionId:id,provider,exitCode:success?0:1}));
        }
        case 'claude-command': {
          queries++;
          try {
            const {cwd,permissionMode} = data.options;
            let {model} = data.options;
            const clay = data.options.clay && typeof data.options.clay === 'object' ? data.options.clay : {};
            const bypass = clay.bypass === true;
            const state = await status();
            const {cli,git} = tools();
            if (!cli || !git || !state.folders.includes(cwd) || !state.models.includes(model) || typeof data.command !== 'string' || !data.command.trim()) throw Error();
            const session=drive.sessions.opened.get(id);
            if (session) {
              if (session.link.folder!==cwd || session.link.jobs[session.doc.id]?.conflict) throw Error();
              if (session.localId) await fs.access(path.join(process.env.CLAUDE_CONFIG_DIR,'projects',projectName(cwd),session.localId+'.jsonl')).catch(()=>{session.localId=undefined;});
            } else if (id) await fs.access(path.join(process.env.CLAUDE_CONFIG_DIR,'projects',projectName(cwd),id+'.jsonl'));
            process.env.CLAUDE_CODE_GIT_BASH_PATH = git;
            process.env.CLAUDE_CLI_PATH = cli;
            const run=drive.sessions.begin(cwd,id,data.command,writer);
            if (session && !run) throw Error();
            const canFallback=state.models.includes(FALLBACK);
            const say=text=>sessionId=>createNormalizedMessage({kind:'text',role:'assistant',content:text,sessionId,provider});
            // Free availability check: exhausted GPT goes straight to the fallback, with a notice.
            let announce;
            if (isGpt(model) && canFallback) {
              const hit=await quota.probe(model);
              if (hit) { announce=say(notice(model,hit.resetsAt)); model=FALLBACK; }
            }
            const attempt=(m,command,sessionId,hold,message)=>{
              const level=effortFor(m,clay.effort);
              const watched=watch(run?.writer || writer,{hold,announce:message});
              const options={cwd,sessionId,bypass,
                model:isGpt(m)&&level?`${m}(${level})`:m,effort:isGpt(m)?undefined:level,
                permissionMode:bypass?'bypassPermissions':permissionMode==='plan'?'plan':'default'};
              return queryClaudeSDK(command,options,watched.writer).then(()=>true,()=>false).then(ok=>({ok,state:watched.state}));
            };
            let result=await attempt(model,run?.command || data.command,run?run.localId:id,isGpt(model)&&canFallback,announce);
            const hit=result.state.hit || result.state.late;
            if (hit && isGpt(model)) {
              await quota.record(model,hit.resetsAt);
              if (result.state.hit && !result.state.started && canFallback) {
                // Nothing ran yet, so retrying on the fallback cannot repeat any tool action.
                const sessionId=run?run.session.localId:(id || result.state.sessionId || undefined);
                const command=run&&!run.session.localId?run.command:data.command;
                result=await attempt(FALLBACK,command,sessionId,false,say(notice(model,hit.resetsAt)));
              } else if (canFallback) {
                const sid=drive.sessions.visible(result.state.sessionId || id);
                if (sid) writer.send(say(notice(model,hit.resetsAt,false))(sid));
              }
            }
            const success=result.ok;
            if (run) await drive.finish(run,data.command,success);
            drive.schedule();
            writer.send({type:'projects_updated',projects:await projects(),watchProvider:provider,timestamp:new Date().toISOString()});
          } finally { queries--; }
          break;
        }
        default: throw Error();
      }
    } catch {
      writer.send(createNormalizedMessage({kind:'error',content:'Request declined. Check Connections, project and model, then retry.',sessionId:validId(id)?id:null,provider:'claude'}));
    }
  });
});

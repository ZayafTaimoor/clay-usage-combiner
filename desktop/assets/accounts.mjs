import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs, statSync } from 'node:fs';
import path from 'node:path';

const env = process.env;
const home = process.cwd();
const runtime = path.dirname(process.execPath);
const accounts = path.join(home, 'Accounts');
const settings = path.join(home, 'workspaces.json');
const shell = path.join(env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const providers = ['claude', 'codex'];
const links = new Map([
  ['git', 'https://git-scm.com/download/win'],
  ['github', 'https://github.com/login/device'],
  ['claude', 'https://code.claude.com/docs/en/setup']
]);
let login, notice = '', choosing = false, changing = false;
const childEnv = { ...env };
for (const name of ['ANTHROPIC_API_KEY','ANTHROPIC_BASE_URL','CLAY_SESSION','DATABASE_PATH','CLAUDE_CONFIG_DIR']) delete childEnv[name];
const run = command => promisify(execFile)(shell, ['-NoProfile','-NonInteractive','-STA','-Command',command], { windowsHide:true, env:childEnv, timeout:180000 });
const exists = file => statSync(file, { throwIfNoEntry:false })?.isFile();

export function tools() {
  const git = [env.ProgramFiles, path.join(env.LOCALAPPDATA,'Programs')].map(dir => path.join(dir,'Git/bin/bash.exe')).find(exists);
  const cli = [path.join(env.CLAY_PROFILE,'.local/bin/claude.exe'), path.join(env.LOCALAPPDATA,'Microsoft/WinGet/Links/claude.exe'), path.join(env.LOCALAPPDATA,'Programs/ClaudeCode/claude.exe')].find(exists);
  return { git, cli };
}

function contains(parent, child) {
  const r = path.relative(parent,child);
  return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..\\');
}

async function folder(input) {
  if (typeof input !== 'string' || !/^[a-z]:\\/i.test(input)) return;
  const dir = await fs.realpath(input).catch(() => null);
  if (!dir || !/^[a-z]:\\./i.test(dir) || !(await fs.stat(dir)).isDirectory()) return;
  if ([home,runtime,env.LOCALAPPDATA,env.SystemRoot,env.ProgramFiles,env.APPDATA].some(p => contains(p,dir) || contains(dir,p))) return;
  if (contains(dir,env.CLAY_PROFILE) || /\\\.(ssh|aws|claude|codex|gnupg|git)(\\|$)/i.test(dir)) return;
  return dir;
}

export const projectName = dir => dir.replace(/[^a-zA-Z0-9]/g,'-');
const saved = JSON.parse(await fs.readFile(settings,'utf8').catch(e => { if (e.code === 'ENOENT') return '[]'; throw e; }));
export async function workspaces() {
  const valid = await Promise.all(saved.map(folder));
  return valid.filter((dir,i) => dir && dir === saved[i]);
}

async function credentials(provider) {
  const files = [];
  for (const item of await fs.readdir(accounts,{withFileTypes:true})) {
    if (!item.isFile() || !item.name.endsWith('.json')) continue;
    const file = path.join(accounts,item.name);
    const data = await fs.readFile(file,'utf8').then(JSON.parse).catch(() => null);
    if (data?.type === provider) files.push(file);
  }
  return files;
}

export async function status() {
  const {cli,git} = tools();
  const response = await fetch(env.ANTHROPIC_BASE_URL + '/v1/models', {headers:{Authorization:'Bearer '+env.ANTHROPIC_API_KEY}, signal:AbortSignal.timeout(4000), redirect:'error'});
  if (!response.ok) throw Error('Gateway unavailable');
  const ids = ((await response.json()).data ?? []).map(m => m.id).filter(id => typeof id === 'string' && /^(?:claude-|gpt-|o[134](?:-|$)|codex)[a-zA-Z0-9._-]*$/.test(id));
  const state = {git:!!git, cli:!!cli, folders:await workspaces(), pending:login?.provider, notice, models:[]};
  for (const provider of providers) {
    const signed = (await credentials(provider)).length > 0;
    const models = signed ? ids.filter(id => id.startsWith('claude-') === (provider === 'claude')) : [];
    state[provider] = {signed, count:models.length};
    state.models.push(...models);
  }
  return state;
}

function connect(provider) {
  const child = spawn(path.join(runtime,'cli-proxy-api.exe'), ['-config',path.join(home,'gateway.yaml'),`-${provider}-login`], {env:childEnv,windowsHide:true,stdio:'ignore'});
  notice = '';
  login = {provider,child};
  const timer = setTimeout(() => { if (login?.child === child) { child.kill(); notice = 'Sign-in timed out. Try again.'; } }, 180000);
  child.once('error', () => { notice = 'Cannot start sign-in. Repair Clay and try again.'; });
  child.once('close', async () => {
    clearTimeout(timer);
    const signed = await credentials(provider).catch(() => []);
    if (login?.child !== child) return;
    login = null;
    if (!signed.length && !notice) notice = 'Sign-in did not complete. Check your browser, account eligibility and local callback port, then retry.';
  });
}

export async function readiness(dir) {
  if (!(await workspaces()).includes(dir)) throw Error('Untrusted folder');
  const {git,cli}=tools();
  const result={git:!!git,cli:!!cli};
  if (!git) return result;
  const read=async arg=>{
    const {stdout}=await promisify(execFile)(path.join(path.dirname(git),'git.exe'),['-C',dir,'rev-parse',arg,'HEAD'],{windowsHide:true,timeout:4000,env:childEnv});
    return stdout.trim();
  };
  try { result.branch=await read('--abbrev-ref'); result.commit=await read('--verify'); } catch { /* Uninitialized or non-Git workspace. */ }
  return result;
}

export async function action({action,provider,dropped}, busy) {
  if (action === 'help' && links.has(provider)) { await run(`Start-Process '${links.get(provider)}'`); return; }
  if (action === 'pick' && !choosing) {
    choosing = true;
    try {
      const {stdout} = dropped ? {stdout:dropped} : await run(`[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $p=New-Object Windows.Forms.FolderBrowserDialog; $p.Description='Choose a trusted project for Clay'; if($p.ShowDialog() -eq 'OK'){[Console]::Write($p.SelectedPath)}`);
      if (!stdout) return;
      const dir = await folder(stdout);
      if (!dir || projectName(dir).length > 195) return 'Choose a local project folder, not a drive, profile, system or app directory.';
      if (saved.includes(dir)) return;
      if (saved.some(p => projectName(p).toLowerCase() === projectName(dir).toLowerCase())) return 'This folder shares a conversation directory with another project. Rename the folder first.';
      await fs.writeFile(settings+'.new', JSON.stringify([...saved,dir]));
      await fs.rename(settings+'.new',settings);
      saved.push(dir);
    } finally { choosing = false; }
    return;
  }
  if (action === 'cancel' && login) {
    login.child.kill(); notice = 'Sign-in cancelled. You can close the browser tab.';
    return;
  }
  if (!providers.includes(provider) || login || busy || changing) return 'Finish the current chat or sign-in first.';
  changing = true;
  try {
    const files = await credentials(provider);
    if (action === 'disconnect') {
      for (const file of files) await fs.unlink(file);
      notice = 'Disconnected from Clay. To revoke access completely, visit your provider’s account settings.';
    } else if (action === 'connect' && !files.length) connect(provider);
    else return 'Refresh and try again.';
  } finally { changing = false; }
}

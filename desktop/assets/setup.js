const root = document.querySelector('#root');
document.documentElement.classList.toggle('dark',matchMedia('(prefers-color-scheme:dark)').matches);
const ticket = location.hash.slice(1);
if (/^[a-f0-9]{64}$/.test(ticket)) {
  sessionStorage.setItem('auth-token', ticket);
  history.replaceState(null, '', '/');
}
const token = sessionStorage.getItem('auth-token');
const headers = {Authorization:`Bearer ${token}`, 'Content-Type':'application/json'};
import { installDrive } from '/assets/drive-ui.js';
const drive = installDrive(headers);
let timer, pending = false, opening = false, updater;
const updates = async () => (updater ||= (await import('/assets/updates.js')).installUpdates(headers));
const button = (text,action,provider='') => `<button data-action="${action}" data-provider="${provider}">${text}</button>`;
function accounts(state) {
  return [['claude','Claude'],['codex','GPT · ChatGPT / Codex']].map(([id,title]) => {
    const {signed,count} = state[id];
    const waiting = state.pending === id;
    const description = waiting ? 'Finish signing in in your browser…' : count ? `Signed in · ${count} ${count === 1 ? 'model' : 'models'} listed` : signed ? 'Signed in · no models listed yet' : 'Not connected';
    return `<section><div><strong>${title}</strong><p>${description}</p></div>${waiting ? button('Cancel','cancel',id) : signed ? button('Disconnect','disconnect',id) : button('Connect','connect',id)}</section>`;
  }).join('');
}
async function refresh(request, first=false) {
  if (pending || opening) return;
  pending = true;
  clearTimeout(timer);
  root.setAttribute('aria-busy','true');
  try {
    const result = await fetch('/api/setup',{headers, method:request?'POST':'GET',body:request && JSON.stringify(request),signal:AbortSignal.timeout(request?.action === 'pick'?185000:15000)});
    if (!result.ok) throw Error();
    const state = await result.json();
    const ready = state.cli && state.git && state.models.length && state.folders.length && !state.pending;
    if (ready && ((first && location.pathname !== '/setup') || request?.action === 'open')) {
      opening = true;
      if (location.pathname === '/setup') history.replaceState(null,'','/');
      const options = state.models.map(value => ({value,label:(value.startsWith('claude-')?'Claude · ':'GPT · ')+value}));
      window.clayModels = {OPTIONS:options,DEFAULT:options[0].value};
      window.clayModelOptions = options;
      localStorage.setItem('selected-provider','claude');
      if (!state.models.includes(localStorage.getItem('claude-model'))) localStorage.removeItem('claude-model');
      root.innerHTML = '';
      document.body.classList.remove('setup');
      const manage = document.createElement('a');
      manage.id = 'clay-manage'; manage.href = '/setup'; manage.textContent = 'Connections';
      document.body.append(manage);
      drive.attach(document.body,state);
      document.addEventListener('click',event => {
        const control = event.target.closest('button');
        if (!control || !(control.title === 'Create new project' || control.querySelector('.lucide-settings'))) return;
        event.preventDefault(); event.stopImmediatePropagation(); location.assign('/setup');
      },true);
      const style=document.createElement('link');
      style.rel='stylesheet'; style.href='/assets/workspace.css'; document.head.append(style);
      const {installWorkspace}=await import('/assets/workspace.js');
      installWorkspace(headers,state);
      const {installControls}=await import('/assets/controls.js');
      installControls(headers,state);
      updates();
      await import('/assets/clay.js');
      await import('/assets/clay-models.js');
      return;
    }
    document.body.classList.add('setup');
    root.innerHTML = `<main><header><b>Clay</b>${button('Check for updates','updates')}${button('Refresh','refresh')}</header><h1>Set up your workspace</h1>
      <p>Choose a trusted project and connect at least one account. Your browser handles sign-in.</p>
      <h2>On this PC</h2><article><section id="folder-drop"><div><strong>Project folders</strong><p id="folders"></p><p>Drop a local folder here or choose one to add it.</p></div>${button('Choose folder','pick')}</section>
      <section><div><strong>Claude Code & Git for Windows</strong><p>Required for both providers · ${state.cli?'Claude Code found':'Claude Code missing'} · ${state.git?'Git found':'Git missing'}</p></div><div>${!state.cli?button('Get Claude Code','help','claude'):''}${!state.git?button('Get Git','help','git'):''}</div></section></article>
      <h2>Connections</h2><article>${accounts(state)}</article>
      <p class="explain">Model listings don’t guarantee access. Provider limits and charges may apply. Coding tools run as you, not in a sandbox. Review requests before allowing changes.</p>
      <p id="message" role="status"></p><footer><small>Source: <code>source</code> · License: <code>runtime/ui/LICENSE</code> in the install folder.</small><button data-action="open" ${ready?'':'disabled'}>Open workspace</button></footer>
      <p class="explain">Clay includes a modified version of CloudCLI UI (https://github.com/siteboon/claudecodeui).<br>© 2025–2026 Siteboon AI B.V. and contributors. AGPL-3.0-or-later, without warranty.</p></main>`;
    drive.attach(root.querySelector('header'),state);
    const drop=root.querySelector('#folder-drop');
    drop.ondragover=event=>{ event.preventDefault(); drop.classList.add('dropping'); };
    drop.ondragleave=()=>drop.classList.remove('dropping');
    drop.ondrop=event=>{
      event.preventDefault(); drop.classList.remove('dropping');
      const data=event.dataTransfer;
      const candidate=data.files[0]?.path || data.getData('text/plain').trim().replace(/^"|"$/g,'');
      if (/^[a-z]:\\/i.test(candidate)) {
        if (confirm(`Trust and add this project folder?\n${candidate}`)) refresh({action:'pick',dropped:candidate});
      } else if (confirm('Windows hid the full path. Confirm the dropped folder in the folder picker.')) refresh({action:'pick'});
    };
    document.querySelector('#folders').textContent = state.folders.join('\n') || 'No folder selected';
    document.querySelector('#message').textContent = state.error || state.notice || '';
    if (state.pending || (state.claude.signed && !state.claude.count) || (state.codex.signed && !state.codex.count)) timer = setTimeout(() => refresh(),3000);
  } catch {
    opening = false;
    document.body.classList.add('setup');
    root.innerHTML = `<main><h1>Clay couldn’t connect</h1><p>Reopen Clay from the desktop shortcut. If the problem continues, check your connection and repair the installation.</p>${button('Retry','refresh')}</main>`;
  } finally { pending = false; root.removeAttribute('aria-busy'); }
}
root.addEventListener('click', event => {
  const item = event.target.closest('button[data-action]');
  if (!item || opening) return;
  const {action,provider} = item.dataset;
  if (action === 'updates') return updates().then(u => u.check(true));
  if (action === 'disconnect' && !confirm('Remove this provider’s saved sign-in from Clay on this PC?')) return;
  refresh(action === 'refresh' ? undefined : {action,provider});
});
refresh(undefined,true);

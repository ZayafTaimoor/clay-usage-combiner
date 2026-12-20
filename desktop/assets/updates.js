// "Update available" chip and dialog. The server checks signed GitHub releases (updater.mjs).
export function installUpdates(headers) {
  const call = async action => {
    const response = await fetch('/api/update', {method:'POST', headers, body:JSON.stringify({action}), signal:AbortSignal.timeout(action === 'download' ? 30 * 60 * 1000 : 30000)});
    if (!response.ok) throw Error('Clay could not reach its update service.');
    return response.json();
  };
  const style = document.createElement('style');
  style.textContent = `
    #clay-update{position:fixed;left:16px;bottom:16px;z-index:70;display:flex;gap:8px;align-items:center;padding:8px 12px;border-radius:12px;border:1px solid rgba(127,127,127,.35);background:hsl(var(--background,0 0% 100%));color:inherit;font:13px system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.2);animation:clay-update-in .35s ease-out}
    #clay-update button{border:1px solid rgba(127,127,127,.35);border-radius:8px;padding:4px 10px;background:rgba(127,127,127,.1);color:inherit;cursor:pointer}
    #clay-update button.primary{background:#d97757;border-color:#d97757;color:#fff}
    #clay-update pre{max-width:360px;max-height:160px;overflow:auto;white-space:pre-wrap;font:12px/1.4 system-ui,sans-serif;margin:6px 0 0}
    #clay-update[hidden]{display:none}
    @keyframes clay-update-in{from{opacity:0;transform:translateY(10px)}}
    @media (prefers-reduced-motion:reduce){#clay-update{animation:none}}`;
  document.head.append(style);
  const box = document.createElement('div');
  box.id = 'clay-update';
  box.setAttribute('role', 'status');
  box.hidden = true;
  document.body.append(box);
  let dismissed = sessionStorage.getItem('clay-update-dismissed');

  function show(html, actions = []) {
    box.innerHTML = `<div>${html}</div>`;
    for (const [label, fn, primary] of actions) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label; if (primary) b.className = 'primary';
      b.onclick = fn;
      box.append(b);
    }
    box.hidden = false;
  }
  const esc = text => String(text).replace(/[&<>"]/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;'})[c]);
  const close = () => { box.hidden = true; };

  async function run(action, busyText) {
    show(esc(busyText));
    const state = await call(action).catch(error => ({error:error.message}));
    render(state, true);
    return state;
  }

  function render(state, manual) {
    if (state.error) return show('Update: ' + esc(state.error), [['Close', close]]);
    if (state.installing) return show('Installing the update. Clay will close and reopen in a moment…');
    if (!state.available) return manual ? show(`Clay ${esc(state.current)} is up to date.`, [['Close', close]]) : close();
    if (!manual && dismissed === state.latest) return;
    if (state.ready) return show(`Clay ${esc(state.latest)} is ready to install.`, [['Restart to update', () => run('install', 'Starting the installer…'), true], ['Later', close]]);
    show(`<b>Clay ${esc(state.latest)} is available</b> (you have ${esc(state.current)}).${state.notes ? `<pre>${esc(state.notes)}</pre>` : ''}`,
      [['Download update', () => run('download', 'Downloading and verifying the update…'), true],
       ['Not now', () => { dismissed = state.latest; sessionStorage.setItem('clay-update-dismissed', state.latest); close(); }]]);
  }

  const check = async manual => {
    if (manual) show('Checking for updates…');
    const state = await call('check').catch(error => ({error:error.message}));
    if (state.error && !manual) return;
    render(state, manual);
  };
  window.clayCheckUpdates = () => check(true);
  setTimeout(() => check(false), 15000);
  setInterval(() => check(false), 6 * 60 * 60 * 1000);
  return {check};
}

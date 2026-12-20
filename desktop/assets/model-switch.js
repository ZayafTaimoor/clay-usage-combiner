// Model switch button for the chat composer.
// window.clayModelOptions is filled in by patch-clay.py from shared/modelConstants.js.
(() => {
  const KEY = 'claude-model';
  const options = (window.clayModelOptions || []).filter(o => o.value !== 'sonnet' && o.value !== 'opus');
  const isGpt = id => !String(id).startsWith('claude-') && id !== 'sonnet' && id !== 'opus';
  const family = id => (isGpt(id) ? 'gpt' : 'claude');
  const pick = (list, prefer) => prefer.find(id => list.some(o => o.value === id)) || list[0]?.value;
  const claude = options.filter(o => !isGpt(o.value));
  const gpt = options.filter(o => isGpt(o.value));
  const fallback = {
    claude: pick(claude, ['claude-opus-5-5', 'claude-sonnet-5-5']),
    gpt: pick(gpt, ['gpt-6-sol', 'gpt-6.3-astra', 'gpt-6.2-sol']),
  };

  function nice(id) {
    if (id === 'sonnet') return 'Sonnet';
    if (id === 'opus') return 'Opus';
    let m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
    if (m) return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}`;
    m = /^gpt-(.+)$/.exec(id);
    if (m) return 'GPT ' + m[1].split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
    return id;
  }

  // Filled in by Clay's quota check: model -> time its GPT limit resets.
  function limit(id) {
    const until = window.clayLimited?.[id];
    return until ? 'Limit reached · resets ' + new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  }

  const current = () => localStorage.getItem(KEY) || 'sonnet';
  const last = f => {
    const id = localStorage.getItem('clay-last-' + f);
    return family(id) === f && options.some(o => o.value === id) ? id : fallback[f];
  };

  function choose(id) {
    if (!id || id === current()) return close();
    const busy = [...document.querySelectorAll('button')].some(b => /^stop/i.test(b.getAttribute('aria-label') || b.title || b.textContent.trim()));
    if (busy && !confirm('A reply is still running. Switch models anyway? The page reloads, and the reply keeps going on the server.')) return;
    localStorage.setItem(KEY, id);
    localStorage.setItem('clay-last-' + family(id), id);
    localStorage.setItem('selected-provider', 'claude');
    window.claySaveModel?.(id);
    location.reload();
  }

  const root = document.createElement('div');
  root.id = 'clay-model-switch';
  root.innerHTML = `
    <button type="button" class="cms-quick"></button>
    <button type="button" class="cms-pill" aria-haspopup="true" aria-expanded="false"></button>
    <div class="cms-menu" role="menu" hidden></div>`;
  const quick = root.querySelector('.cms-quick');
  const pill = root.querySelector('.cms-pill');
  const menu = root.querySelector('.cms-menu');

  function render() {
    const id = current();
    const other = family(id) === 'gpt' ? 'claude' : 'gpt';
    pill.textContent = nice(id) + ' \u25be';
    pill.title = 'Model for your next message: ' + id;
    pill.dataset.family = family(id);
    quick.hidden = !fallback[other];
    quick.textContent = '\u21c4 Switch to ' + (other === 'gpt' ? 'GPT' : 'Claude');
    quick.title = 'Use ' + last(other) + ' from your next message on';
    quick.onclick = () => choose(last(other));
    const section = (name, list) => list.length
      ? `<div class="cms-head">${name}</div>` + list.map(o =>
          `<button type="button" role="menuitemradio" aria-checked="${o.value === id}" data-id="${o.value}">${nice(o.value)}<span>${limit(o.value) || o.value}</span></button>`).join('')
      : '';
    menu.innerHTML = section('Claude', claude) + section('GPT / Codex', gpt);
  }

  function close() {
    menu.hidden = true;
    pill.setAttribute('aria-expanded', 'false');
  }
  pill.onclick = () => {
    menu.hidden = !menu.hidden;
    pill.setAttribute('aria-expanded', String(!menu.hidden));
    menu.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: 'nearest' });
  };
  menu.onclick = e => choose(e.target.closest('[data-id]')?.dataset.id);
  document.addEventListener('click', e => { if (!root.contains(e.target)) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

  const style = document.createElement('style');
  style.textContent = `
    #clay-model-switch{position:relative;display:flex;gap:6px;justify-content:flex-end;align-items:center;max-width:56rem;margin:0 auto 6px;font:12px/1.2 system-ui,sans-serif;z-index:40}
    #clay-model-switch button{cursor:pointer}
    #clay-model-switch .cms-pill,#clay-model-switch .cms-quick{border:1px solid rgba(127,127,127,.35);border-radius:999px;padding:5px 11px;background:rgba(127,127,127,.10);color:inherit}
    #clay-model-switch .cms-pill:hover,#clay-model-switch .cms-quick:hover{background:rgba(127,127,127,.22)}
    #clay-model-switch .cms-pill[data-family=claude]{border-color:#d97757}
    #clay-model-switch .cms-pill[data-family=gpt]{border-color:#10a37f}
    #clay-model-switch .cms-menu{position:absolute;right:0;bottom:calc(100% + 6px);width:270px;max-height:60vh;overflow:auto;padding:6px;border-radius:12px;border:1px solid rgba(127,127,127,.35);background:var(--background,#1b1b1b);background:hsl(var(--background,0 0% 10%));color:inherit;box-shadow:0 10px 30px rgba(0,0,0,.35)}
    #clay-model-switch .cms-head{padding:6px 8px 3px;opacity:.6;font-weight:600;text-transform:uppercase;letter-spacing:.04em;font-size:10px}
    #clay-model-switch .cms-menu button{display:flex;justify-content:space-between;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:8px;background:none;color:inherit;text-align:left}
    #clay-model-switch .cms-menu button span{opacity:.5;font-size:10px}
    #clay-model-switch .cms-menu button:hover{background:rgba(127,127,127,.18)}
    #clay-model-switch .cms-menu button[aria-checked=true]{background:rgba(127,127,127,.28);font-weight:600}`;

  function mount() {
    const box = document.querySelector('.clay-composer');
    if (!box) return root.remove();
    if (root.parentElement !== box) {
      render();
      box.prepend(root);
    }
  }
  document.addEventListener('DOMContentLoaded', () => {
    document.head.append(style);
    new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
    mount();
  }, { once: true });
  window.addEventListener('storage', e => { if (e.key === KEY) render(); });
  window.addEventListener('clay-quota', render);
})();

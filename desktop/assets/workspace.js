// The installed sidebar passes its trusted project list and navigation callbacks,
// never a command sender. No background transcript fetches or automatic submits.
const prefix = 'clay.workspace.';
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const keyFor = (project, id) => `${project}:${id || 'new'}`;
const composer = '.clay-form textarea.chat-input-placeholder';
const secret = /(?:\b(?:bearer|authorization|password|passwd|secret|token|api[_-]?key)\b["']?\s*[:= ]|-----BEGIN [^\n]*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]+|[a-z0-9_+/=-]{40,})/i;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const date = value => {
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? time.toLocaleDateString(undefined, {month:'short',day:'numeric',year:'numeric'}) : '';
};
function element(tag, text, parent, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  parent?.append(node);
  return node;
}
function button(text, action, parent, cls) {
  const node = element('button',text,parent,cls);
  node.type = 'button';
  node.onclick = action;
  return node;
}
function label(node, text) {
  node.title = text;
  node.setAttribute('aria-label',text);
  return node;
}
function read(key) {
  try { return JSON.parse(localStorage.getItem(prefix + key)); } catch { return null; }
}
function store(key, value) {
  try {
    if (value == null) localStorage.removeItem(prefix + key);
    else localStorage.setItem(prefix + key, JSON.stringify(value));
    return true;
  } catch { return false; }
}

export function installWorkspace(headers, setup) {
  if (window.clayWorkspace) return;
  const root = document.documentElement, body = document.body;
  const folders = new Set(setup.folders);
  const prefs = {
    width: clamp(Number(read('width')) || 288,224,440),
    size: clamp(Number(read('size')) || 17,14,23),
    sans: read('sans') === true,
    restore: read('restore') !== false,
    remember: read('remember') === true,
    motion: read('motion') !== false,
    theme: read('theme') || localStorage.getItem('theme') || 'system'
  };
  let sidebar, bridge, first = true, panel, page, lastSync, signedIn, unread = false;
  const drafts = new Map(), history = [];
  const projects = () => (bridge?.projects || []).filter(p => folders.has(p.fullPath) && /^[\w-]+$/.test(p.name));
  const project = name => projects().find(p => p.name === name);
  const current = () => project(bridge?.selectedProject?.name);
  const active = () => bridge?.selectedSession;
  const metadata = (p,id) => read('chat.' + keyFor(p.name,id)) || {};
  const media = matchMedia('(prefers-color-scheme: dark)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const animate = (node, frames) => {
    if (prefs.motion && !reduced.matches) node?.animate(frames,{duration:180,easing:'ease-out'});
  };
  function applyAppearance() {
    const dark = prefs.theme === 'system' ? media.matches : prefs.theme === 'dark';
    root.classList.toggle('dark',dark);
    localStorage.setItem('theme',dark ? 'dark' : 'light');
    body.classList.toggle('cw-no-motion',!prefs.motion);
    body.classList.toggle('cw-sans',prefs.sans);
    body.style.setProperty('--cw-text',prefs.size + 'px');
    body.style.setProperty('--cw-width',prefs.width + 'px');
  }
  function preference(key, value) {
    prefs[key] = value;
    if (!store(key,value)) notify('Could not save this preference on this PC.');
    applyAppearance();
  }
  body.classList.add('clay-workspace');
  applyAppearance();
  media.addEventListener('change',() => { if (prefs.theme === 'system') applyAppearance(); });

  const toolbar = element('nav','',body,'cw-tools');
  toolbar.setAttribute('aria-label','Workspace');
  const switcher = label(button('Projects',() => browse('projects'),toolbar,'cw-project'),'Switch projects (Ctrl+Shift+P)');
  const commands = label(button('Commands',() => browse('commands'),toolbar,'cw-commands'),'Commands and search (Ctrl+K)');
  element('kbd','Ctrl K',commands);
  const activity = label(button('',showActivity,toolbar,'cw-activity'),'Activity');
  activity.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 6-2.5 6-2.5 8h17C20.5 15 18 15 18 9ZM10 20q2 2 4 0"/></svg>';
  const leaveFocus = button('Exit focus',toggleFocus,toolbar,'cw-exit');
  leaveFocus.hidden = true;
  const dialog = element('dialog','',body,'cw-dialog');
  dialog.setAttribute('aria-labelledby','cw-title');
  const header = element('header','',dialog);
  const back = button('Back',() => browse('commands'),header);
  const title = element('h2','',header);
  title.id = 'cw-title';
  button('Close',() => dialog.close(),header);
  const content = element('div','',dialog,'cw-body');
  const notice = element('p','',body,'cw-toast');
  notice.setAttribute('role','status');
  let hide;
  function notify(text, toast = true) {
    history.unshift({text,time:new Date().toLocaleTimeString()});
    if (history.length > 40) history.pop();
    if (dialog.open && panel === 'activity') showActivity();
    else {
      unread = true;
      activity.classList.add('cw-unread');
      label(activity,'Activity · New updates');
    }
    if (!toast) return;
    clearTimeout(hide);
    notice.textContent = text;
    hide = setTimeout(() => { notice.textContent = ''; },4000);
  }
  function showActivity() {
    if (!dialog.open || panel !== 'activity') open('activity','Activity');
    unread = false;
    activity.classList.remove('cw-unread');
    label(activity,'Activity');
    content.replaceChildren();
    element('p',window.clayChatReady?.() ? 'Chat connected' : 'Chat disconnected · Reconnecting…',content);
    if (!history.length) element('p','Reply, connection and Drive updates appear here until you close Clay.',content);
    for (const entry of history) {
      const row = element('div',entry.text,content,'cw-update');
      element('small',entry.time,row);
    }
  }
  window.addEventListener('clay-chat-state',({detail}) => {
    const message = {open:'Chat connected',close:'Chat disconnected · Reconnecting…',complete:'Reply complete',
      aborted:'Reply stopped',error:'Chat request failed',permission_request:'A tool is waiting for your review'}[detail.state];
    if (message) notify(message,false);
    if (detail.state === 'complete' && detail.id === active()?.id) requestAnimationFrame(() => {
      const replies = document.querySelectorAll('.chat-message.assistant');
      animate(replies[replies.length-1],[{opacity:.8},{opacity:1}]);
    });
  });
  window.addEventListener('clay-drive-status',({detail}) => {
    if (signedIn && detail.signedIn === false) {
      for (const key of drafts.keys()) if (key.startsWith('drive.')) drafts.delete(key);
      if (dialog.open) dialog.close();
    }
    signedIn = detail.signedIn;
    if (detail.error && !history[0]?.text.startsWith('Check Drive')) notify('Check Drive for a sync update.',false);
    if (detail.lastSync && lastSync !== undefined && detail.lastSync !== lastSync && !detail.error) {
      notify('Drive synced',false);
      animate(document.getElementById('drive-open'),[{transform:'scale(.96)'},{transform:'scale(1)'}]);
    }
    lastSync = detail.lastSync || null;
  });
  if (sessionStorage.getItem('clay-model-changed')) {
    sessionStorage.removeItem('clay-model-changed');
    notify('Model changed for your next message.');
  }
  function positionTools() {
    const controls = [...document.querySelectorAll('#drive-open,#clay-manage')];
    const left = Math.min(...controls.map(el => el.getBoundingClientRect().left),innerWidth);
    body.style.setProperty('--cw-right',Math.ceil(innerWidth - left + 8) + 'px');
  }
  const measure = new ResizeObserver(positionTools);
  for (const control of document.querySelectorAll('#drive-open,#clay-manage')) measure.observe(control);
  positionTools();
  window.addEventListener('resize',positionTools);

  // A modal stays outside the React tree: no composer remount or scroll reset.
  let returnTo;
  function open(name, heading) {
    page?.abort();
    page = new AbortController();
    panel = name;
    title.textContent = heading;
    back.hidden = name === 'commands';
    content.replaceChildren();
    content.onkeydown = null;
    if (!dialog.open) {
      returnTo = document.activeElement;
      dialog.showModal();
    }
    dialog.scrollTop = 0;
    return page.signal;
  }
  dialog.addEventListener('close',() => {
    if (dialog.open) return;
    page?.abort();
    content.replaceChildren();
    content.onkeydown = null;
    if (returnTo?.isConnected) returnTo.focus({preventScroll:true});
  });
  function finish(action) {
    dialog.close();
    returnTo = null;
    action();
  }
  function toggleFocus() {
    const enabled = body.classList.toggle('cw-focus');
    leaveFocus.hidden = !enabled;
    document.querySelector(composer)?.focus({preventScroll:true});
  }
  function canLeave(reload = false) {
    if (document.querySelector('.clay-form .clay-notice[role=status]')) {
      notify('Wait for attachments to finish uploading.');
      return false;
    }
    const files = !!document.querySelector('.clay-form .clay-chip');
    const temporary = reload && [...drafts.values()].some(item => !item.saved);
    if (!files && !temporary) return true;
    return confirm(`Leave this view? ${[files && 'Unsent attachments',temporary && 'Drafts held only in memory'].filter(Boolean).join(' and ')} will be lost.`);
  }
  function select(p, session) {
    const trusted = project(p.name);
    if (!trusted || trusted.fullPath !== p.fullPath || (session && !uuid.test(session.id))) return;
    if (!canLeave()) return;
    finish(() => {
      if (!session || current()?.name !== trusted.name) bridge.onNewSession(trusted);
      if (session) bridge.onSessionSelect({...session,__provider:'claude',__projectName:trusted.name});
    });
  }
  function actions() {
    const p = current(), s = active();
    const items = [
      ['Switch projects','Ctrl+Shift+P',() => browse('projects')],
      ['Search local chats','Titles, projects and tags',() => browse('chats')],
      ['Archived chats','Restore hidden conversations',() => browse('archive')],
      ['Appearance and drafts','Theme, reading and recovery',appearance],
      [leaveFocus.hidden ? 'Enter focus mode' : 'Exit focus mode','Ctrl+Shift+F',() => finish(toggleFocus)],
      ['Activity',unread ? 'New updates' : 'This window',showActivity],
      ['Workspace guide','Shortcuts and privacy',guide],
      ['Check for updates','Signed Clay releases on GitHub',() => finish(() => window.clayCheckUpdates?.())]
    ];
    if (p) items.unshift(['New chat',p.displayName,() => select(p)]);
    if (p && s && uuid.test(s.id) && !s.drive) {
      items.unshift(['Organize this chat','Rename, tag, pin or archive',() => edit(p,s)],
        ['Export this chat','Markdown or print to PDF',() => exportChat(p,s)]);
    }
    return items;
  }

  // Search summaries, not transcripts. Older pages live only in this modal.
  function browse(mode) {
    const signal = open(mode,{commands:'Commands',projects:'Switch projects',chats:'Local chats',archive:'Archived chats'}[mode]);
    const search = element('input','',content,'cw-search');
    search.type = 'search';
    search.placeholder = mode === 'commands' ? 'Find a command, project, chat or tag' : mode === 'projects' ? 'Search trusted folders' : 'Search by title, project or tag';
    label(search,search.placeholder);
    const list = element('div','',content,'cw-list');
    const hint = element('small','',content,'cw-hint');
    hint.setAttribute('role','status');
    const chats = new Map();
    const choices = projects();
    function add(p, sessions) {
      for (const s of sessions) {
        if (!uuid.test(s.id) || s.drive) continue;
        const meta = metadata(p,s.id);
        if (!!meta.archive !== (mode === 'archive')) continue;
        chats.set(keyFor(p.name,s.id),{p,s,meta});
      }
    }
    choices.forEach(p => add(p,p.sessions || []));
    let limit = 80, loading = false;
    function render() {
      const query = search.value.trim().toLowerCase().split(/\s+/);
      const matches = (...parts) => {
        const text = parts.join(' ').toLowerCase();
        return query.every(word => text.includes(word));
      };
      const rows = [];
      if (mode === 'commands') for (const item of actions()) if (matches(...item.slice(0,2))) rows.push(item);
      if (mode === 'projects' || mode === 'commands') for (const p of choices) {
        if (matches(p.fullPath,p.displayName)) rows.push([p.displayName,p.fullPath,() => select(p)]);
      }
      if (mode !== 'projects') {
        const sorted = [...chats.values()].sort((a,b) => Number(!!b.meta.pin) - Number(!!a.meta.pin) || Date.parse(b.s.lastActivity) - Date.parse(a.s.lastActivity));
        for (const {p,s,meta} of sorted) {
          const name = meta.title || s.summary || s.name || 'Untitled conversation';
          if (!matches(name,p.displayName,p.fullPath,meta.tags,meta.pin ? 'pinned' : '')) continue;
          const details = [meta.pin && 'Pinned',p.displayName,date(s.lastActivity),meta.tags].filter(Boolean).join(' · ');
          rows.push([name,details,meta.archive ? () => edit(p,s) : () => select(p,s),() => edit(p,s)]);
        }
      }
      list.replaceChildren();
      for (const [name,info,run,organize] of rows.slice(0,limit)) {
        const row = element('div','',list,'cw-row');
        const main = button('',run,row,'cw-choice');
        element('span',name,main);
        element('small',info,main);
        if (organize) label(button('•••',organize,row),'Organize ' + name);
      }
      if (rows.length > limit) button('Show more',() => { limit += 80; render(); },list,'cw-choice');
      if (!rows.length) element('p',loading ? 'Searching…' : 'No matches.',list);
    }
    search.oninput = () => { limit = 80; render(); list.scrollTop = 0; };
    search.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); list.querySelector('.cw-choice')?.click(); }
    };
    content.onkeydown = e => {
      if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
      const choices = [search,...list.querySelectorAll('.cw-choice')];
      const index = choices.indexOf(e.target);
      if (index < 0) return;
      e.preventDefault();
      choices[(index + (e.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length].focus();
    };
    search.focus({preventScroll:true});
    render();
    const older = choices.filter(p => p.sessionMeta?.hasMore);
    if (mode === 'projects' || !older.length) return;
    async function load() {
      loading = true;
      hint.textContent = 'Finding older chats…';
      try {
        for (const p of older) {
          let offset = p.sessions.length;
          for (;;) {
            const data = await get(`/api/projects/${encodeURIComponent(p.name)}/sessions?limit=100&offset=${offset}`,signal);
            if (signal.aborted) return;
            add(p,data.sessions);
            if (!data.hasMore) break;
            if (!data.sessions.length || offset > 10000) throw Error();
            offset += data.sessions.length;
          }
        }
        hint.textContent = '';
      } catch {
        if (signal.aborted) return;
        hint.textContent = 'Some older chats are unavailable. ';
        button('Retry',load,hint);
      }
      loading = false;
      if (!list.contains(document.activeElement)) render();
      else list.addEventListener('focusout',e => { if (!list.contains(e.relatedTarget)) render(); },{signal,once:true});
    }
    if (mode === 'commands') button('Include older chats',load,hint);
    else load();
  }
  async function get(url, signal) {
    const response = await fetch(url,{headers,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),redirect:'error'});
    if (!response.ok) throw Error();
    return response.json();
  }
  function edit(p,s) {
    if (s.drive || !uuid.test(s.id)) return;
    const meta = metadata(p,s.id);
    open('edit','Organize chat');
    element('p',`${p.displayName} · ${s.summary || 'Untitled conversation'}`,content,'cw-summary');
    function field(text, value, placeholder) {
      const input = element('input','',element('label',text,content,'cw-field'));
      input.maxLength = 100;
      input.value = value || '';
      input.placeholder = placeholder;
      input.autocomplete = 'off';
      return input;
    }
    const name = field('Local name',meta.title,'Use original title');
    const tags = field('Tags',meta.tags,'Design, research, follow-up');
    const pin = checkbox('Pin above other chats',meta.pin);
    const archive = checkbox('Archive · Hide from the sidebar without deleting',meta.archive);
    const message = element('p','Saved on this PC. Archive does not delete files or stop Drive sync.',content);
    message.setAttribute('role','status');
    const row = element('div','',content,'cw-actions');
    const save = button('Save changes',() => {
      const next = {title:name.value.trim(),tags:tags.value.split(',').map(t => t.trim()).filter(Boolean).join(', '),pin:pin.checked,archive:archive.checked};
      if (secret.test(next.title + ' ' + next.tags)) { message.textContent = 'Remove possible credentials before saving.'; return; }
      if (!store('chat.' + keyFor(p.name,s.id),Object.values(next).some(Boolean) ? next : null)) {
        message.textContent = 'Could not save on this PC. Check available storage.';
        return;
      }
      if (next.archive && read('last')?.id === s.id) store('last',null);
      decorate();
      dialog.close();
      notify(next.archive ? 'Chat archived. Restore it in Archived chats.' : meta.archive ? 'Chat restored.' : 'Chat updated on this PC.');
    },row,'cw-primary');
    for (const field of [name,tags]) field.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) save.click(); };
    button('Export…',() => exportChat(p,s),row);
    name.focus();
  }
  function checkbox(text, checked, change) {
    const line = element('label','',content,'cw-check');
    const input = element('input','',line);
    input.type = 'checkbox';
    input.checked = !!checked;
    element('span',text,line);
    if (change) input.onchange = () => change(input.checked);
    return input;
  }
  function appearance() {
    open('appearance','Appearance and drafts');
    function select(text, options, value, change) {
      const field = element('select','',element('label',text,content,'cw-field'));
      for (const [key,name] of options) element('option',name,field).value = key;
      field.value = String(value);
      field.onchange = () => change(field.value);
      return field;
    }
    const theme = select('Theme',[['system','Match this PC'],['light','Light'],['dark','Dark']],prefs.theme,value => preference('theme',value));
    select('Reading size',Array.from({length:10},(_,i) => [i+14,`${i+14} px`]),prefs.size,value => preference('size',Number(value)));
    checkbox('Use a sans serif reading font',prefs.sans,value => preference('sans',value));
    checkbox('Animate transitions when allowed by this PC',prefs.motion,value => preference('motion',value));
    checkbox('Reopen the last local chat on startup',prefs.restore,value => {
      preference('restore',value);
      if (!value) store('last',null);
      else rememberSelection();
    });
    checkbox('Keep local drafts after closing Clay',prefs.remember,value => {
      preference('remember',value);
      for (const [key,item] of drafts) saveDraft(key,item.text);
      if (!value) for (const key of Object.keys(localStorage)) if (key.startsWith(prefix + 'draft.')) localStorage.removeItem(key);
    });
    element('p','Drafts normally stay in memory per chat. With recovery enabled, unsent local text is stored on this PC, not sent to Drive. Turning it off removes saved drafts. Keep secrets out of drafts. Attachments and Drive drafts are never saved.',content);
    button('Reset sidebar width',() => resize(288,true),content);
    theme.focus();
  }
  function guide() {
    open('guide','Workspace guide');
    for (const [heading,description] of [
      ['Ctrl K · Search and commands','Use Up and Down to move, Enter to choose and Escape to close. Search local chat titles, folders or tags. Use the three dots beside a chat to organize or export it.'],
      ['Ctrl Shift P · Switch projects','Choose a folder approved in Connections. Switching opens its new-chat draft; it never sends text. Choose a conversation to continue it.'],
      ['Ctrl Shift F · Focus mode','Hide the sidebar while reading. Drag its edge to resize, or focus the edge and use the arrow keys. Double-click it to reset.'],
      ['Drafts and privacy','Drafts stay in this window unless you enable local recovery in Appearance. Drive and provider sign-ins are separate. Check the project, model and any requested tool permissions before continuing.']
    ]) {
      element('h3',heading,content);
      element('p',description,content);
    }
    button('Appearance and drafts',appearance,content,'cw-primary');
  }
  async function exportChat(p,s) {
    if (s.drive || !uuid.test(s.id) || !project(p.name)) return;
    const signal = open('export','Export chat');
    const name = metadata(p,s.id).title || s.summary || 'Untitled conversation';
    element('h3',name,content);
    const status = element('p','Gathering saved messages…',content);
    status.setAttribute('role','status');
    const pages = [];
    let length = 0, total;
    try {
      // The adapter pages backwards in raw events, not normalized turns.
      for (let offset = 0; ; offset += 100) {
        const data = await get(`/api/sessions/${s.id}/messages?projectName=${encodeURIComponent(p.name)}&limit=100&offset=${offset}`,signal);
        if (signal.aborted) return;
        if (total !== undefined && data.total !== total) throw Error();
        total = data.total;
        const text = data.messages.filter(m => m.kind === 'text' && ['user','assistant'].includes(m.role) && typeof m.content === 'string')
          .map(m => `## ${m.role === 'user' ? 'You' : 'Assistant'}\n\n${m.content}`).join('\n\n');
        if (text) pages.push(text);
        length += text.length;
        if (length > 5_000_000 || offset > 10000) throw Error();
        if (!data.hasMore) break;
      }
      if (!pages.length) { status.textContent = 'No saved text to export yet.'; return; }
    } catch {
      if (!signal.aborted) status.textContent = 'Could not export the full chat. Wait for replies to finish and try again, or choose a shorter chat.';
      return;
    }
    const markdown = `# ${name}\n\n${pages.reverse().join('\n\n')}\n`;
    status.textContent = 'Text only. Review for sensitive details before sharing. For PDF, choose Save as PDF in the print dialog if available.';
    const tools = element('div','',content,'cw-actions');
    button('Save Markdown',() => {
      const link = element('a');
      link.href = URL.createObjectURL(new Blob([markdown],{type:'text/markdown;charset=utf-8'}));
      link.download = `Clay-${s.id.slice(0,8)}.md`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href),30000);
    },tools,'cw-primary');
    if (typeof window.print === 'function') button('Print / PDF',() => {
      const print = element('pre',markdown,body,'cw-print');
      try { window.print(); } finally { print.remove(); }
    },tools);
    element('pre',markdown,content,'cw-preview');
  }

  function saveDraft(key, text) {
    const remote = key.startsWith('drive.');
    if (!text) {
      drafts.delete(key);
      if (!remote) store('draft.' + key,null);
      return;
    }
    const persist = prefs.remember && !remote && text.length <= 64000 && !secret.test(text);
    const saved = persist && store('draft.' + key,text);
    if (!remote && !saved) store('draft.' + key,null);
    if (!saved && !remote && prefs.remember && drafts.get(key)?.saved !== false) notify('This draft is held only in memory. Check its size, possible secrets or storage space.');
    drafts.set(key,{text,saved});
  }
  // Called in the controlled composer instead of upstream project-wide draft effects.
  // On navigation never copy the previous chat's text into the new key.
  function useDraft(React, name, id, text, setText, ref, drive) {
    const key = name && (drive ? 'drive.' : '') + keyFor(name,id);
    const owner = React.useRef({});
    React.useLayoutEffect(() => {
      if (owner.current.key !== key) {
        const stored = key && !drive && prefs.remember ? read('draft.' + key) : null;
        let next = drafts.get(key)?.text ?? (typeof stored === 'string' ? stored : '');
        // Old Clay drafts belonged to a project, not to a particular conversation.
        if (!next && name && !id && !drive) {
          const old = 'draft_input_' + name;
          next = localStorage.getItem(old) || '';
          if (next) {
            saveDraft(key,next);
            localStorage.removeItem(old);
          }
        }
        owner.current = {key,restoring:next !== text ? next : undefined};
        ref.current = next;
        if (next !== text) setText(next);
        return;
      }
      if (owner.current.restoring !== undefined && text !== owner.current.restoring) return;
      owner.current.restoring = undefined;
      if (key && (!drive || signedIn !== false)) saveDraft(key,text);
    },[key,text]);
  }
  function rememberSelection() {
    const p = current(), s = active();
    if (!prefs.restore || !p || s?.drive || (s && (!uuid.test(s.id) || metadata(p,s.id).archive))) return;
    store('last',{project:p.name,id:s?.id || null});
  }
  function bind(next) {
    const previous = keyFor(current()?.name,active()?.id);
    bridge = next;
    const p = current();
    switcher.textContent = p?.displayName || 'Projects';
    if (next.isLoading) return;
    if (first) {
      first = false;
      // Direct /session links, including Continue here, always win. Only open
      // sessions still present in the trusted local projects returned by Clay.
      const last = prefs.restore && location.pathname === '/' && read('last');
      const restored = last && project(last.project);
      if (restored) {
        const s = restored.sessions.find(s => s.id === last.id && !s.drive && !metadata(restored,s.id).archive);
        if (!last.id || s) {
          requestAnimationFrame(() => {
            if (location.pathname === '/' && !active() && !document.querySelector(composer)?.value) select(restored,s);
          });
          return;
        }
      }
    }
    if (previous !== keyFor(p?.name,active()?.id)) {
      rememberSelection();
      animate(document.querySelector('.clay-composer'),[{opacity:.7,transform:'translateY(4px)'},{opacity:1,transform:'none'}]);
    }
  }
  window.clayWorkspace = {bind,useDraft,canLeave};

  // Include rows React inserts after the user chooses Show more.
  function decorate() {
    if (!sidebar?.isConnected) return;
    for (const row of sidebar.querySelectorAll('[data-clay-session]')) {
      const {claySession:id,clayProject:name} = row.dataset;
      const p = project(name);
      if (!p || !uuid.test(id)) continue;
      const original = row.querySelector('button.w-full[title]');
      const s = p.sessions.find(s => s.id === id) || {id,summary:original?.title};
      if (s.drive || s.summary?.startsWith('Drive · ')) continue;
      const meta = metadata(p,id);
      row.classList.add('cw-local');
      row.classList.toggle('cw-pinned',!!meta.pin);
      row.classList.toggle('cw-archived',!!meta.archive);
      for (const name of row.querySelectorAll('.truncate')) {
        if (meta.title) name.dataset.alias = meta.title;
        else delete name.dataset.alias;
      }
      const subtitle = [meta.pin && 'Pinned',date(s.lastActivity),meta.tags].filter(Boolean).join(' · ');
      if (original) {
        original.setAttribute('aria-label',[meta.title || original.title,subtitle].filter(Boolean).join(' · '));
        original.dataset.details = subtitle;
      }
      let menu = row.querySelector('.cw-organize');
      if (!menu) menu = button('•••',null,row,'cw-organize');
      menu.onclick = e => { e.stopPropagation(); edit(p,s); };
      label(menu,'Organize ' + (meta.title || original?.title || 'chat'));
    }
  }
  const separator = label(element('div','',null,'cw-separator'),'Resize sidebar · Arrow keys or double-click to reset');
  separator.tabIndex = 0;
  separator.setAttribute('role','separator');
  separator.setAttribute('aria-orientation','vertical');
  separator.setAttribute('aria-valuemin','224');
  function resize(width, save) {
    const max = Math.max(224,Math.min(440,Math.floor(innerWidth * .4)));
    const size = clamp(Math.round(width),224,max);
    body.style.setProperty('--cw-width',size + 'px');
    separator.setAttribute('aria-valuenow',String(size));
    separator.setAttribute('aria-valuemax',String(max));
    if (save) preference('width',size);
  }
  separator.onpointerdown = e => {
    if (e.button !== 0) return;
    separator.setPointerCapture(e.pointerId);
    body.classList.add('cw-sizing');
  };
  separator.onpointermove = e => { if (separator.hasPointerCapture(e.pointerId)) resize(e.clientX,false); };
  separator.onlostpointercapture = () => {
    body.classList.remove('cw-sizing');
    resize(Number(separator.getAttribute('aria-valuenow')),true);
  };
  separator.ondblclick = () => resize(288,true);
  separator.onkeydown = e => {
    const value = Number(separator.getAttribute('aria-valuenow'));
    const width = {ArrowLeft:value-12,ArrowRight:value+12,Home:224,End:440,Enter:288}[e.key];
    if (width) { e.preventDefault(); resize(width,true); }
  };
  window.addEventListener('resize',() => resize(prefs.width,false));
  const rows = new MutationObserver(decorate);
  function mountSidebar() {
    if (sidebar?.isConnected) return;
    sidebar = document.querySelector('.nav-search-input')?.closest('.md\\:w-72');
    if (!sidebar) return;
    sidebar.classList.add('cw-sidebar');
    sidebar.append(separator);
    resize(prefs.width,false);
    rows.disconnect();
    rows.observe(sidebar,{childList:true,subtree:true});
    decorate();
  }
  new MutationObserver(mountSidebar).observe(document.getElementById('root'),{childList:true,subtree:true});
  mountSidebar();
  document.addEventListener('keydown',e => {
    if (e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey) || e.repeat || document.querySelector('dialog[open]')) return;
    const key = e.key.toLowerCase();
    const action = !e.shiftKey && key === 'k' ? () => browse('commands') : e.shiftKey && key === 'p' ? () => browse('projects') : e.shiftKey && key === 'f' ? toggleFocus : null;
    if (!action) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    action();
  },true);
}

// A separate dialog keeps the current chat and unsent draft mounted.
export function installDrive(headers) {
  const dialog = document.createElement('dialog');
  dialog.id='clay-drive';
  dialog.setAttribute('aria-labelledby','drive-title');
  dialog.innerHTML=`<header><h2 id="drive-title">Clay Drive</h2><button type="button" aria-label="Close Drive">Close</button></header>
    <p role="status"></p><div class="drive-body"></div>`;
  document.body.append(dialog);
  const content=dialog.querySelector('.drive-body');
  const status=dialog.querySelector('[role=status]');
  const trigger=document.createElement('button');
  trigger.id='drive-open';
  trigger.textContent='Drive';
  trigger.setAttribute('aria-haspopup','dialog');
  let state, setup, timer, working=false;
  const currentModel=()=>localStorage.getItem('claude-model') || setup.models[0];
  const api=async (action,fields={},keepalive=false)=>{
    const response=await fetch('/api/drive',{method:'POST',headers,body:JSON.stringify({action,...fields}),keepalive});
    if (!response.ok) throw Error();
    return response.json();
  };
  function indicator(data) {
    window.dispatchEvent(new CustomEvent('clay-drive-status',{detail:{signedIn:!!data.login,syncing:!!data.syncing,lastSync:data.lastSync,error:!!(data.error||data.notice)}}));
    trigger.textContent=data.notice?'Drive !':data.syncing?'Syncing…':data.queued?`Drive · ${data.queued}`:data.login?'Drive ✓':'Drive';
    trigger.dataset.synced=String(!!data.lastSync && !data.notice && !data.queued && !data.syncing);
  }
  function showStatus(data) {
    state=data;
    indicator(data);
    trigger.title=data.notice || (data.login?`GitHub · @${data.login}`:'Sign in with GitHub');
    status.textContent=data.error || data.notice || (data.syncing?'Saving chats…':data.lastSync?`Last synced ${new Date(data.lastSync).toLocaleString()}`:'');
  }
  function add(tag,text,parent=content) {
    const node=document.createElement(tag);
    node.textContent=text;
    parent.append(node);
    return node;
  }
  function button(label,fn,parent) {
    const b=add('button',label,parent);
    b.type='button';
    b.onclick=fn;
    return b;
  }
  function home() {
    content.replaceChildren();
    if (!state.login) {
      if (state.userCode) {
        add('p','Enter this code only at github.com/login/device. Confirm the app and account before approving.');
        add('code',state.userCode);
        button('Open GitHub in browser',()=>run('browser'));
        button('Cancel',()=>run('logout'));
        return;
      }
      add('h3','Take your chats to another PC');
      add('p','Use your own private GitHub repository named clay-sync. Initialize it with a README, then install the configured GitHub App only on that repository. Your provider sign-ins stay on this PC.');
      add('p','1. Authorize this PC.  2. Link the same project key on both PCs.  3. Choose individual chats to share. Signing in resumes previously approved uploads. Use separate Windows profiles on shared PCs.');
      button('Stay local',()=>dialog.close());
      let field;
      if (!state.configured) {
        add('h3','GitHub App client ID');
        add('p','Use only the public ID of a trusted app with Device Flow enabled. Never paste an access token or client secret here.');
        field=add('input','');
        field.setAttribute('aria-label','GitHub App public client ID');
        field.placeholder='Iv23… or Iv1.…';
        field.maxLength=64;
        field.value=localStorage.getItem('drive-public-client') || '';
      }
      button('Sign in with GitHub',async()=>{
        const publicId=field?.value.trim();
        if (field && !/^Iv(?:1[.]|23)[a-zA-Z0-9]{12,48}$/.test(publicId)) {
          status.textContent='Enter a GitHub App client ID beginning with Iv1. or Iv23.';
          return;
        }
        await run('login',{publicId});
        if (publicId && state.userCode) localStorage.setItem('drive-public-client',publicId);
      });
      return;
    }
    add('h3',`@${state.login} / clay-sync`);
    button('Sync now',()=>run('sync'));
    button('Sign out',()=>run('logout'));
    add('h3','Linked projects');
    add('p','Use the same project key on each PC, even when the local folders have different names.');
    if (state.queued) add('p',`${state.queued} pending changes. Use Sync now to retry or open the project queue to review.`);
    for (const {folder,key,queued,count} of state.links) {
      const row=add('div','');
      add('strong',key,row); add('p',folder,row);
      button(`Browse chats${count==null?'':` (${count})`}`,()=>run('list',{key}),row);
      button('Review local chats',()=>run('local',{key}),row);
      button(`Queue (${queued})`,()=>run('queue',{key}),row);
      button('Check workspace',()=>run('readiness',{key}),row);
      button('Unlink',()=>{if(confirm('Stop syncing this folder and discard pending uploads on this PC? Copies in GitHub history will remain.')) run('unlink',{folder});},row);
    }
    const folders=setup.folders.filter(f=>!state.links.some(l=>l.folder===f));
    if (folders.length) {
      const select=add('select','');
      select.setAttribute('aria-label','Local folder');
      for (const folder of folders) add('option',folder,select).value=folder;
      const input=add('input','');
      input.placeholder='Project key, e.g. design-notes';
      input.setAttribute('aria-label','Shared project key');
      input.maxLength=48;
      button('Link folder',()=>{
        const folder=select.value,key=input.value.trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(key)) { status.textContent='Start with a letter or number. Use only a–z, 0–9, - and _.'; return; }
        if (confirm(`Link ${folder} to @${state.login}/clay-sync under “${key}”? No existing chats will upload until you select them.`)) run('link',{folder,key});
      });
    }
    add('h3','Model preference');
    add('p',state.model?`Saved on GitHub: ${state.model}`:'No model preference saved yet.');
    if (currentModel()) button(`Save ${currentModel()}`,()=>run('model',{model:currentModel()}));
    if (state.model && state.model!==currentModel()) {
      if (setup.models.includes(state.model)) button('Use saved model',()=>{
        if (!document.body.classList.contains('setup') && !confirm('Reload the workspace to switch models? Save unsent drafts first.')) return;
        localStorage.setItem('claude-model',state.model);
        location.reload();
      });
      else add('p','Connect the matching provider to use this model.');
    }
  }
  const date=value=>value?new Date(value).toLocaleString():'Earlier version';
  function section(title,back=()=>run('status')) {
    content.replaceChildren();
    button('← Back',back); add('h3',title); dialog.scrollTop=0;
  }
  function browse(key) {
    const action=state.local?'local':state.queue?'queue':'list';
    const rows=state.rows || state.queue;
    section(`${key} · ${state.local?'On this PC':state.queue?'Upload queue':'On GitHub'}`);
    if (!rows.length) add('p',state.local?'No local chats.':state.queue?'Nothing queued.':'No synced chats yet. Review local chats on the original PC first.');
    const search=add('input',''); search.type='search'; search.placeholder='Search this page'; search.setAttribute('aria-label',search.placeholder);
    const results=add('div','');
    for (const row of rows) {
      const item=add('div','',results); item.className='drive-item';
      const next=state.local?'review':state.queue?'inspect':'chat';
      button(row.title,()=>run(next,{key,id:row.id}),item).disabled=!!row.disabled;
      add('p',row.hold || `${date(row.updated)}${row.count?` · ${row.count} messages`:''}${row.follow?' · auto-sync':''}`,item);
    }
    search.oninput=()=>{for(const item of results.children) item.hidden=!item.textContent.toLowerCase().includes(search.value.toLowerCase());};
    if (state.offset) button('Previous',()=>run(action,{key,offset:state.offset-10}));
    if (state.more) button('Next',()=>run(action,{key,offset:state.offset+10}));
  }
  function transcript(turns) {
    const list=add('div',''); list.className='drive-transcript';
    for (const turn of turns) {
      add('strong',turn.role==='user'?'You':'Assistant',list);
      add('pre',turn.text,list);
    }
  }
  function chat({key,id,revision}) {
    const fields={key,id};
    const back=state.review?'local':state.inspect?'queue':state.checkpoint?'history':'list';
    section(state.review?'Review before sharing':state.inspect?'Pending upload':state.checkpoint?'Saved checkpoint':key,()=>run(back,fields));
    if (state.warning || state.hold) add('p',state.hold || 'Possible sensitive data detected. Check the full text carefully.').className='drive-warning';
    if (state.note) add('p',`Handoff: ${state.note}`);
    if (state.other) { add('h3','GitHub version'); transcript(state.other); add('h3','This PC'); }
    transcript(state.turns);
    if (state.review) {
      add('p','Anyone with repository access can read this text and its Git history. Check for secrets, paths and code. The warning is not a guarantee.');
      const follow=add('input',''); follow.type='checkbox'; follow.id='drive-follow'; follow.checked=state.follow;
      add('label',' Automatically share future turns of this chat').htmlFor='drive-follow';
      add('br','');
      button('Share reviewed text',()=>{if(confirm('Commit this conversation to your private clay-sync repository?')) run('share',{...fields,confirmation:state.marker,follow:follow.checked});});
      if (state.follow) button('Stop sharing updates',()=>run('exclude',fields));
      return;
    }
    if (state.inspect) {
      button(state.conflict?'Keep both as separate chats':'Approve and retry',()=>run(state.conflict?'fork':'approve',{...fields,confirmation:state.marker}));
      button('Discard pending upload',()=>{if(confirm('Discard this pending upload and stop auto-sync for this chat?')) run('discard',fields);});
      return;
    }
    if (state.checkpoint) {
      button('Restore as a new chat',()=>run('restore',{...fields,revision})); return;
    }
    add('p',`Only text is carried over, not files or tool permissions. No action runs until you send a message. New replies sync to GitHub.${state.omitted?` ${state.omitted} earlier messages won’t fit in the model context.`:''}`);
    const ready=setup.cli && setup.git && setup.models.length && !setup.pending;
    button('Continue here',()=>run('continue',{...fields,revision:state.revision})).disabled=!ready;
    if (!ready) add('p','Connect a provider and install required tools before continuing.');
    button('Checkpoints',()=>run('history',fields));
    button('Copy text',async()=>{
      try { await navigator.clipboard.writeText(state.turns.map(t=>`${t.role}: ${t.text}`).join('\n\n')); status.textContent='Copied.'; }
      catch { status.textContent='Clipboard unavailable. Select the text to copy it.'; }
    });
    const note=add('textarea',''); note.placeholder='Handoff note · next steps for another PC'; note.maxLength=800; note.value=state.note || ''; note.setAttribute('aria-label','Handoff note');
    button('Save note to GitHub',()=>run('note',{...fields,note:note.value.trim(),revision:state.revision}));
  }
  function readiness(key) {
    section(`Workspace check · ${key}`);
    const {branch,commit,git,cli}=state.readiness;
    add('p',`Git ${git?'available':'missing'} · CLI ${cli?'available':'missing'} · ${setup.models.length} models available`);
    if (!commit) {add('p','No current Git commit. No files were changed.'); return;}
    add('pre',`${branch}\n${commit}`);
    add('p','Compare against the other PC. Branch and commit are not uploaded.');
    const expected=add('input',''); expected.placeholder='Expected branch or commit (7+ characters)'; expected.setAttribute('aria-label',expected.placeholder);
    button('Compare',()=>{const text=expected.value.trim(); status.textContent=text===branch || (text.length>=7 && commit.startsWith(text))?'Matches this PC.':'Different checkout. Check local edits before continuing.';});
  }
  async function run(action,fields={}) {
    if (working) return;
    working=true;
    clearTimeout(timer);
    content.inert=true;
    dialog.setAttribute('aria-busy','true');
    status.textContent=action==='sync'?'Syncing…':'Connecting…';
    try {
      const data=await api(action,fields);
      showStatus(data);
      if (data.sessionId) { location.assign('/session/'+data.sessionId); return; }
      if (action==='logout' && !document.body.classList.contains('setup')) { location.replace('/'); return; }
      if (!dialog.open) return;
      if (data.rows || data.queue) browse(fields.key);
      else if (data.turns) chat(fields);
      else if (data.readiness) readiness(fields.key);
      else if (data.history) {
        section('Recent checkpoints',()=>run('chat',fields));
        for (const item of data.history) button(date(item.date),()=>run('checkpoint',{...fields,revision:item.revision}));
        if (!data.history.length) add('p','No checkpoints available.');
      } else home();
      if (data.userCode && dialog.open) timer=setTimeout(()=>run('poll'),data.interval*1000+200);
      else if (data.syncing && dialog.open) timer=setTimeout(()=>run('status'),2000);
    } catch { status.textContent='Drive unavailable. Close and reopen to retry.'; }
    finally { working=false; content.inert=false; dialog.removeAttribute('aria-busy'); }
  }
  dialog.querySelector('header button').onclick=()=>dialog.close();
  dialog.onclose=()=>{clearTimeout(timer); content.replaceChildren(); trigger.focus();};
  setInterval(async()=>{
    if (working || document.hidden) return;
    try {
      const data=await api('status');
      if (working) return;
      if (state?.login && !data.login) {
        showStatus(data); content.replaceChildren();
        if (dialog.open) home();
        if (!document.body.classList.contains('setup')) location.replace('/');
      } else if (!dialog.open) showStatus(data);
      else indicator(data);
    } catch { trigger.textContent='Drive !'; }
  },8000);
  trigger.onclick=()=>{dialog.showModal(); run('status');};
  window.claySaveModel=model=>{
    if (state?.login) api('model',{model},true).catch(()=>{trigger.textContent='Drive !';});
  };
  window.addEventListener('storage',e=>{if(e.key==='claude-model' && e.newValue) window.claySaveModel(e.newValue);});
  return {attach(parent,options) {
    setup=options;
    parent.append(trigger);
    if (!dialog.open) api('status').then(data=>{if(!working && !dialog.open) showStatus(data);}).catch(()=>{});
  }};
}

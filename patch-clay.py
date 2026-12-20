import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
UI = ROOT / 'claude-ui/node_modules/@siteboon/claude-code-ui'
DIST = UI / 'dist'
ASSETS = ROOT / 'desktop/assets'
KEYS = ('err req cb item submit dropzone input trim form cmd draft deps chip chipEnd dropdown errs mouse chosen '
        'set proj select toggle cx count badge open models modelsEnd setModel tokenKey tasksTab shellIcon mobileTabs draftStore draftValue').split()
# Minified bindings of the npm 1.27.1 bundle and of the same tag rebuilt with audited dependencies.
RELEASE_BUILD = 'b1c16733193b8efaa4c56d25b5165780517adb877ba953c17bcb87df256d2237'
BUILDS = {
    '40433d6dfd88e3f0af4bdc7a68f59233f225ed0bbe41863ba50ffc239dbe1b85': dict(zip(KEYS, (
        'L Ne ye fe vt aN tt fe yr we ve l,c,r,o,Ae,u,d,g,v,E,a,n,me,N,e,m,I,k,M,T,_,Le,Q KJ n3 T j ge j '
        'nt je y O Me L WR v UE qE E Xh yte Yt v Wr S').split())),
    RELEASE_BUILD: dict(zip(KEYS, (
        'P Ee be he yt xN et he wr ve ye l,c,r,o,Ie,u,d,g,y,S,a,n,de,N,e,m,I,k,O,A,_,Me,Q hQ m3 A R fe R '
        'rt De v M Oe P rj y rN nN S pf Bte Xt y Vr E').split())),
}
names = {}


def bind(text):
    return re.sub('«(\\w+)»', lambda m: names[m[1]], text)


def once(text, old, new):
    old, new = bind(old), bind(new)
    if text.count(old) != 1:
        raise ValueError(f'Unexpected Clay UI build at {old[:65]!r}')
    return text.replace(old, new)


def span(text, start, end, replacement):
    start, end, replacement = bind(start), bind(end), bind(replacement)
    if text.count(start) != 1:
        raise ValueError(f'Unexpected Clay UI build at {start!r}')
    left = text.index(start)
    right = text.index(end, left)
    return text[:left] + replacement + text[right:]


def composer(js):
    js = once(js, '[Z,G]=b.useState([]),[q,W]=b.useState(new Map),[«err»,V]=b.useState(new Map)',
              'clay=useClayFiles(b,«req»,e?.name,t?.id,n),{files:Z,setFiles:G,busy:q,error:«err»}=clay')
    js = span(js, 'We=b.useCallback(«cb»=>{const le=«cb».filter(«item»=>{try{if(!«item»', ',«submit»=b.useCallback(async «cb»=>',
              'it=clay.paste,{getRootProps:pt,getInputProps:«input»,isDragActive:gt,open:mt}=«dropzone»({onDrop:clay.add,noClick:!0,noKeyboard:!0,disabled:q})')
    js = once(js, 'if(!le.trim()||d||!e)return;const «trim»=le.trim();if(«trim».startsWith("/"))',
              'if(!le.trim()||d||!e||q)return;const «trim»=le.trim();if(!Z.length&&«trim».startsWith("/"))')
    js = span(js, 'let ct=[];if(Z.length>0){const «form»=new FormData;', 'const xt=r||t?.id',
              'let ct=[];if(Z.length){const result=await clay.upload(«cmd»);if(!result||«draft».current!==le)return;«cmd»=result.command;ct=result.images;}')
    js = once(js, 'k({type:"user",content:le,images:ct,', 'k({type:"user",content:Z.length?le+"\\n"+Z.map(file=>file.name).join(", "):le,images:ct,')
    js = once(js, '[t,Z,«deps»]', '[t,Z,q,«deps»]')
    if js.count('G([]),W(new Map),V(new Map)') != 2:
        raise ValueError('Unexpected attachment reset hooks')
    js = js.replace('G([]),W(new Map),V(new Map)', 'G([]),clay.setError("")')
    js = span(js, 'const «chip»=({file:e,onRemove:t,uploadProgress:r,error:n})', ',«chipEnd»={};', 'const «chip»=ClayFileChip')
    js = once(js, '"form",{onSubmit:w,className:"relative mx-auto max-w-4xl"',
              '"form",{...W(),onSubmit:w,className:"clay-form relative mx-auto max-w-4xl"')
    js = once(js, '...W(),className:`relative overflow-hidden rounded-2xl', 'className:`clay-input relative overflow-hidden rounded-2xl')
    js = once(js, 'children:"Drop images here"', 'children:"Drop files here"')
    js = span(js, 'N.length>0&&s.jsx("div",{className:"mb-2 rounded-xl bg-muted/40 p-2"', '«dropdown»&&I.length>0&&',
              'N.length>0&&s.jsx("div",{className:"clay-files",children:N.map((file,index)=>s.jsx(«chip»,{react:b,jsx:s,file,remove:()=>k(index),busy:C},index))}),'
              '(C||«errs»)&&s.jsx("div",{className:"clay-notice",role:C?"status":"alert",children:C?"Uploading files…":«errs»}),')
    js = once(js, '"textarea",{ref:Q,value:re', '"textarea",{ref:Q,readOnly:C,value:re')
    js = once(js, 'onClick:V,className:"absolute left-2 top-1/2', 'onClick:V,disabled:C,className:"clay-add absolute left-2 top-1/2')
    js = once(js, 'title:U("input.attachImages")', 'title:U("input.attachFiles")')
    js = span(js, 'd:"M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2', '"})})}),s.jsx("div",{className:"absolute right-16', 'd:"M12 5v14M5 12h14')
    js = once(js, 'type:"submit",disabled:!re.trim()||a,onMouseDown:«mouse»', 'type:"submit","aria-label":"Send",disabled:!re.trim()||a||C,onMouseDown:«mouse»')
    js = once(js, 'd:"M12 19l9 2-9-18-9 18 9-2zm0 0v-8"', 'd:"M12 20V4m-7 7 7-7 7 7"')
    js = once(js, 'className:`flex-shrink-0 p-2 pb-2 sm:p-4 sm:pb-4 md:p-4 md:pb-6 ${ie}`',
              'className:`clay-composer flex-shrink-0 p-2 pb-2 sm:p-4 sm:pb-4 md:p-4 md:pb-6 ${ie}`')
    js = once(js, 'className:"w-full max-w-md",children:[s.jsxs("div",{className:"mb-8 text-center"',
              'className:"clay-welcome w-full max-w-md",children:[s.jsxs("div",{className:"mb-8 text-center"')
    js = once(js, 'const «chosen»=r===C.id;return s.jsxs("button",{onClick:()=>w(C.id),className:`',
              'const «chosen»=r===C.id;return s.jsxs("button",{onClick:()=>w(C.id),"aria-pressed":«chosen»,className:`')
    js = once(js, 'title:"Choose Your AI Assistant"', 'title:"What are we working on?"')
    return js


def projects(js):
    js = once(js, 'const «set»=new Set;return Ge.has(«proj»)||«set».add(«proj»),«set»',
              'const «set»=new Set(Ge);return «set».has(«proj»)?«set».delete(«proj»):«set».add(«proj»),«set»')
    js = once(js, 'Ge.add(t.name),Ge})},[r,t])', 'Ge.add(t.name),Ge})},[r?.id,t?.name])')
    js = once(js, 'ce=()=>{t?.name!==e.name&&«select»(e),«toggle»()};return s.jsxs("div",{className:«cx»("md:space-y-1"',
              'ce=()=>{t?.name!==e.name&&«select»(e),«toggle»()},folderName=e.displayName===e.fullPath?e.fullPath.split(/[\\\\/]/).filter(Boolean).pop()||e.displayName:e.displayName;return s.jsxs("div",{className:«cx»("clay-project md:space-y-1"')
    js = once(js, 'title:e.displayName,children:e.displayName}),s.jsxs("div",{className:"text-xs text-muted-foreground",children:[«count»,',
              'title:e.fullPath,children:folderName}),s.jsxs("div",{className:"clay-path text-xs text-muted-foreground",children:[«count»,')
    js = once(js, 'children:e.displayName}),f&&s.jsx(«badge»', 'children:folderName}),f&&s.jsx(«badge»')
    js = once(js, 'onClick:ce,children:[s.jsxs("div",{className:"flex min-w-0 flex-1 items-center gap-3"',
              'onClick:ce,"aria-expanded":n,title:e.fullPath,children:[s.jsxs("div",{className:"flex min-w-0 flex-1 items-center gap-3"')
    js = once(js, 'className:"ml-3 space-y-1 border-l border-border pl-3",children:[a?!w',
              'className:"clay-sessions ml-3 space-y-1 border-l border-border pl-3",children:[a?!w')
    js = once(js, 'onClick:()=>p(t,e.name),children:s.jsxs("div",{className:"flex w-full min-w-0 items-start gap-2"',
              'onClick:«open»,title:f.sessionName,"aria-current":g?"page":void 0,children:s.jsxs("div",{className:"flex w-full min-w-0 items-start gap-2"')
    return js


def server(source):
    branch = "if (req.query.attachment === '1') return storeChatFiles(req, res, projectRoot);"
    scope = "// Get project root\n            const projectRoot = await extractProjectDirectory(projectName).catch(() => null);"
    hook = "import { storeChatFiles } from './chat-files.mjs';"
    if hook not in source:
        source = once(source, "import os from 'os';", "import os from 'os';\n" + hook)
        source = once(source, 'await fs.mkdir(uploadDir, { recursive: true });\n                cb(null, uploadDir);',
                      'fs.mkdir(uploadDir, { recursive: true }).then(() => cb(null, uploadDir), cb);')
    if branch in source:
        source = once(source, '            ' + branch + '\n', '')
    prefix, handler = source.split('const uploadFilesHandler = async (req, res) => {')
    handler, suffix = handler.split("app.post('/api/projects/:projectName/files/upload'")
    patched = once(handler, scope, scope + '\n            ' + branch)
    source = once(source, handler, patched)
    if 'function clayLocalRequest(' not in source:
        source = once(source, "console.log('WebSocket connection attempt to:', info.req.url);", 'if (!clayLocalRequest(info.req, true)) return false;')
        source = once(source, "    console.log('[INFO] Client connected to:', url);", '')
        source = once(source, "app.use(cors({ exposedHeaders: ['X-Refreshed-Token'] }));", '''function clayLocalRequest(req, socket = false) {
    const host = req.headers.host;
    if (host !== `127.0.0.1:${SERVER_PORT}` && host !== `localhost:${SERVER_PORT}`) return false;
    return (!socket && req.headers.origin === undefined) || req.headers.origin === `http://${host}`;
}
app.use((req, res, next) => {
    if (!clayLocalRequest(req)) return res.sendStatus(403);
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Frame-Options', 'DENY');
    next();
});
app.all('/api/system/update', (req,res) => res.sendStatus(403));''')
        source = once(source, "const HOST = process.env.HOST || '0.0.0.0';", "const HOST = '127.0.0.1';")
        source = once(source, 'await queryClaudeSDK(data.command, data.options, writer);', '''await queryClaudeSDK(data.command, {
                    ...data.options,
                    toolsSettings: { disallowedTools: data.options?.toolsSettings?.disallowedTools || [] },
                    permissionMode: data.options?.permissionMode === 'plan' ? 'plan' : 'default'
                }, writer);''')
        source = re.sub(r"^ +console.log\('\[DEBUG\] \w+ message:', data.command .*?;\n", '', source, flags=re.M)
        source = once(source, 'rememberEntry: data.rememberEntry', 'rememberEntry: undefined')
    return source


def installed_chat(js):
    # React Router may still expose the previous session while navigating to a new chat.
    js = once(js, 'if(!(!e||i.length===0))for(const ', 'if(e&&location.pathname===`/session/${e}`&&i.length)for(const ')
    js = span(js, 'const «models»={OPTIONS:', ',«modelsEnd»={OPTIONS:', 'const «models»=window.clayModels')
    js = once(js, 'w=C=>{n(C),localStorage.setItem("selected-provider",C)', 'w=C=>{if(C!=="claude")return;n(C),localStorage.setItem("selected-provider",C)')
    # window.claySetModel lets Clay switch the live composer model (GPT quota fallback) without a reload.
    js = once(js, '«setModel»=C=>{r==="claude"?(o(C)', '«setModel»=window.claySetModel=C=>{if(!«models».OPTIONS.some(x=>x.value===C))return;r==="claude"?(o(C)')
    js = once(js, 'localStorage.setItem("claude-model",C)', 'localStorage.setItem("claude-model",C),window.dispatchEvent(new StorageEvent("storage",{key:"claude-model",newValue:C}))')
    js = once(js, 'status:()=>fetch("/api/auth/status")', 'status:()=>«req»("/api/auth/status")')
    for op in ('getItem','setItem','removeItem'):
        js = once(js, 'localStorage.'+op+'(«tokenKey»', 'sessionStorage.'+op+'(«tokenKey»')
    js = once(js, '«req»=(e,t={})=>{const r=localStorage.getItem("auth-token")', '«req»=(e,t={})=>{const r=sessionStorage.getItem("auth-token")')
    js = once(js, 'localStorage.setItem("auth-token",i)', 'sessionStorage.setItem("auth-token",i)')
    js = once(js, '/ws?token=${encodeURIComponent(e)}', '/ws')
    js = span(js, 'searchConversationsUrl:', ',createProject:', 'searchConversationsUrl:()=>null')
    mode = 'onClick:()=>c("conversations"),"aria-pressed":l==="conversations"'
    if js.count(mode) != 2:
        raise ValueError('Unexpected conversation search controls')
    js = js.replace(mode, 'hidden:true,disabled:true,style:{display:"none"}')
    js = span(js, 't=localStorage.getItem("auth-token");return t?`${e}//${window.location.host}/shell?', '}function ', 't=null;return t')
    js = span(js, 'const i=new URLSearchParams({path:e.trim(),githubUrl:t.trim()});', '},', 'throw Error("Choose a local project in Connections.")')
    if 'localStorage.getItem("auth-token")' in js or '?token=' in js:
        raise ValueError('Unexpected desktop token handling')
    js = span(js, ',{kind:"builtin",id:"shell",labelKey:"tabs.shell"', '],«tasksTab»=', '')
    js = span(js, ',{id:"shell",icon:«shellIcon»,label:"Shell"}', '],«mobileTabs»=o?', '')
    js = once(js, '["default","acceptEdits","bypassPermissions","plan"]', '["default","plan"]')
    js = js.replace('Claude Code UI','Clay').replace('Type / for commands, @ for files, or ask {{provider}} anything...', 'Message Clay…')
    return workspace_hooks(js)


def workspace_hooks(js):
    # Candidate 6 already has the original installed_chat hooks, but not these.
    sidebar = 'return{projects:i,selectedProject:l,selectedSession:u,activeTab:p,sidebarOpen:'
    js = once(js, sidebar, 'b.useLayoutEffect(()=>{window.clayWorkspace?.bind(V)},[V]);' + sidebar)
    js = once(js, 'className:"group relative",children:[f.isActive&&',
              'className:"group relative","data-clay-session":t.id,"data-clay-project":e.name,children:[f.isActive&&')
    js = once(js, 'typeof window<"u"&&e&&«draftStore».getItem(`draft_input_${e.name}`)||""', '""')
    js = once(js, ',«draftStore».removeItem(`draft_input_${e.name}`)', '')
    return span(js, 'b.useEffect(()=>{if(!e)return;const «cb»=«draftStore».getItem(`draft_input_${e.name}`)',
                'b.useEffect(()=>{if(!ce.current)return;ce.current.style.height=',
                'window.clayWorkspace.useDraft(b,e?.name,t?.id,«draftValue»,$,«draft»,t?.drive),')


def upgrade_chat(js):
    """Candidate 6's clay.js already has installed_chat; add the 0.3 hooks on top."""
    js = once(js, '«setModel»=C=>{if(!«models».OPTIONS.some(x=>x.value===C))return;',
              '«setModel»=window.claySetModel=C=>{if(!«models».OPTIONS.some(x=>x.value===C))return;')
    return workspace_hooks(js)


SDK_06 = '''  const { sessionId, cwd, model, permissionMode } = options;
  const sdkOptions = {
    cwd, model, pathToClaudeCodeExecutable: process.env.CLAUDE_CLI_PATH,
    permissionMode: permissionMode === 'plan' ? 'plan' : 'default',
    allowDangerouslySkipPermissions: false, settingSources: [],'''
SDK_03 = '''  const { sessionId, cwd, model, permissionMode, bypass, effort } = options;
  const skip = bypass === true && permissionMode === 'bypassPermissions';
  const sdkOptions = {
    cwd, model, pathToClaudeCodeExecutable: process.env.CLAUDE_CLI_PATH,
    permissionMode: skip ? 'bypassPermissions' : permissionMode === 'plan' ? 'plan' : 'default',
    allowDangerouslySkipPermissions: skip, settingSources: [],'''
SDK_EFFORT = "  if (sessionId) sdkOptions.resume = sessionId;\n"


def upgrade_sdk(src):
    """Candidate 6's claude-sdk.js already has installed_sdk; add bypass and effort."""
    src = once(src, SDK_06, SDK_03)
    return once(src, SDK_EFFORT, SDK_EFFORT + "  if (['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) sdkOptions.effort = effort;\n")


def installed_sdk(src):
    # desktop.mjs is the only caller; it sets bypass only for a chat whose user turned Bypass on.
    src = span(src, '  const { sessionId, cwd, toolsSettings, permissionMode } = options;', '  return sdkOptions;', '''  const { sessionId, cwd, model, permissionMode, bypass, effort } = options;
  const skip = bypass === true && permissionMode === 'bypassPermissions';
  const sdkOptions = {
    cwd, model, pathToClaudeCodeExecutable: process.env.CLAUDE_CLI_PATH,
    permissionMode: skip ? 'bypassPermissions' : permissionMode === 'plan' ? 'plan' : 'default',
    allowDangerouslySkipPermissions: skip, settingSources: [],
    allowedTools: [], disallowedTools: [], strictMcpConfig: true,
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    tools: { type: 'preset', preset: 'claude_code' }
  };
  if (sessionId) sdkOptions.resume = sessionId;
  if (['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) sdkOptions.effort = effort;
''')
    src = span(src, '    // Load MCP configuration', '    sdkOptions.hooks = {', '    const finalCommand = command;\n')
    src = span(src, '      const requiresInteraction = TOOLS_REQUIRING_INTERACTION.has(toolName);', '      const requestId = createRequestId();', '      const requiresInteraction = TOOLS_REQUIRING_INTERACTION.has(toolName);\n')
    src = span(src, '        if (decision.rememberEntry', "        return { behavior: 'allow', updatedInput: decision.", '')
    return src


def build(installed=False):
    if json.loads((UI / 'package.json').read_text(encoding='utf-8'))['version'] != '1.27.1':
        raise ValueError('Check Clay hooks against the updated Claude Code UI before staging.')
    bundle, = (DIST / 'assets').glob('index-*.js')
    build_id = fingerprint(bundle.read_text(encoding='utf-8'))
    if build_id not in BUILDS or len(BUILDS[build_id]) != len(KEYS):
        raise ValueError(f'Check Clay hooks against UI bundle {build_id}.')
    names.clear()
    names.update(BUILDS[build_id])
    js = projects(composer(bundle.read_text(encoding='utf-8')))
    source = (ASSETS / 'composer.mjs').read_text(encoding='utf-8')
    js = 'import {useFiles as useClayFiles, FileChip as ClayFileChip} from "./composer.mjs?v=' + digest(source) + '";\n' + js
    entry = DIST / 'index.html'
    api = UI / 'server/index.js'
    css = (ASSETS / 'clay.css').read_text(encoding='utf-8')
    connection = (ASSETS / 'connection.js').read_text(encoding='utf-8')
    models = re.search(r'CLAUDE_MODELS = \{.*?OPTIONS:\s*(\[.*?\])\s*,\s*\n?\s*DEFAULT', (UI / 'shared/modelConstants.js').read_text(encoding='utf-8'), re.S)
    switch = 'window.clayModelOptions=' + (models.group(1) if models else '[]') + ';\n' + (ASSETS / 'model-switch.js').read_text(encoding='utf-8')
    html = entry.read_text(encoding='utf-8')
    html, count = re.subn(r'    <script type="module" crossorigin src="/assets/(?:index-[\w-]+\.js|clay\.js\?v=[a-f0-9]+)"></script>',
                           f'    <script type="module" crossorigin src="/assets/clay.js?v={digest(js)}"></script>', html)
    if count != 1:
        raise ValueError('Unknown UI entry point')
    html = re.sub(r'    <(?:link rel="stylesheet" href="/clay.css\?v=\w+">|script src="/(?:connection|model-switch).js\?v=\w+"></script>)\n', '', html)
    html = once(html, '  </head>', f'    <link rel="stylesheet" href="/clay.css?v={digest(css)}">\n    <script src="/connection.js?v={digest(connection)}"></script>\n    <script src="/model-switch.js?v={digest(switch)}"></script>\n  </head>')
    outputs = {DIST / 'assets/composer.mjs': source, DIST / 'assets/clay.js': js,
               DIST / 'clay.css': css, DIST / 'connection.js': connection, DIST / 'model-switch.js': switch,
               UI / 'server/chat-files.mjs': (ASSETS / 'chat-files.mjs').read_text(encoding='utf-8'),
               api: server(api.read_text(encoding='utf-8')), entry: html}
    if installed:
        sdk = UI / 'server/claude-sdk.js'
        outputs[sdk] = installed_sdk(sdk.read_text(encoding='utf-8'))
        del outputs[DIST / 'model-switch.js']
        html = once(html, f'    <script src="/model-switch.js?v={digest(switch)}"></script>\n', '')
        html = once(html, 'CloudCLI UI', 'Clay')
        html = span(html, '    <!-- PWA Manifest -->', '    <!-- Theme Color -->', '')
        html = span(html, '    <!-- Service Worker Registration -->', '  </body>', '')
        html = span(html, '    <script type="module" crossorigin src="/assets/clay.js?', '    <link rel="modulepreload"', '    <script type="module" src="/setup.js"></script>\n    <link rel="stylesheet" href="/setup.css">\n')
        outputs.update(desktop_assets(UI, installed_chat(js), html))
    check_scripts(outputs)
    write_outputs(outputs)


def desktop_assets(ui, js, html):
    """Apply exactly the same desktop-only restrictions to preview and release assets."""
    dist = ui / 'dist'
    def read(name):
        return (ASSETS / name).read_text(encoding='utf-8')

    composer_js = once(read('composer.mjs'), "provider === 'claude' && isImage(file)", 'false')
    connection = once(read('connection.js'), '      super(...args);', '''      const target = new URL(args[0], location.href);
      if (target.host !== location.host || target.pathname !== '/ws') throw Error('Unsupported connection');
      super(target.href, 'clay.' + sessionStorage.getItem('auth-token'));''')
    switch = once(once(once(read('model-switch.js'),
        "localStorage.getItem(KEY) || 'sonnet'", 'localStorage.getItem(KEY) || window.clayModels.DEFAULT'),
        "  document.addEventListener('DOMContentLoaded', () => {", '  (() => {'),
        '  }, { once: true });\n  window', '  })();\n  window')
    css = read('clay.css')
    def version(text, url, content):
        previous, = re.findall(re.escape(url) + r'\?v=[a-f0-9]+', text)
        return once(text, previous, url + '?v=' + digest(content))

    js = version(js, './composer.mjs', composer_js)
    html = version(version(html, '/connection.js', connection), '/clay.css', css)
    outputs = {dist / 'assets/clay.js': js, dist / 'assets/composer.mjs': composer_js,
               dist / 'assets/clay-models.js': switch, dist / 'connection.js': connection,
               dist / 'clay.css': css, dist / 'index.html': html}
    for name in ('setup.js', 'setup.css'):
        outputs[dist / name] = read(name)
    for name in ('drive-ui.js', 'workspace.js', 'workspace.css', 'controls.js', 'updates.js'):
        outputs[dist / 'assets' / name] = read(name)
    for name in ('accounts.mjs', 'desktop.mjs', 'drive.mjs', 'threads.mjs', 'chat-files.mjs', 'quota.mjs', 'updater.mjs'):
        outputs[ui / 'server' / name] = read(name)
    return outputs


def check_scripts(outputs):
    for path, text in outputs.items():
        if path.suffix in ('.js', '.mjs'):
            subprocess.run(['node', '--input-type=module', '--check'], input=text.encode(), check=True)


def write_outputs(outputs):
    for path, text in outputs.items():
        if not path.exists() or path.read_text(encoding='utf-8') != text:
            path.write_text(text, encoding='utf-8', newline='\n')


def fingerprint(js):
    # Ignores patch-claude-ui-models.py's model menu and the CRLF it writes on Windows.
    js = re.sub(r'OPTIONS:\[.*?\],DEFAULT:"sonnet"', 'OPTIONS:[],DEFAULT:"sonnet"', js.replace('\r\n', '\n'), count=1, flags=re.S)
    return hashlib.sha256(js.encode()).hexdigest()


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


if __name__ == '__main__':
    build()

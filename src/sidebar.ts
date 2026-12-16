import * as vscode from 'vscode';
import { state } from './state';
import { git } from './pr';
import { instructionsSummary } from './instructions';
import { log } from './tracker';
import { incomingCount } from './branch';

const FETCH_EVERY_MS = 2 * 60 * 1000;

const ALLOWED = new Set([
  'adoPbi.setToken', 'adoPbi.setOrganization', 'adoPbi.getPbi', 'adoPbi.createTasks',
  'adoPbi.trackPbi', 'adoPbi.codeWithCopilot', 'adoPbi.branchPr', 'adoPbi.resetPbi', 'adoPbi.syncBranch', 'adoPbi.verifyBranch', 'adoPbi.pullBase',
  'adoPbi.selectInstructions', 'adoPbi.chooseInstructionsFolder'
]);

async function fileStats(cwd: string) {
  try {
    const status = await git(cwd, ['status', '--porcelain'], true);
    const changed = status ? status.split('\n').length : 0;
    const numstat = await git(cwd, ['diff', '--numstat', 'HEAD'], true).catch(() => '');
    let added = 0, deleted = 0;
    for (const line of numstat.split('\n')) {
      const [a, d] = line.split('\t');
      added += Number(a) || 0;
      deleted += Number(d) || 0;
    }
    return { changed, added, deleted };
  } catch {
    return null;
  }
}

export class SidebarProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private timer?: ReturnType<typeof setInterval>;
  private lastFetch = 0;

  private async upstream(cwd: string) {
    const p = state.pbi;
    if (!p?.branch || !p.baseBranch) return null;
    if (Date.now() - this.lastFetch > FETCH_EVERY_MS) {
      this.lastFetch = Date.now();
      await git(cwd, ['fetch', 'origin', p.baseBranch, '--quiet'], true).catch(() => undefined);
    }
    const incoming = await incomingCount(cwd, p.branch, p.baseBranch);
    return incoming === undefined ? null : { base: p.baseBranch, incoming };
  }

  constructor(private hasToken: () => Promise<boolean>, private getOrg: () => string | undefined) {}

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = html();
    view.webview.onDidReceiveMessage(m => {
      if (m.type === 'ready') this.refresh();
      else if (m.type === 'run' && ALLOWED.has(m.command)) vscode.commands.executeCommand(m.command);
      else if (m.type === 'open' && typeof m.url === 'string' && m.url.startsWith('https://dev.azure.com/')) {
        vscode.env.openExternal(vscode.Uri.parse(m.url));
      }
    });
    const onVisibility = () => {
      clearInterval(this.timer);
      this.timer = undefined;
      if (!view.visible) return;
      this.timer = setInterval(() => this.refresh(), 15000);
      this.refresh();
    };
    view.onDidChangeVisibility(onVisibility);
    view.onDidDispose(() => { clearInterval(this.timer); this.view = undefined; });
    onVisibility();
  }

  async refresh() {
    if (!this.view?.visible) return;
    const folder = vscode.workspace.workspaceFolders?.[0];
    try {
      const [tokenSet, files, upstream] = await Promise.all([
        this.hasToken(),
        folder ? fileStats(folder.uri.fsPath) : null,
        folder ? this.upstream(folder.uri.fsPath) : null]);
      const org = this.getOrg();
      this.view?.webview.postMessage({ type: 'state', tokenSet, orgSet: !!org, org, pbi: state.pbi ?? null, files, upstream, rules: instructionsSummary() });
    } catch (e: any) {
      log.appendLine(`Sidebar refresh failed: ${e?.stack ?? e}`);
    }
  }
}

function html() {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
 body{font-family:var(--vscode-font-family);font-size:13px;padding:8px 4px;color:var(--vscode-foreground)}
 .step{display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:6px 8px;margin-bottom:4px;font:inherit;cursor:pointer;
  border:1px solid var(--vscode-panel-border);border-radius:4px;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
 .step:hover:not(:disabled){background:var(--vscode-button-secondaryHoverBackground)}
 .step:disabled{cursor:default;opacity:.55}
 .step.done{border-color:var(--vscode-testing-iconPassed,#3fb950);opacity:1}
 .step.opt:not(.done){border-style:dashed}
 .num{display:inline-flex;align-items:center;justify-content:center;flex:none;width:20px;height:20px;border-radius:50%;font-size:11px;
  background:var(--vscode-badge-background);color:var(--vscode-badge-foreground)}
 .step.done .num{background:var(--vscode-testing-iconPassed,#3fb950);color:#fff}
 .sub{display:block;font-size:11px;opacity:.7;word-break:break-word}
 h3{margin:16px 0 6px;font-size:11px;text-transform:uppercase;letter-spacing:.5px;opacity:.8}
 .grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
 .kpi{padding:6px 8px;border-radius:4px;background:rgba(128,128,128,.12)}
 .v{font-size:15px;font-weight:bold} .l{font-size:11px;opacity:.7}
 .add{color:var(--vscode-gitDecoration-addedResourceForeground,#3fb950)}
 .del{color:var(--vscode-gitDecoration-deletedResourceForeground,#f85149)}
 .note{font-size:11px;opacity:.6;margin-top:6px}
 .rules{padding:6px 8px;margin-bottom:4px;border:1px dashed var(--vscode-panel-border);border-radius:4px}
 .rules.done{border-style:solid;border-color:var(--vscode-testing-iconPassed,#3fb950)}
 .rules.done .num{background:var(--vscode-testing-iconPassed,#3fb950);color:#fff}
 .rhead{display:flex;align-items:center;gap:8px}
 .rules .sub,.links{margin-left:28px;font-size:11px}
 .steplinks{margin:-2px 0 6px 36px}
 .steprow{display:flex;gap:4px;align-items:stretch;margin-bottom:4px}
 .steprow .step{margin-bottom:0;flex:1}
 .syncbtn{flex:none;width:32px;font-size:16px;cursor:pointer;border-radius:4px;border:1px solid var(--vscode-panel-border);
  background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
 .syncbtn:hover:not(:disabled){background:var(--vscode-button-secondaryHoverBackground)}
 .syncbtn:disabled{opacity:.55;cursor:default}
 .syncbtn.behind{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-color:transparent}
 .incoming{display:block;font-size:11px;font-weight:bold;color:var(--vscode-editorWarning-foreground)}
 .uptodate{display:block;font-size:11px;color:var(--vscode-testing-iconPassed,#3fb950)}
 .sec{margin:12px 0 4px;font-size:11px;font-weight:bold;text-transform:uppercase;letter-spacing:.5px;opacity:.75}
 .sec:first-child{margin-top:0}
 a{color:var(--vscode-textLink-foreground);cursor:pointer}
</style></head><body>
<div id="steps"></div>
<h3>PBI KPIs</h3>
<div id="current" class="sub" style="margin-bottom:6px">No PBI selected</div>
<div class="grid">
 <div class="kpi"><div class="v" id="files">-</div><div class="l">Files changed</div></div>
 <div class="kpi"><div class="v" id="lines">-</div><div class="l">Lines changed</div></div>
 <div class="kpi"><div class="v" id="tokens">-</div><div class="l">Copilot tokens*</div></div>
 <div class="kpi"><div class="v" id="tasks">-</div><div class="l">ADO tasks</div></div>
</div>
<div class="note">* Tokens used by task and plan generation. Agent chat in step 7 isn't counted. Files and lines are uncommitted changes.</div>
<script>
 const vscode = acquireVsCodeApi();
 const STEPS = [
  { n: 1, label: 'Add Azure DevOps Token', cmd: 'adoPbi.setToken', key: 'token', section: 'Set up Azure DevOps & Instructions' },
  { n: 2, label: 'Choose Organization', cmd: 'adoPbi.setOrganization', key: 'org', section: 'Set up Azure DevOps & Instructions' },
  { n: 3, label: 'Get PBI Details', cmd: 'adoPbi.getPbi', key: 'pbi', section: 'Get PBI Details' },
  { n: 4, label: 'Create ADO Tasks', cmd: 'adoPbi.createTasks', key: 'tasks', optional: true, section: 'Create Tasks & Branch (optional)' },
  { n: 5, label: 'Create / Sync Branch', cmd: 'adoPbi.syncBranch', key: 'branch', optional: true, section: 'Create Tasks & Branch (optional)' },
  { n: 6, label: 'Create Implementation Plan', cmd: 'adoPbi.trackPbi', key: 'plan', section: 'Generate Code with AI' },
  { n: 7, label: 'Generate Code with Copilot', cmd: 'adoPbi.codeWithCopilot', key: 'code', section: 'Generate Code with AI' },
  { n: 8, label: 'Commit & Create Pull Request', cmd: 'adoPbi.branchPr', key: 'pr', section: 'Deliver' },
  { n: 9, label: 'Start Over (Reset PBI)', cmd: 'adoPbi.resetPbi', key: 'reset', section: 'Deliver' }
 ];
 let s = null;
 const $ = id => document.getElementById(id);

 function render(){
  const box = $('steps');
  box.textContent = '';
  const ready = s.tokenSet && s.orgSet;
  const fetched = !!(s.pbi && s.pbi.done && s.pbi.done.pbi);
  let section = '';
  STEPS.forEach(st => {
   if (st.section !== section) {
    section = st.section;
    const h = document.createElement('div');
    h.className = 'sec';
    h.textContent = section;
    box.appendChild(h);
   }
   const done = st.key === 'token' ? s.tokenSet : st.key === 'org' ? s.orgSet : !!(s.pbi && s.pbi.done && s.pbi.done[st.key]);
   const b = document.createElement('button');
   b.className = 'step' + (done ? ' done' : '') + (st.optional ? ' opt' : '');
   const num = document.createElement('span');
   num.className = 'num';
   num.textContent = done ? '✔' : st.n;
   const txt = document.createElement('span');
   txt.textContent = st.label;
   let sub = '';
   if (st.key === 'token' && done) sub = 'Saved securely';
   if (st.key === 'org' && s.org) sub = s.org;
   if (st.key === 'pbi' && s.pbi) sub = '#' + s.pbi.id + (s.pbi.title ? ' ' + s.pbi.title : '') + (fetched ? ' · click to change PBI (resets progress)' : '');
   if (st.key === 'tasks' && s.pbi && s.pbi.tasks) sub = s.pbi.tasks + ' task(s) created';
   if (st.key === 'tasks' && !sub) sub = 'Skip if tasks already exist';
   if (st.key === 'branch' && s.pbi && s.pbi.branch) sub = s.pbi.branch + ' ← ' + s.pbi.baseBranch + (s.pbi.branchVerified ? ' · verified' : '');
   if (st.key === 'branch' && !sub) sub = 'Set branch name, base (develop/master) and sync';
   if (st.key === 'pr' && s.pbi && s.pbi.prUrl) sub = 'PR created';
   if (st.key === 'reset' && s.pbi) sub = 'Clears progress for PBI #' + s.pbi.id;
   if (sub) { const sp = document.createElement('span'); sp.className = 'sub'; sp.textContent = sub; txt.appendChild(sp); }
   const up = st.key === 'branch' ? s.upstream : null;
   if (up) {
    const sp = document.createElement('span');
    sp.className = up.incoming ? 'incoming' : 'uptodate';
    sp.textContent = up.incoming ? '⬇ ' + up.incoming + ' new commit(s) on ' + up.base + ' · click ⟳ to pull' : '✔ Up to date with ' + up.base;
    txt.appendChild(sp);
   }
   b.append(num, txt);
   const locked = (st.key === 'token' || st.key === 'org') && done;
   const needsPbi = st.n >= 4 && st.key !== 'reset' && !fetched;
   b.disabled = locked || (st.n >= 3 && !ready) || needsPbi || (st.key === 'reset' && !s.pbi);
   b.title = locked ? 'Done' : (st.n >= 3 && !ready) ? 'Complete steps 1 and 2 first' : needsPbi ? 'Get PBI details first (step 3)' : st.label;
   b.onclick = () => vscode.postMessage({ type: 'run', command: st.cmd });
   if (st.key === 'branch') {
    const row = document.createElement('div');
    row.className = 'steprow';
    const sync = document.createElement('button');
    sync.className = 'syncbtn' + (up && up.incoming ? ' behind' : '');
    sync.textContent = '⟳';
    const hasBranch = !!(s.pbi && s.pbi.branch);
    sync.disabled = b.disabled || !hasBranch;
    sync.title = !hasBranch ? 'Create the branch first'
     : up && up.incoming ? 'Pull ' + up.incoming + ' new commit(s) from origin/' + up.base
     : 'Pull latest from origin/' + s.pbi.baseBranch;
    sync.onclick = () => vscode.postMessage({ type: 'run', command: 'adoPbi.pullBase' });
    row.append(b, sync);
    box.appendChild(row);
   } else box.appendChild(b);
   if (st.n === 2) box.appendChild(rulesBox());
   if (st.key === 'branch' && s.pbi && s.pbi.branch) {
    const l = document.createElement('div');
    l.className = 'links steplinks';
    const a = document.createElement('a');
    a.textContent = '✔ Verify branch';
    a.onclick = () => vscode.postMessage({ type: 'run', command: 'adoPbi.verifyBranch' });
    l.appendChild(a);
    box.appendChild(l);
   }
  });

  const p = s.pbi;
  $('current').textContent = p ? 'PBI #' + p.id + (p.title ? ': ' + p.title : '') : 'No PBI selected';
  $('tokens').textContent = p ? p.tokens.toLocaleString() : '-';
  $('tasks').textContent = p ? String(p.tasks) : '-';
  $('files').textContent = s.files ? String(s.files.changed) : '-';
  const lines = $('lines');
  lines.textContent = '';
  if (s.files) {
   const a = document.createElement('span'); a.className = 'add'; a.textContent = '+' + s.files.added;
   const d = document.createElement('span'); d.className = 'del'; d.textContent = '-' + s.files.deleted;
   lines.append(a, ' ', d);
  } else lines.textContent = '-';
 }

 function rulesBox(){
  const r = s.rules || { files: [] };
  const has = r.files.length > 0;
  const wrap = document.createElement('div');
  wrap.className = 'rules' + (has ? ' done' : '');
  const head = document.createElement('div');
  head.className = 'rhead';
  const ic = document.createElement('span');
  ic.className = 'num';
  ic.textContent = has ? '✔' : '⚙';
  const t = document.createElement('span');
  t.textContent = 'Add Coding Instructions (optional)';
  head.append(ic, t);
  const sub = document.createElement('div');
  sub.className = 'sub';
  sub.textContent = has ? r.files.length + ' file(s) from ' + r.folder : r.folder ? 'No files selected in ' + r.folder : 'Pick a folder with .md/.txt rules';
  sub.title = r.files.join(', ');
  const links = document.createElement('div');
  links.className = 'links';
  const mk = (label, cmd) => { const a = document.createElement('a'); a.textContent = label; a.onclick = () => vscode.postMessage({ type: 'run', command: cmd }); return a; };
  links.append(mk(r.folder ? 'Change folder' : 'Choose folder', 'adoPbi.chooseInstructionsFolder'));
  if (r.folder) links.append(' · ', mk('Select files', 'adoPbi.selectInstructions'));
  wrap.append(head, sub, links);
  return wrap;
 }

 window.addEventListener('message', e => { if (e.data.type === 'state') { s = e.data; render(); } });
 s = { tokenSet: false, orgSet: false, pbi: null, files: null, rules: { files: [] } };
 render();
 vscode.postMessage({ type: 'ready' });
</script>
</body></html>`;
}

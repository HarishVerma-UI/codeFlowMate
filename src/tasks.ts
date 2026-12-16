import * as vscode from 'vscode';
import { PbiInfo, log, pickModel, generate } from './tracker';
import { state } from './state';
import { instructionsPromptBlock } from './instructions';

export interface TaskDraft { title: string; description: string; hours: number; }
export type CreateTask = (pbi: PbiInfo, task: TaskDraft) => Promise<number>;

export async function runTasking(id: string, load: () => Promise<PbiInfo>, createTask: CreateTask, taskUrl: (taskId: number) => string) {
  const panel = vscode.window.createWebviewPanel('adoPbiTasks', `Tasks for PBI #${id}`,
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false }, { enableScripts: true, retainContextWhenHidden: true });
  const cts = new vscode.CancellationTokenSource();
  let pbi: PbiInfo | undefined;
  let busy = false;

  const post = (m: any) => { if (!cts.token.isCancellationRequested) panel.webview.postMessage(m); };

  async function suggest() {
    if (busy) return;
    busy = true;
    try {
      post({ type: 'status', text: 'Fetching PBI details...', percent: 5 });
      pbi ??= await load();
      post({ type: 'pbi', title: `#${pbi.id} ${pbi.title}` });
      post({ type: 'status', text: 'Copilot is breaking the PBI into tasks...', percent: 10 });
      const model = await pickModel();
      const text = await generate(model, tasksPrompt(pbi) + await instructionsPromptBlock(), cts.token,
        n => post({ type: 'status', text: 'Copilot is breaking the PBI into tasks...', percent: Math.min(95, 10 + n / 30) }));
      const drafts = parseTasks(text);
      log.appendLine(`Copilot suggested ${drafts.length} task(s) for PBI #${pbi.id}`);
      post({ type: 'status', text: drafts.length ? `Review ${drafts.length} suggested task(s)` : 'Copilot suggested no tasks. Add your own below.', percent: 100 });
      post({ type: 'tasks', tasks: drafts });
    } catch (e: any) {
      if (cts.token.isCancellationRequested) return;
      log.appendLine(`Tasking error: ${e?.stack ?? e}`);
      post({ type: 'error', text: e.message ?? String(e) });
    } finally {
      busy = false;
    }
  }

  async function create(raw: any[]) {
    if (busy || !pbi) return;
    const tasks = raw.map(cleanTask).filter(isTask);
    if (!tasks.length) return;
    const ok = await vscode.window.showWarningMessage(
      `Create ${tasks.length} task(s) in Azure DevOps under PBI #${pbi.id}?`, { modal: true }, 'Create');
    if (ok !== 'Create') return;
    busy = true;
    const created: { id: number; title: string; url: string }[] = [];
    try {
      for (const t of tasks) {
        const taskId = await createTask(pbi, t);
        created.push({ id: taskId, title: t.title, url: taskUrl(taskId) });
        log.appendLine(`Created task #${taskId}: ${t.title}`);
        post({ type: 'status', text: `Creating tasks ${created.length}/${tasks.length}...`, percent: (created.length / tasks.length) * 100 });
      }
      post({ type: 'created', tasks: created });
      vscode.window.showInformationMessage(`Created ${created.length} task(s) under PBI #${pbi.id}.`);
    } catch (e: any) {
      log.appendLine(`Task creation error: ${e?.stack ?? e}`);
      post({ type: 'created', tasks: created });
      post({ type: 'error', text: e.message ?? String(e) });
    } finally {
      busy = false;
      if (created.length) await state.addTasks(pbi.id, created.length);
    }
  }

  panel.onDidDispose(() => cts.cancel());
  panel.webview.onDidReceiveMessage(msg => {
    if (msg.type === 'ready' || msg.type === 'regenerate') suggest();
    else if (msg.type === 'create' && Array.isArray(msg.tasks)) create(msg.tasks);
    else if (msg.type === 'open' && typeof msg.url === 'string' && /^https:\/\/dev\.azure\.com\//.test(msg.url)) {
      vscode.env.openExternal(vscode.Uri.parse(msg.url));
    }
  });
  panel.webview.html = html(id);
}

function tasksPrompt(p: PbiInfo) {
  return `You are a senior software engineer breaking the Azure DevOps PBI below into ADO Tasks.
Create 3 to 10 concrete, independently completable tasks, including testing and any deployment/config work.
Return ONLY a JSON array of objects: {"title": string (max 120 chars), "description": string, "hours": number}. No other text.

# PBI #${p.id}: ${p.title}

${p.text}`;
}

function cleanTask(t: any): TaskDraft | undefined {
  const title = String(t?.title ?? '').trim().slice(0, 255);
  if (!title) return undefined;
  const hours = Math.max(0, Math.min(200, Number(t?.hours) || 0));
  return { title, description: String(t?.description ?? '').slice(0, 4000), hours };
}

const isTask = (t: TaskDraft | undefined): t is TaskDraft => !!t;

function parseTasks(text: string): TaskDraft[] {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[0]);
    return Array.isArray(arr) ? arr.map(cleanTask).filter(isTask).slice(0, 15) : [];
  } catch {
    return [];
  }
}

function html(id: string) {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
 body{font-family:var(--vscode-font-family);padding:16px;color:var(--vscode-foreground)}
 .muted{opacity:.7;font-size:12px}
 .row{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
 .bar{height:8px;background:rgba(128,128,128,.25);border-radius:4px;overflow:hidden;margin-bottom:16px}
 .bar>div{height:100%;width:0;background:var(--vscode-progressBar-background);transition:width .3s}
 table{width:100%;border-collapse:collapse} td,th{text-align:left;vertical-align:top;padding:6px 4px;border-bottom:1px solid var(--vscode-panel-border)}
 input,textarea{font-family:inherit;background:var(--vscode-input-background);color:var(--vscode-input-foreground);
  border:1px solid var(--vscode-input-border,transparent);padding:3px 5px;box-sizing:border-box}
 .ti{width:100%} .de{width:100%;min-height:40px;margin-top:4px;font-size:12px} .hr{width:64px}
 button{padding:5px 14px;border:none;cursor:pointer;margin-right:8px;background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
 button.sec{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
 button:disabled{opacity:.5;cursor:default}
 .actions{margin:12px 0}
 .err{padding:8px 12px;margin-bottom:12px;border-radius:4px;background:var(--vscode-inputValidation-errorBackground);border:1px solid var(--vscode-inputValidation-errorBorder)}
 .ok{padding:8px 12px;margin-bottom:12px;border-radius:4px;background:var(--vscode-inputValidation-infoBackground);border:1px solid var(--vscode-inputValidation-infoBorder)}
 a{cursor:pointer;color:var(--vscode-textLink-foreground)}
</style></head><body>
<h2>Create ADO Tasks</h2>
<div id="title" class="muted">PBI #${id}</div>
<p></p>
<div class="row"><span id="status">Starting...</span><b id="pct">0%</b></div>
<div class="bar"><div id="bar"></div></div>
<div id="err" class="err" hidden></div>
<div id="done" class="ok" hidden></div>
<table id="list"><tr><th></th><th>Task</th><th>Hours</th></tr></table>
<div class="actions">
 <button id="create" disabled>Create selected tasks in ADO</button>
 <button id="add" class="sec">+ Add task</button>
 <button id="regen" class="sec">Regenerate with Copilot</button>
</div>
<div class="muted">Tasks are created as children of the PBI, in the same area and iteration.</div>
<script>
 const vscode = acquireVsCodeApi();
 const $ = id => document.getElementById(id);
 const list = $('list');
 function setStatus(text, p){ $('status').textContent = text; const v = Math.round(p); $('pct').textContent = v + '%'; $('bar').style.width = v + '%'; }
 function rows(){ return [...list.rows].slice(1); }
 function refresh(){ $('create').disabled = !rows().some(r => r.querySelector('.cb').checked); }
 function addRow(t){
  const r = list.insertRow();
  const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = true; cb.className = 'cb'; cb.onchange = refresh;
  r.insertCell().appendChild(cb);
  const c = r.insertCell();
  const ti = document.createElement('input'); ti.className = 'ti'; ti.placeholder = 'Task title'; ti.value = t.title || '';
  const de = document.createElement('textarea'); de.className = 'de'; de.placeholder = 'Description'; de.value = t.description || '';
  c.append(ti, de);
  const hr = document.createElement('input'); hr.type = 'number'; hr.min = '0'; hr.step = '0.5'; hr.className = 'hr'; hr.value = t.hours || 0;
  r.insertCell().appendChild(hr);
  refresh();
 }
 window.addEventListener('message', e => {
  const m = e.data;
  if (m.type === 'pbi') $('title').textContent = m.title;
  if (m.type === 'status') setStatus(m.text, m.percent);
  if (m.type === 'error') { $('err').textContent = m.text; $('err').hidden = false; }
  if (m.type === 'tasks') { rows().forEach(r => r.remove()); m.tasks.forEach(addRow); }
  if (m.type === 'created') {
   if (!m.tasks.length) return;
   const d = $('done'); d.textContent = 'Created: ';
   m.tasks.forEach((t, i) => {
    const a = document.createElement('a'); a.textContent = '#' + t.id + ' ' + t.title;
    a.onclick = () => vscode.postMessage({ type: 'open', url: t.url });
    if (i) d.append(', ');
    d.appendChild(a);
   });
   d.hidden = false;
   const pending = rows().filter(r => r.dataset.pending);
   pending.slice(0, m.tasks.length).forEach(r => r.remove());
   pending.forEach(r => delete r.dataset.pending);
   refresh();
  }
 });
 $('create').onclick = () => {
  $('err').hidden = true;
  const picked = rows().filter(r => r.querySelector('.cb').checked);
  picked.forEach(r => r.dataset.pending = '1');
  const tasks = picked.map(r => ({
   title: r.querySelector('.ti').value, description: r.querySelector('.de').value, hours: r.querySelector('.hr').value }));
  vscode.postMessage({ type: 'create', tasks });
 };
 $('add').onclick = () => addRow({});
 $('regen').onclick = () => { $('err').hidden = true; vscode.postMessage({ type: 'regenerate' }); };
 vscode.postMessage({ type: 'ready' });
</script>
</body></html>`;
}

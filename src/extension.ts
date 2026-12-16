import * as vscode from 'vscode';
import { runTracker, PbiInfo, log } from './tracker';
import { runTasking, TaskDraft } from './tasks';
import { runBranchAndPr } from './pr';
import { codeWithCopilot } from './code';
import { runSyncBranch, verifyBranch, pullFromBase } from './branch';
import { state } from './state';
import { SidebarProvider } from './sidebar';
import { initInstructions, onInstructionsChanged, selectInstructionFiles, chooseInstructionsFolder } from './instructions';

const SECRET_KEY = 'adoPbi.pat';

export function activate(ctx: vscode.ExtensionContext) {
  state.init(ctx);
  initInstructions(ctx);
  const sidebar = new SidebarProvider(
    async () => !!(await ctx.secrets.get(SECRET_KEY)),
    () => parseOrg(vscode.workspace.getConfiguration('adoPbi').get<string>('organization')));
  const refresh = () => sidebar.refresh();
  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider('adoPbi.home', sidebar),
    ctx.secrets.onDidChange(refresh),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('adoPbi')) refresh(); }),
    state.onDidChange(refresh),
    onInstructionsChanged(refresh),
    vscode.commands.registerCommand('adoPbi.selectInstructions', selectInstructionFiles),
    vscode.commands.registerCommand('adoPbi.chooseInstructionsFolder', chooseInstructionsFolder),
    vscode.workspace.onDidSaveTextDocument(refresh),
    vscode.workspace.onDidCreateFiles(refresh),
    vscode.workspace.onDidDeleteFiles(refresh),
    vscode.commands.registerCommand('adoPbi.resetPbi', resetPbi),
    vscode.commands.registerCommand('adoPbi.setToken', () => setToken(ctx)),
    vscode.commands.registerCommand('adoPbi.clearToken', async () => {
      await ctx.secrets.delete(SECRET_KEY);
      vscode.window.showInformationMessage('ADO token cleared.');
    }),
    vscode.commands.registerCommand('adoPbi.getPbi', () => getPbi(ctx)),
    vscode.commands.registerCommand('adoPbi.trackPbi', () => trackPbi(ctx)),
    vscode.commands.registerCommand('adoPbi.createTasks', () => createTasks(ctx)),
    vscode.commands.registerCommand('adoPbi.branchPr', () => branchPr(ctx)),
    vscode.commands.registerCommand('adoPbi.syncBranch', () => syncBranch(ctx)),
    vscode.commands.registerCommand('adoPbi.verifyBranch', verifyBranch),
    vscode.commands.registerCommand('adoPbi.pullBase', pullFromBase),
    vscode.commands.registerCommand('adoPbi.codeWithCopilot', () => codePbi(ctx)),
    vscode.commands.registerCommand('adoPbi.setOrganization', setOrganization)
  );
}

async function resetPbi() {
  const cur = state.pbi;
  if (!cur) {
    vscode.window.showInformationMessage('No PBI in progress.');
    return;
  }
  const folder = vscode.workspace.workspaceFolders?.[0];
  const choices = folder ? ['Reset', 'Reset & Delete Plan Files'] : ['Reset'];
  const a = await vscode.window.showWarningMessage(`Reset PBI #${cur.id}?`, {
    modal: true,
    detail: 'Clears step ticks, token and task counters. Your code, git branches and ADO items are not changed.'
  }, ...choices);
  if (!a) return;
  if (a !== 'Reset' && folder) {
    await vscode.workspace.fs.delete(vscode.Uri.joinPath(folder.uri, '.pbi', cur.id), { recursive: true, useTrash: true })
      .then(undefined, () => undefined);
  }
  await state.reset();
  vscode.window.showInformationMessage(`PBI #${cur.id} reset.`);
}

// Accepts "org", "https://dev.azure.com/org" or "https://org.visualstudio.com"
function parseOrg(value: string | undefined): string | undefined {
  const v = value?.trim().replace(/\/+$/, '');
  if (!v) return undefined;
  const m = v.match(/dev\.azure\.com\/([^/]+)/i) ?? v.match(/^https?:\/\/([^.]+)\.visualstudio\.com/i);
  return m ? decodeURIComponent(m[1]) : v;
}

async function setOrganization(value?: string) {
  const input = value ?? await vscode.window.showInputBox({
    prompt: 'Azure DevOps organization name or URL (e.g. https://dev.azure.com/<org>)',
    value: vscode.workspace.getConfiguration('adoPbi').get<string>('organization'),
    ignoreFocusOut: true
  });
  const org = parseOrg(input);
  if (!org) return;
  await vscode.workspace.getConfiguration('adoPbi').update('organization', org, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(`ADO organization set to "${org}".`);
}

async function setToken(ctx: vscode.ExtensionContext) {
  const pat = await vscode.window.showInputBox({
    prompt: 'Enter Azure DevOps Personal Access Token (scopes: Work Items - Read & Write, Code - Read & Write)',
    password: true,
    ignoreFocusOut: true
  });
  if (pat) {
    await ctx.secrets.store(SECRET_KEY, pat.trim());
    vscode.window.showInformationMessage('ADO token saved securely.');
  }
}

async function getPat(ctx: vscode.ExtensionContext) {
  let pat = await ctx.secrets.get(SECRET_KEY);
  if (!pat) {
    await setToken(ctx);
    pat = await ctx.secrets.get(SECRET_KEY);
  }
  return pat;
}

const headers = (pat: string) => ({
  Authorization: 'Basic ' + Buffer.from(':' + pat).toString('base64'),
  Accept: 'application/json'
});

async function api(url: string, pat: string): Promise<any> {
  const res = await fetch(url, { headers: headers(pat) });
  // ADO returns 203 with an HTML sign-in page when the PAT is invalid
  if (res.status === 401 || res.status === 203) {
    throw new Error('Invalid or expired token. Run "ADO: Set Personal Access Token".');
  }
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

async function resolveOrg(pat: string): Promise<string | undefined> {
  const cfg = vscode.workspace.getConfiguration('adoPbi');
  let org = parseOrg(cfg.get<string>('organization'));
  if (org) return org;

  try {
    // Requires PAT scope "User Profile (Read)" with "All accessible organizations"
    const me = await api('https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1', pat);
    const accts = await api(`https://app.vssps.visualstudio.com/_apis/accounts?memberId=${me.id}&api-version=7.1`, pat);
    const names: string[] = accts.value.map((a: any) => a.accountName);
    if (!names.length) throw new Error('no orgs');
    org = names.length === 1 ? names[0] : await vscode.window.showQuickPick(names, { placeHolder: 'Select organization' });
  } catch {
    org = await vscode.window.showInputBox({
      prompt: 'Organization name (https://dev.azure.com/<org>)',
      ignoreFocusOut: true
    });
  }

  org = parseOrg(org);
  if (org) await cfg.update('organization', org, vscode.ConfigurationTarget.Global);
  return org;
}

// After step 3 the fetched PBI is reused; only Get PBI Details asks for a new number
async function askPbiId(force = false) {
  const cur = state.pbi;
  if (!force && cur?.done.pbi) return cur.id;
  const input = await vscode.window.showInputBox({
    prompt: cur ? `Enter PBI number (a different number resets progress for #${cur.id})` : 'Enter PBI number',
    value: cur?.id,
    validateInput: v => /^\d+$/.test(v.trim()) ? null : 'Numbers only'
  });
  const id = input?.trim();
  if (!id) return undefined;
  if (cur && cur.id !== id) vscode.window.showInformationMessage(`Switched to PBI #${id}. Progress for #${cur.id} was reset.`);
  await state.select(id);
  return id;
}

async function loadWorkItem(org: string, pat: string, id: string) {
  const base = `https://dev.azure.com/${encodeURIComponent(org)}`;
  const wi = await api(`${base}/_apis/wit/workitems/${id}?$expand=all&api-version=7.1`, pat);
  const project: string = wi.fields['System.TeamProject'];
  const comments = await api(
    `${base}/${encodeURIComponent(project)}/_apis/wit/workItems/${id}/comments?$top=200&api-version=7.1-preview.4`, pat);
  return { wi, project, comments: (comments.comments ?? []) as any[] };
}

function htmlToText(html?: string) {
  return (html ?? '')
    .replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}

function toPbiInfo(wi: any, comments: any[]): PbiInfo {
  const f = wi.fields;
  const text = [
    `Type: ${f['System.WorkItemType']} | State: ${f['System.State']}`,
    `## Description\n${htmlToText(f['System.Description']) || '(none)'}`,
    `## Acceptance Criteria\n${htmlToText(f['Microsoft.VSTS.Common.AcceptanceCriteria']) || '(none)'}`,
    comments.length ? '## Comments\n' + comments.map(c => `- ${c.createdBy?.displayName}: ${htmlToText(c.text)}`).join('\n') : ''
  ].filter(Boolean).join('\n\n');
  return {
    id: String(wi.id), title: f['System.Title'] ?? '', text: text.slice(0, 15000),
    project: f['System.TeamProject'], areaPath: f['System.AreaPath'], iterationPath: f['System.IterationPath'], apiUrl: wi.url
  };
}

const escHtml = (s: string) => s.replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

async function createTask(org: string, pat: string, pbi: PbiInfo, t: TaskDraft): Promise<number> {
  const ops: any[] = [
    { op: 'add', path: '/fields/System.Title', value: t.title },
    { op: 'add', path: '/fields/System.Description', value: escHtml(t.description).replace(/\n/g, '<br>') },
    { op: 'add', path: '/fields/System.AreaPath', value: pbi.areaPath },
    { op: 'add', path: '/fields/System.IterationPath', value: pbi.iterationPath },
    { op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: pbi.apiUrl } }
  ];
  if (t.hours > 0) ops.push({ op: 'add', path: '/fields/Microsoft.VSTS.Scheduling.RemainingWork', value: t.hours });

  const url = `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(pbi.project)}/_apis/wit/workitems/$Task?api-version=7.1`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...headers(pat), 'Content-Type': 'application/json-patch+json' },
    body: JSON.stringify(ops)
  });
  if (res.status === 401 || res.status === 203) throw new Error('Invalid or expired token. Run "ADO: Set Personal Access Token".');
  if (res.status === 403) throw new Error('Token needs the "Work Items: Read & Write" scope to create tasks.');
  if (!res.ok) {
    const body = await res.text();
    let msg = body;
    try { msg = JSON.parse(body).message ?? body; } catch { /* not JSON */ }
    throw new Error(`Creating task "${t.title}" failed (${res.status}): ${msg.slice(0, 300)}`);
  }
  return (await res.json()).id;
}

function openTasking(org: string, pat: string, id: string, load: () => Promise<PbiInfo>) {
  return runTasking(id, load, (p, t) => createTask(org, pat, p, t),
    taskId => `https://dev.azure.com/${encodeURIComponent(org)}/_workitems/edit/${taskId}`);
}

async function createTasks(ctx: vscode.ExtensionContext) {
  const pat = await getPat(ctx);
  if (!pat) return;
  const org = await resolveOrg(pat);
  if (!org) return;
  const id = await askPbiId();
  if (!id) return;
  await openTasking(org, pat, id, async () => {
    const { wi, comments } = await loadWorkItem(org, pat, id);
    return toPbiInfo(wi, comments);
  });
}

async function syncBranch(ctx: vscode.ExtensionContext) {
  const pat = await getPat(ctx);
  if (!pat) return;
  const org = await resolveOrg(pat);
  if (!org) return;
  const id = await askPbiId();
  if (!id) return;
  await runSyncBranch(id, async () => {
    const { wi, comments } = await loadWorkItem(org, pat, id);
    return toPbiInfo(wi, comments);
  });
}

async function branchPr(ctx: vscode.ExtensionContext) {
  const pat = await getPat(ctx);
  if (!pat) return;
  const org = await resolveOrg(pat);
  if (!org) return;
  const id = await askPbiId();
  if (!id) return;
  await runBranchAndPr(pat, id, async () => {
    const { wi, comments } = await loadWorkItem(org, pat, id);
    return toPbiInfo(wi, comments);
  });
}

async function codePbi(ctx: vscode.ExtensionContext) {
  const pat = await getPat(ctx);
  if (!pat) return;
  const org = await resolveOrg(pat);
  if (!org) return;
  const id = await askPbiId();
  if (!id) return;
  await codeWithCopilot(id, async () => {
    const { wi, comments } = await loadWorkItem(org, pat, id);
    return toPbiInfo(wi, comments);
  }, () => vscode.commands.executeCommand('adoPbi.trackPbi'));
}

async function trackPbi(ctx: vscode.ExtensionContext) {
  const pat = await getPat(ctx);
  if (!pat) return;
  const org = await resolveOrg(pat);
  if (!org) return;
  const id = await askPbiId();
  if (!id) return;
  await runTracker(id, async () => {
    const { wi, comments } = await loadWorkItem(org, pat, id);
    return toPbiInfo(wi, comments);
  });
}

async function getPbi(ctx: vscode.ExtensionContext) {
  const pat = await getPat(ctx);
  if (!pat) return;
  const org = await resolveOrg(pat);
  if (!org) return;
  const id = await askPbiId(true);
  if (!id) return;

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Loading PBI #${id}...` },
    async () => {
      try {
        const { wi, project, comments: commentList } = await loadWorkItem(org, pat, id);
        const info = toPbiInfo(wi, commentList);

        const attachments = (wi.relations ?? [])
          .filter((r: any) => r.rel === 'AttachedFile')
          .map((r: any) => ({ name: r.attributes?.name ?? 'file', url: r.url, size: r.attributes?.resourceSize, preview: undefined as string | undefined }));

        const cache = new Map<string, Promise<string | undefined>>();
        const f = wi.fields;
        for (const key of ['System.Description', 'Microsoft.VSTS.Common.AcceptanceCriteria']) {
          if (f[key]) f[key] = await inlineImages(f[key], pat, cache);
        }
        for (const c of commentList) {
          if (c.text) c.text = await inlineImages(c.text, pat, cache);
        }
        for (const a of attachments) {
          if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(a.name)) a.preview = await fetchImage(a.url, pat);
        }

        showPanel(wi, commentList, attachments, pat, org, project, info);
        await state.markDone(info.id, 'pbi', { title: info.title });
      } catch (e: any) {
        vscode.window.showErrorMessage(`Failed to load PBI #${id}: ${e.message}`);
      }
    });
}

function isAdoHost(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'dev.azure.com' || h.endsWith('.visualstudio.com');
  } catch {
    return false;
  }
}

// ADO image URLs need the PAT, which the webview can't send, so embed them as data URIs
async function fetchImage(url: string, pat: string): Promise<string | undefined> {
  if (!isAdoHost(url)) return undefined;
  try {
    const res = await fetch(url, { headers: { Authorization: headers(pat).Authorization } });
    if (!res.ok) return undefined;
    const buf = Buffer.from(await res.arrayBuffer());
    // ADO often serves attachments as application/octet-stream, so sniff the bytes
    const type = sniffImageType(buf) ?? res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) return undefined;
    return `data:${type};base64,${buf.toString('base64')}`;
  } catch {
    return undefined;
  }
}

function sniffImageType(b: Buffer): string | undefined {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  if (b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  return undefined;
}

async function inlineImages(html: string, pat: string, cache: Map<string, Promise<string | undefined>>): Promise<string> {
  const re = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(.*?)\2/gi;
  const urls = new Set<string>();
  for (const m of html.matchAll(re)) urls.add(m[3]);

  for (const raw of urls) {
    if (!cache.has(raw)) cache.set(raw, fetchImage(raw.replace(/&amp;/g, '&'), pat));
  }

  const resolved = new Map<string, string | undefined>();
  for (const raw of urls) resolved.set(raw, await cache.get(raw));
  return html.replace(re, (all, pre, q, src) => {
    const data = resolved.get(src);
    return data ? `${pre}${q}${data}${q}` : all;
  });
}

function showPanel(wi: any, comments: any[], attachments: any[], pat: string, org: string, project: string, info: PbiInfo) {
  const f = wi.fields;
  const panel = vscode.window.createWebviewPanel('adoPbi', `PBI #${wi.id}`, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true });

  panel.webview.onDidReceiveMessage(async msg => {
    if (msg.type === 'open') {
      vscode.env.openExternal(vscode.Uri.parse(msg.url));
      return;
    }
    if (msg.type === 'track') {
      runTracker(info.id, async () => info).catch(e => log.appendLine(`Tracker crashed: ${e?.stack ?? e}`));
      return;
    }
    if (msg.type === 'tasks') {
      openTasking(org, pat, info.id, async () => info).catch(e => log.appendLine(`Tasking crashed: ${e?.stack ?? e}`));
      return;
    }
    if (msg.type === 'pr') {
      runBranchAndPr(pat, info.id, async () => info);
      return;
    }
    if (msg.type === 'sync') {
      runSyncBranch(info.id, async () => info);
      return;
    }
    if (msg.type === 'code') {
      codeWithCopilot(info.id, async () => info,
        () => runTracker(info.id, async () => info).catch(e => log.appendLine(`Tracker crashed: ${e?.stack ?? e}`)));
      return;
    }
    if (msg.type !== 'download') return;
    const att = attachments[msg.index];
    if (!att) return;
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(att.name) });
    if (!target) return;
    const res = await fetch(att.url + (att.url.includes('?') ? '&' : '?') + 'download=true', { headers: headers(pat) });
    if (!res.ok) {
      vscode.window.showErrorMessage(`Download failed: ${res.status}`);
      return;
    }
    await vscode.workspace.fs.writeFile(target, new Uint8Array(await res.arrayBuffer()));
    vscode.window.showInformationMessage(`Saved ${att.name}`);
  });

  const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  const webUrl = `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_workitems/edit/${wi.id}`;

  panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
 body{font-family:var(--vscode-font-family);padding:16px;color:var(--vscode-foreground)}
 h2{border-bottom:1px solid var(--vscode-panel-border);padding-bottom:4px}
 .meta span{margin-right:16px;display:inline-block}
 .box{background:var(--vscode-editor-background);padding:10px;border-radius:4px}
 .comment{border-left:3px solid var(--vscode-focusBorder);padding:6px 10px;margin:8px 0}
 .muted{opacity:.7;font-size:12px} a{cursor:pointer;color:var(--vscode-textLink-foreground)}
 img{max-width:100%}
 .preview{max-height:300px;margin:6px 0;border:1px solid var(--vscode-panel-border)}
 button{padding:4px 12px;border:none;cursor:pointer;background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
 .topbar{position:sticky;top:0;z-index:1;display:flex;gap:12px;align-items:center;padding:8px 0;background:var(--vscode-editor-background);border-bottom:1px solid var(--vscode-panel-border)}
 .topbar button{font-size:14px;padding:6px 16px}
</style></head><body>
<div class="topbar">
 <button onclick="tasks()">4. ☑ Create ADO Tasks (optional)</button>
 <button onclick="sync()">5. ⟳ Create / Sync Branch</button>
 <button onclick="track()">6. ▶ Create Implementation Plan</button>
 <button onclick="code()">7. ✨ Code with Copilot</button>
 <button onclick="pr()">8. ⎇ Commit &amp; Create PR</button>
 <a onclick="openUrl()">Open in Azure DevOps</a>
</div>
<h1>#${wi.id} ${esc(f['System.Title'])}</h1>
<div class="meta">
 <span><b>Type:</b> ${esc(f['System.WorkItemType'])}</span>
 <span><b>State:</b> ${esc(f['System.State'])}</span>
 <span><b>Assigned:</b> ${esc(f['System.AssignedTo']?.displayName ?? 'Unassigned')}</span>
 <span><b>Effort:</b> ${esc(f['Microsoft.VSTS.Scheduling.Effort'] ?? '-')}</span>
 <span><b>Iteration:</b> ${esc(f['System.IterationPath'])}</span>
</div>

<h2>Description</h2>
<div class="box">${f['System.Description'] ?? '<i>No description</i>'}</div>

<h2>Acceptance Criteria</h2>
<div class="box">${f['Microsoft.VSTS.Common.AcceptanceCriteria'] ?? '<i>No acceptance criteria</i>'}</div>

<h2>Comments (${comments.length})</h2>
${comments.length ? comments.map(c => `
 <div class="comment">
  <div class="muted">${esc(c.createdBy?.displayName)} - ${esc(new Date(c.createdDate).toLocaleString())}</div>
  <div>${c.text ?? ''}</div>
 </div>`).join('') : '<i>No comments</i>'}

<h2>Attachments (${attachments.length})</h2>
${attachments.length ? '<ul>' + attachments.map((a, i) =>
  `<li><a onclick="dl(${i})">${esc(a.name)}</a> <span class="muted">${a.size ? (a.size / 1024).toFixed(1) + ' KB' : ''}</span>${a.preview ? `<br><img class="preview" src="${a.preview}" alt="${esc(a.name)}">` : ''}</li>`).join('') + '</ul>'
  : '<i>No attachments</i>'}

<script>
 const vscode = acquireVsCodeApi();
 function dl(i){ vscode.postMessage({ type: 'download', index: i }); }
 function openUrl(){ vscode.postMessage({ type: 'open', url: ${JSON.stringify(webUrl)} }); }
 function track(){ vscode.postMessage({ type: 'track' }); }
 function tasks(){ vscode.postMessage({ type: 'tasks' }); }
 function pr(){ vscode.postMessage({ type: 'pr' }); }
 function sync(){ vscode.postMessage({ type: 'sync' }); }
 function code(){ vscode.postMessage({ type: 'code' }); }
</script>
</body></html>`;
}

export function deactivate() {}

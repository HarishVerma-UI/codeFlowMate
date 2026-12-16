import * as vscode from 'vscode';
import { execFile } from 'child_process';
import { PbiInfo, log } from './tracker';
import { state } from './state';

interface RemoteRepo { org: string; project: string; repo: string; }

export function branchName(p: PbiInfo) {
  const slug = p.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40).replace(/-+$/, '');
  return `pbi/${p.id}${slug ? '-' + slug : ''}`;
}

export function git(cwd: string, args: string[], quiet = false): Promise<string> {
  if (!quiet) log.appendLine(`> git ${args.join(' ')}`);
  return new Promise((resolve, reject) => execFile('git', args,
    // Fail instead of hanging on an invisible terminal credential prompt
    { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 10 * 1024 * 1024 },
    (err, stdout, stderr) => err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout.trim())));
}

function parseRemote(url: string): RemoteRepo | undefined {
  const m = url.match(/^https:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/?#]+)/i)
    ?? url.match(/^https:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/?#]+)/i)
    ?? url.match(/ssh\.dev\.azure\.com:(?:22\/)?v3\/([^/]+)\/([^/]+)\/([^/]+)$/i)
    ?? url.match(/vs-ssh\.visualstudio\.com:(?:22\/)?v3\/([^/]+)\/([^/]+)\/([^/]+)$/i);
  if (!m) return undefined;
  const d = (s: string) => decodeURIComponent(s);
  return { org: d(m[1]), project: d(m[2]), repo: d(m[3].replace(/\.git$/, '')) };
}

async function ado(pat: string, url: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: 'Basic ' + Buffer.from(':' + pat).toString('base64'), Accept: 'application/json', 'Content-Type': 'application/json' }
  });
  if (res.status === 401 || res.status === 203) throw new Error('Invalid or expired token. Run "ADO: Set Personal Access Token".');
  if (res.status === 403) throw new Error('Token needs the "Code: Read & Write" scope to create pull requests.');
  const body = await res.text();
  if (!res.ok) {
    let msg = body;
    try { msg = JSON.parse(body).message ?? body; } catch { /* not JSON */ }
    const err: any = new Error(`${res.status}: ${msg.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return body ? JSON.parse(body) : {};
}

export async function runBranchAndPr(pat: string, id: string, load: () => Promise<PbiInfo>) {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showErrorMessage('Open your repository folder in VS Code first.');
    return;
  }
  const cwd = folder.uri.fsPath;
  try {
    await git(cwd, ['rev-parse', '--is-inside-work-tree']).catch(() => { throw new Error('The open folder is not a git repository.'); });
    const remote = parseRemote(await git(cwd, ['remote', 'get-url', 'origin']).catch(() => ''));
    if (!remote) throw new Error('Remote "origin" is not an Azure DevOps Git repository.');

    const pbi = await load();
    const branch = state.pbi?.id === pbi.id && state.pbi.branch ? state.pbi.branch : branchName(pbi);
    const base = `https://dev.azure.com/${encodeURIComponent(remote.org)}/${encodeURIComponent(remote.project)}/_apis/git/repositories/${encodeURIComponent(remote.repo)}`;
    const repoInfo = await ado(pat, `${base}?api-version=7.1`);
    const target = await vscode.window.showInputBox({
      prompt: 'Target branch for the pull request',
      value: state.pbi?.id === pbi.id && state.pbi.baseBranch
        ? state.pbi.baseBranch
        : String(repoInfo.defaultBranch ?? 'refs/heads/main').replace(/^refs\/heads\//, ''),
      ignoreFocusOut: true
    });
    if (!target) return;

    const status = await git(cwd, ['status', '--porcelain']);
    const changes = status ? status.split('\n') : [];
    const preview = changes.slice(0, 20).join('\n') + (changes.length > 20 ? `\n... and ${changes.length - 20} more` : '');
    const ok = await vscode.window.showWarningMessage(
      `Create branch "${branch}", commit ${changes.length} changed file(s), push to origin and open a PR into "${target}"?`,
      { modal: true, detail: preview || 'No uncommitted changes.' }, 'Create Branch & PR');
    if (ok !== 'Create Branch & PR') return;

    const pr = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `PBI #${pbi.id}` },
      async progress => {
        progress.report({ increment: 10, message: `Creating branch ${branch}...` });
        const exists = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false);
        await git(cwd, exists ? ['checkout', branch] : ['checkout', '-b', branch]);

        if (changes.length) {
          progress.report({ increment: 20, message: 'Staging all changed files...' });
          await git(cwd, ['add', '-A']);
          progress.report({ increment: 10, message: 'Committing...' });
          await git(cwd, ['commit', '-m', `PBI #${pbi.id}: ${pbi.title}`]);
        }

        progress.report({ increment: 20, message: 'Pushing to origin...' });
        await git(cwd, ['push', '-u', 'origin', branch]);

        progress.report({ increment: 30, message: 'Creating pull request...' });
        return createPr(pat, base, pbi, branch, target, folder.uri);
      });

    const prUrl = `https://dev.azure.com/${encodeURIComponent(remote.org)}/${encodeURIComponent(remote.project)}/_git/${encodeURIComponent(remote.repo)}/pullrequest/${pr.id}`;
    log.appendLine(`PR ${pr.existing ? 'found' : 'created'}: ${prUrl}`);
    await state.markDone(pbi.id, 'pr', { prUrl });
    const action = await vscode.window.showInformationMessage(
      `${pr.existing ? 'Pull request already exists' : 'Pull request created'}: !${pr.id} (${branch} → ${target})`, 'Open PR');
    if (action) vscode.env.openExternal(vscode.Uri.parse(prUrl));
  } catch (e: any) {
    log.appendLine(`Branch & PR error: ${e?.stack ?? e}`);
    vscode.window.showErrorMessage(`Branch & PR failed: ${e.message ?? e}`, 'Show Log').then(a => a && log.show());
  }
}

async function createPr(pat: string, base: string, pbi: PbiInfo, branch: string, target: string, root: vscode.Uri) {
  let description = `Implements PBI #${pbi.id}: ${pbi.title}`;
  try {
    const plan = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, '.pbi', pbi.id, 'implementation-plan.md'))).toString('utf8');
    description += `\n\n${plan}`;
  } catch { /* no plan generated */ }
  // ADO rejects PR descriptions over 4000 characters
  if (description.length > 4000) description = description.slice(0, 3980) + '\n\n...(truncated)';

  try {
    const pr = await ado(pat, `${base}/pullrequests?api-version=7.1`, {
      method: 'POST',
      body: JSON.stringify({
        sourceRefName: `refs/heads/${branch}`,
        targetRefName: `refs/heads/${target}`,
        title: `PBI #${pbi.id}: ${pbi.title}`.slice(0, 400),
        description,
        workItemRefs: [{ id: pbi.id }]
      })
    });
    return { id: pr.pullRequestId as number, existing: false };
  } catch (e: any) {
    if (e.status !== 409) throw e;
    const found = await ado(pat, `${base}/pullrequests?searchCriteria.sourceRefName=${encodeURIComponent('refs/heads/' + branch)}&searchCriteria.status=active&api-version=7.1`);
    if (!found.value?.length) throw e;
    return { id: found.value[0].pullRequestId as number, existing: true };
  }
}

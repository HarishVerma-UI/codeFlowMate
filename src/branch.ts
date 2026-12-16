import * as vscode from 'vscode';
import { PbiInfo, log } from './tracker';
import { git, branchName } from './pr';
import { state } from './state';

const PREFERRED = ['develop', 'main', 'master'];

const isValidBranch = (cwd: string, name: string) =>
  name ? git(cwd, ['check-ref-format', '--branch', name], true).then(() => true, () => false) : Promise.resolve(false);

// Commits on origin/<base> that the PBI branch doesn't have yet (uses last fetched refs)
export async function incomingCount(cwd: string, branch: string, base: string): Promise<number | undefined> {
  try {
    return Number(await git(cwd, ['rev-list', '--count', `refs/heads/${branch}..refs/remotes/origin/${base}`], true)) || 0;
  } catch {
    return undefined;
  }
}

function showGitError(action: string, e: any) {
  log.appendLine(`${action} error: ${e?.stack ?? e}`);
  const conflict = /conflict/i.test(String(e?.message));
  vscode.window.showErrorMessage(
    conflict ? 'Sync stopped because of conflicts. Resolve them in Source Control, then commit or continue the rebase.'
      : `${action} failed: ${e?.message ?? e}`,
    conflict ? 'Open Source Control' : 'Show Log').then(a => {
      if (a === 'Open Source Control') vscode.commands.executeCommand('workbench.view.scm');
      else if (a) log.show();
    });
}

export async function pullFromBase() {
  const cur = state.pbi;
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!cur?.branch || !cur.baseBranch) {
    vscode.window.showWarningMessage('Run "Create / Sync Branch" first to choose the branch and its base.');
    return;
  }
  if (!folder) return;
  const cwd = folder.uri.fsPath;
  const { branch, baseBranch: base } = cur;
  try {
    const pulled = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Pulling origin/${base} into ${branch}` },
      async progress => {
        progress.report({ message: 'Fetching...' });
        await git(cwd, ['fetch', 'origin', '--prune']);
        const incoming = await incomingCount(cwd, branch, base) ?? 0;
        if (!incoming) return 0;
        const head = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], true);
        if (head !== branch) {
          progress.report({ message: `Switching to ${branch}...` });
          await git(cwd, ['checkout', branch]);
        }
        progress.report({ message: `Merging ${incoming} commit(s)...` });
        // --autostash keeps uncommitted work safe during the merge
        await git(cwd, ['merge', '--autostash', '--no-edit', `origin/${base}`]);
        return incoming;
      });
    await state.markDone(cur.id, 'branch', { branchVerified: true });
    vscode.window.showInformationMessage(pulled
      ? `Pulled ${pulled} commit(s) from origin/${base} into ${branch}.`
      : `${branch} is already up to date with origin/${base}.`);
  } catch (e: any) {
    showGitError('Pull from base', e);
  }
}

export async function verifyBranch() {
  const cur = state.pbi;
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!cur?.branch || !cur.baseBranch) {
    vscode.window.showWarningMessage('Run "Create / Sync Branch" first.');
    return;
  }
  if (!folder) return;
  const cwd = folder.uri.fsPath;
  const { branch, baseBranch: base } = cur;
  try {
    const r = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Verifying ${branch}...` },
      async () => {
        await git(cwd, ['fetch', 'origin', '--prune'], true);
        const has = (ref: string) => git(cwd, ['rev-parse', '--verify', '--quiet', ref], true).then(() => true, () => false);
        const head = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], true);
        const local = await has(`refs/heads/${branch}`);
        const pushed = await has(`refs/remotes/origin/${branch}`);
        let behind = 0, ahead = 0;
        if (local) {
          const counts = await git(cwd, ['rev-list', '--left-right', '--count', `origin/${base}...${branch}`], true);
          [behind, ahead] = counts.split(/\s+/).map(Number);
        }
        const status = await git(cwd, ['status', '--porcelain'], true);
        return { head, local, pushed, behind, ahead, dirty: status ? status.split('\n').length : 0 };
      });

    const ok = (b: boolean) => b ? '✔' : '✖';
    const lines = [
      `${ok(r.local)} Branch exists locally`,
      `${ok(r.head === branch)} Checked out${r.head === branch ? '' : ` (current: ${r.head})`}`,
      `${ok(r.behind === 0)} Up to date with origin/${base}${r.behind ? ` (${r.behind} commit(s) behind)` : ''}`,
      `${r.pushed ? '✔' : '•'} ${r.pushed ? 'Pushed to origin' : 'Not pushed yet (step 8 pushes it)'}`,
      `• ${r.ahead} commit(s) ahead of ${base}`,
      `• ${r.dirty} uncommitted file(s)`
    ];
    const healthy = r.local && r.head === branch && r.behind === 0;
    const actions = [
      ...(r.local && r.head !== branch ? ['Switch to Branch'] : []),
      ...(!r.local || r.behind > 0 ? ['Sync Now'] : [])
    ];
    log.appendLine(`Verify ${branch}:\n  ${lines.join('\n  ')}`);
    const a = await vscode.window.showInformationMessage(
      healthy ? `Branch ${branch} looks good.` : `Branch ${branch} needs attention.`,
      { modal: true, detail: lines.join('\n') }, ...actions);
    if (a === 'Switch to Branch') {
      await git(cwd, ['checkout', branch]);
      vscode.window.showInformationMessage(`Switched to ${branch}.`);
    } else if (a === 'Sync Now') {
      await vscode.commands.executeCommand('adoPbi.syncBranch');
    }
    await state.markDone(cur.id, 'branch', { branchVerified: healthy });
  } catch (e: any) {
    log.appendLine(`Verify branch error: ${e?.stack ?? e}`);
    vscode.window.showErrorMessage(`Verify branch failed: ${e.message ?? e}`);
  }
}

export async function runSyncBranch(id: string, load: () => Promise<PbiInfo>) {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showErrorMessage('Open your repository folder in VS Code first.');
    return;
  }
  const cwd = folder.uri.fsPath;
  try {
    await git(cwd, ['rev-parse', '--is-inside-work-tree']).catch(() => { throw new Error('The open folder is not a git repository.'); });
    const pbi = await load();

    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Fetching latest from origin...' },
      () => git(cwd, ['fetch', 'origin', '--prune']));

    const remote = (await git(cwd, ['branch', '-r', '--format=%(refname:short)']))
      .split('\n').map(b => b.trim()).filter(b => b.startsWith('origin/') && b !== 'origin/HEAD' && b !== 'origin')
      .map(b => b.slice('origin/'.length));
    if (!remote.length) throw new Error('No branches found on origin.');
    const rank = (b: string) => { const i = PREFERRED.indexOf(b); return i < 0 ? PREFERRED.length : i; };
    remote.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    const last = state.pbi?.baseBranch;
    if (last && remote.includes(last)) remote.splice(remote.indexOf(last), 1), remote.unshift(last);

    const base = (await vscode.window.showQuickPick(
      remote.map(b => ({ label: b, description: b === last ? 'last used' : PREFERRED.includes(b) ? 'recommended' : '' })),
      { title: `Base branch for PBI #${pbi.id}`, placeHolder: 'Pick the branch to start from / sync with (e.g. develop or master)' }))?.label;
    if (!base) return;

    const input = await vscode.window.showInputBox({
      title: 'Branch details',
      prompt: `Branch name for PBI #${pbi.id} (created from / synced with ${base})`,
      value: state.pbi?.id === pbi.id && state.pbi.branch ? state.pbi.branch : branchName(pbi),
      ignoreFocusOut: true,
      validateInput: async v => (await isValidBranch(cwd, v.trim())) ? null : 'Not a valid git branch name'
    });
    if (!input) return;
    const branch = input.trim();

    const exists = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false);
    let mode: 'merge' | 'rebase' | undefined;
    if (exists) {
      mode = (await vscode.window.showQuickPick([
        { label: `Merge origin/${base} into ${branch}`, value: 'merge' as const, description: 'safe, keeps history' },
        { label: `Rebase ${branch} onto origin/${base}`, value: 'rebase' as const, description: 'linear history' }
      ], { title: `Branch ${branch} already exists. How should it be synced?` }))?.value;
      if (!mode) return;
    }

    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `PBI #${pbi.id}` },
      async progress => {
        if (!exists) {
          progress.report({ message: `Creating ${branch} from origin/${base}...` });
          await git(cwd, ['checkout', '-b', branch, '--no-track', `origin/${base}`]);
          return `Created ${branch} from latest origin/${base}`;
        }
        progress.report({ message: `Switching to ${branch}...` });
        await git(cwd, ['checkout', branch]);
        progress.report({ message: `${mode === 'merge' ? 'Merging' : 'Rebasing onto'} origin/${base}...` });
        // --autostash keeps uncommitted work safe during the sync
        await git(cwd, mode === 'merge'
          ? ['merge', '--autostash', '--no-edit', `origin/${base}`]
          : ['rebase', '--autostash', `origin/${base}`]);
        return `${branch} is up to date with origin/${base}`;
      });

    await state.markDone(pbi.id, 'branch', { baseBranch: base, branch });
    const a = await vscode.window.showInformationMessage(result, 'Verify Branch');
    if (a) await verifyBranch();
  } catch (e: any) {
    showGitError('Create/Sync branch', e);
  }
}

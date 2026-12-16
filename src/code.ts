import * as vscode from 'vscode';
import { PbiInfo, log } from './tracker';
import { state } from './state';
import { instructionFiles, workspaceRelative } from './instructions';

const PLAN_FILES = ['implementation-plan.md', 'integration-plan.md', 'feasibility-plan.md', 'test-cases.md'];

export async function codeWithCopilot(id: string, load: () => Promise<PbiInfo>, createPlan: () => void) {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showErrorMessage('Open your repository folder in VS Code first.');
    return;
  }
  const dir = vscode.Uri.joinPath(folder.uri, '.pbi', id);
  const existing: string[] = [];
  for (const f of PLAN_FILES) {
    try {
      await vscode.workspace.fs.stat(vscode.Uri.joinPath(dir, f));
      existing.push(f);
    } catch { /* not generated */ }
  }
  if (!existing.includes('implementation-plan.md')) {
    const a = await vscode.window.showWarningMessage(
      `No implementation plan found for PBI #${id}. Run step 6 first.`, 'Create Implementation Plan');
    if (a) createPlan();
    return;
  }

  try {
    const pbi = await load();
    const refs = existing.map(f => `#file:.pbi/${id}/${f}`).join(' ');
    const rules = await instructionFiles();
    const ruleRefs = rules.map(r => {
      const rel = workspaceRelative(r.uri);
      return rel ? `#file:${rel.replace(/\\/g, '/')}` : `"${r.uri.fsPath}" (read this file)`;
    });
    const query = `Implement Azure DevOps PBI #${pbi.id}: ${pbi.title}

Follow the implementation plan and use the other plan files as reference: ${refs}
${ruleRefs.length ? `\nFollow these team coding instructions strictly; they override general conventions: ${ruleRefs.join(' ')}\n` : ''}
- Make the code changes in this workspace, step by step as described in the plan.
- Add or update automated tests based on the test cases.
- Build and run the tests to verify, and fix any failures.
- Do not commit or push. That is done in step 8 (Commit & Create PR).`;

    log.appendLine(`Opening Copilot agent for PBI #${pbi.id} with ${existing.join(', ')}`);
    try {
      await vscode.commands.executeCommand('workbench.action.chat.open', { query, mode: 'agent' });
    } catch {
      await vscode.env.clipboard.writeText(query);
      await vscode.commands.executeCommand('workbench.action.chat.open');
      vscode.window.showInformationMessage('Prompt copied to clipboard. Paste it into Copilot Chat in Agent mode.');
    }
    await state.markDone(pbi.id, 'code');
  } catch (e: any) {
    log.appendLine(`Code with Copilot error: ${e?.stack ?? e}`);
    vscode.window.showErrorMessage(`Code with Copilot failed: ${e.message ?? e}`);
  }
}

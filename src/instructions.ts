import * as vscode from 'vscode';

const FOLDER_KEY = 'adoPbi.instructionsFolder';
const FILES_KEY = 'adoPbi.instructionFiles';
const EXT = /\.(md|txt)$/i;
const MAX_FILE = 8000, MAX_TOTAL = 24000;

let ctx: vscode.ExtensionContext | undefined;
const emitter = new vscode.EventEmitter<void>();
export const onInstructionsChanged = emitter.event;

export function initInstructions(c: vscode.ExtensionContext) { ctx = c; }

const folder = () => {
  const s = ctx?.workspaceState.get<string>(FOLDER_KEY);
  return s ? vscode.Uri.parse(s) : undefined;
};
const selected = () => (ctx?.workspaceState.get<string[]>(FILES_KEY) ?? []).map(s => vscode.Uri.parse(s));

export function displayPath(uri: vscode.Uri) {
  return vscode.workspace.asRelativePath(uri, false);
}

// Only paths inside the workspace can be attached to chat with #file:
export function workspaceRelative(uri: vscode.Uri): string | undefined {
  const rel = vscode.workspace.asRelativePath(uri, false);
  return rel === uri.fsPath ? undefined : rel;
}

async function listFiles(dir: vscode.Uri, depth = 0): Promise<vscode.Uri[]> {
  const out: vscode.Uri[] = [];
  let entries: [string, vscode.FileType][] = [];
  try { entries = await vscode.workspace.fs.readDirectory(dir); } catch { return out; }
  for (const [name, type] of entries.sort(([a], [b]) => a.localeCompare(b))) {
    const uri = vscode.Uri.joinPath(dir, name);
    if (type === vscode.FileType.Directory && depth < 3 && !name.startsWith('.') && name !== 'node_modules') {
      out.push(...await listFiles(uri, depth + 1));
    } else if (type === vscode.FileType.File && EXT.test(name)) {
      out.push(uri);
    }
  }
  return out;
}

export async function chooseInstructionsFolder() {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
    defaultUri: folder() ?? vscode.workspace.workspaceFolders?.[0]?.uri,
    openLabel: 'Use as Instructions Folder'
  });
  if (!picked?.[0]) return;
  await ctx?.workspaceState.update(FOLDER_KEY, picked[0].toString());
  const files = await listFiles(picked[0]);
  // Select everything by default; user can narrow it down next
  await ctx?.workspaceState.update(FILES_KEY, files.map(f => f.toString()));
  emitter.fire();
  await selectInstructionFiles();
}

export async function selectInstructionFiles() {
  const dir = folder();
  if (!dir) return chooseInstructionsFolder();
  const files = await listFiles(dir);
  if (!files.length) {
    const a = await vscode.window.showWarningMessage(`No .md or .txt files found in ${displayPath(dir)}.`, 'Choose Another Folder');
    if (a) await chooseInstructionsFolder();
    return;
  }
  const current = new Set(selected().map(u => u.toString()));
  const items = files.map(f => ({
    label: vscode.workspace.asRelativePath(f, false).replace(vscode.workspace.asRelativePath(dir, false) + '/', ''),
    description: '',
    picked: current.has(f.toString()),
    uri: f
  }));
  const chosen = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    title: `Coding instructions from ${displayPath(dir)}`,
    placeHolder: 'Tick the instruction files Copilot must follow'
  });
  if (!chosen) return;
  await ctx?.workspaceState.update(FILES_KEY, chosen.map(c => c.uri.toString()));
  emitter.fire();
  vscode.window.showInformationMessage(`${chosen.length} instruction file(s) will be used for tasks, plans and code.`);
}

export function instructionsSummary() {
  const dir = folder();
  return { folder: dir ? displayPath(dir) : undefined, files: selected().map(displayPath) };
}

export async function instructionFiles(): Promise<{ uri: vscode.Uri; content: string }[]> {
  const out: { uri: vscode.Uri; content: string }[] = [];
  for (const uri of selected()) {
    try {
      out.push({ uri, content: Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8') });
    } catch { /* file was moved or deleted */ }
  }
  return out;
}

export async function instructionsPromptBlock(): Promise<string> {
  const files = await instructionFiles();
  if (!files.length) return '';
  let total = 0;
  const parts: string[] = [];
  for (const f of files) {
    if (total >= MAX_TOTAL) break;
    const text = f.content.slice(0, Math.min(MAX_FILE, MAX_TOTAL - total));
    total += text.length;
    parts.push(`### ${displayPath(f.uri)}\n${text}`);
  }
  return `\n\n## Team coding instructions (must follow)\n${parts.join('\n\n')}`;
}

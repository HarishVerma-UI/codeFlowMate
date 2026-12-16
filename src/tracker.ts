import * as vscode from 'vscode';
import { state } from './state';
import { instructionsPromptBlock } from './instructions';

export interface PbiInfo {
  id: string; title: string; text: string;
  project: string; areaPath: string; iterationPath: string; apiUrl: string;
}

interface Step { label: string; done: string; file?: string; expected?: number; instructions?: string; }

const STEPS: Step[] = [
  { label: 'Fetching PBI details', done: 'PBI details fetched' },
  { label: 'Checking for open questions', done: 'Open questions resolved' },
  {
    label: 'Creating implementation plan', done: 'Implementation plan created', file: 'implementation-plan.md', expected: 5000,
    instructions: 'Write an implementation plan: summary, affected components/files, step-by-step tasks, data/model changes, risks, and a definition of done mapped to each acceptance criterion.'
  },
  {
    label: 'Creating integration plan', done: 'Integration plan created', file: 'integration-plan.md', expected: 3500,
    instructions: 'Write an integration plan: systems/services/APIs touched, contracts and dependencies, configuration and migration steps, rollout order, feature flags, and rollback strategy.'
  },
  {
    label: 'Creating feasibility plan', done: 'Feasibility plan created', file: 'feasibility-plan.md', expected: 3000,
    instructions: 'Write a feasibility assessment: technical feasibility, effort estimate with assumptions, dependencies, risks (likelihood/impact/mitigation), and a go/no-go recommendation.'
  },
  {
    label: 'Creating test cases', done: 'Test cases created', file: 'test-cases.md', expected: 5000,
    instructions: 'Write test cases as a Markdown table (ID, Title, Preconditions, Steps, Expected Result, Type: unit/integration/e2e) covering every acceptance criterion plus edge and negative cases.'
  }
];
const FETCH = 0, QUESTIONS = 1, FIRST_DOC = 2;

export const log = vscode.window.createOutputChannel('DevOps Flowmate');

export async function runTracker(id: string, load: () => Promise<PbiInfo>) {
  log.appendLine(`[${new Date().toISOString()}] Tracker started for PBI #${id}`);
  const folder = vscode.workspace.workspaceFolders?.[0];
  const panel = vscode.window.createWebviewPanel('adoPbiTracker', `Track PBI #${id}`,
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true, retainContextWhenHidden: true });
  const cts = new vscode.CancellationTokenSource();
  const files: (vscode.Uri | undefined)[] = [];
  let answerResolve: ((a: string[]) => void) | undefined;

  panel.onDidDispose(() => { cts.cancel(); answerResolve?.([]); });
  const ready = new Promise<void>(resolve => panel.webview.onDidReceiveMessage(msg => {
    if (msg.type === 'ready') resolve();
    else if (msg.type === 'answers') answerResolve?.(Array.isArray(msg.answers) ? msg.answers.map(String) : []);
    else if (msg.type === 'open' && files[msg.index]) {
      vscode.window.showTextDocument(files[msg.index]!, { viewColumn: vscode.ViewColumn.One, preview: false });
    }
  }));
  panel.webview.html = html(id);
  // Don't hang forever if the webview script fails to load
  await Promise.race([ready, new Promise(r => setTimeout(r, 5000))]);
  log.appendLine('Tracker panel ready');

  const post = (m: any) => { if (!cts.token.isCancellationRequested) panel.webview.postMessage(m); };
  const set = (index: number, status: string, percent?: number, detail?: string, file = false) => {
    if (status !== 'active') log.appendLine(`Step ${index + 1} "${STEPS[index].label}": ${status}${detail ? ' - ' + detail : ''}`);
    post({ type: 'step', index, status, percent: percent === undefined ? undefined : Math.round(percent), detail, file });
  };

  let current = FETCH;
  try {
    set(FETCH, 'active', 10);
    const pbi = await load();
    post({ type: 'pbi', title: `#${pbi.id} ${pbi.title}` });
    set(FETCH, 'done', 100);

    current = QUESTIONS;
    set(QUESTIONS, 'active', 5, 'Copilot is reviewing the PBI');
    const model = await pickModel();
    const qText = await generate(model, questionsPrompt(pbi), cts.token, n => set(QUESTIONS, 'active', Math.min(50, 5 + n / 20)));
    const questions = parseQuestions(qText);
    let clarifications = '';
    if (questions.length) {
      set(QUESTIONS, 'waiting', 60, `${questions.length} open question(s) need your input`);
      panel.reveal(panel.viewColumn, false);
      const answers = await new Promise<string[]>(resolve => { answerResolve = resolve; post({ type: 'questions', questions }); });
      answerResolve = undefined;
      if (cts.token.isCancellationRequested) return;
      clarifications = questions.map((q, i) =>
        `Q: ${q}\nA: ${answers[i]?.trim() || '(not answered - make a reasonable assumption and state it explicitly)'}`).join('\n\n');
    }
    set(QUESTIONS, 'done', 100, questions.length ? `${questions.length} question(s) answered` : 'No open questions');

    if (!folder) throw new Error('Open a folder in VS Code so the plans can be saved.');
    const outDir = vscode.Uri.joinPath(folder.uri, '.pbi', pbi.id);
    let implPlan = '';
    const rules = await instructionsPromptBlock();
    for (let i = FIRST_DOC; i < STEPS.length; i++) {
      current = i;
      const s = STEPS[i];
      set(i, 'active', 2);
      const md = await generate(model, docPrompt(pbi, s.instructions!, clarifications, implPlan) + rules, cts.token,
        n => set(i, 'active', Math.min(95, 2 + (n / s.expected!) * 93)));
      if (i === FIRST_DOC) implPlan = md;
      const uri = vscode.Uri.joinPath(outDir, s.file!);
      await vscode.workspace.fs.writeFile(uri, Buffer.from(md, 'utf8'));
      files[i] = uri;
      set(i, 'done', 100, `.pbi/${pbi.id}/${s.file}`, true);
    }

    post({ type: 'finished', ok: true, text: `🎉 Congratulations! Plans for PBI #${pbi.id} are ready. Next: step 7, Code with Copilot.` });
    await state.markDone(pbi.id, 'plan');
  } catch (e: any) {
    log.appendLine(`ERROR at "${STEPS[current].label}": ${e?.stack ?? e}`);
    if (cts.token.isCancellationRequested) return;
    set(current, 'error', undefined, e.message ?? String(e));
    post({ type: 'finished', ok: false, text: `Stopped at "${STEPS[current].label}": ${e.message ?? e}` });
    vscode.window.showErrorMessage(`PBI tracker failed: ${e.message ?? e}`, 'Show Log').then(a => a && log.show());
  }
}

export async function pickModel(): Promise<vscode.LanguageModelChat> {
  const models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
  log.appendLine(`Copilot models: ${models.map(m => m.id).join(', ') || '(none)'}`);
  if (!models.length) throw new Error('No GitHub Copilot model available. Install GitHub Copilot Chat and sign in.');
  return models.find(m => !/mini|nano/i.test(m.family)) ?? models[0];
}

export async function generate(model: vscode.LanguageModelChat, prompt: string, token: vscode.CancellationToken,
  onProgress: (chars: number) => void): Promise<string> {
  const res = await model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)],
    { justification: 'DevOps Flowmate uses Copilot to draft plans and test cases for your PBI.' }, token);
  let out = '';
  for await (const chunk of res.text) {
    out += chunk;
    onProgress(out.length);
  }
  try {
    await state.addTokens((await model.countTokens(prompt)) + (await model.countTokens(out)));
  } catch { /* token counting not supported by this model */ }
  return out;
}

const pbiContext = (p: PbiInfo) => `# PBI #${p.id}: ${p.title}\n\n${p.text}`;

function questionsPrompt(p: PbiInfo) {
  return `You are a senior software engineer about to implement the Azure DevOps PBI below.
List only the open questions that genuinely block a correct implementation (ambiguous requirements, missing acceptance criteria, unknown dependencies). Maximum 5.
Return ONLY a JSON array of strings, no other text. If nothing is unclear, return [].

${pbiContext(p)}`;
}

function docPrompt(p: PbiInfo, instructions: string, clarifications: string, implPlan: string) {
  return `You are a senior software engineer helping deliver the Azure DevOps PBI below.
${instructions}
Be specific to this PBI. Respond in Markdown only, starting with a level-1 heading.

${pbiContext(p)}${clarifications ? `\n\n## Clarifications from the developer\n${clarifications}` : ''}${implPlan ? `\n\n## Implementation plan (for reference)\n${implPlan}` : ''}`;
}

function parseQuestions(text: string): string[] {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[0]);
    return Array.isArray(arr) ? arr.filter(q => typeof q === 'string' && q.trim()).slice(0, 5) : [];
  } catch {
    return [];
  }
}

function html(id: string) {
  const steps = JSON.stringify(STEPS.map(s => ({ label: s.label, done: s.done })));
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
 body{font-family:var(--vscode-font-family);padding:16px;color:var(--vscode-foreground)}
 .muted{opacity:.7;font-size:12px}
 .row{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
 .bar{height:6px;background:rgba(128,128,128,.25);border-radius:3px;overflow:hidden}
 .bar>div{height:100%;width:0;background:var(--vscode-progressBar-background);transition:width .3s}
 .overall{margin:12px 0 20px} .overall .bar{height:10px}
 ul{list-style:none;padding:0}
 li{padding:8px 10px;margin-bottom:6px;border-radius:4px;background:var(--vscode-editor-background);opacity:.5}
 li.active,li.done,li.waiting,li.error{opacity:1}
 li.done .bar>div{background:var(--vscode-testing-iconPassed,#3fb950)}
 li.error .bar>div{background:var(--vscode-errorForeground)}
 .ic{display:inline-block;width:18px;text-align:center;margin-right:6px}
 li.active .ic{animation:spin 1s linear infinite}
 li.done .ic{color:var(--vscode-testing-iconPassed,#3fb950)}
 li.waiting .ic{color:var(--vscode-editorWarning-foreground)}
 li.error .ic{color:var(--vscode-errorForeground)}
 @keyframes spin{to{transform:rotate(360deg)}}
 a{cursor:pointer;color:var(--vscode-textLink-foreground)}
 .qa{padding:10px;border:1px solid var(--vscode-editorWarning-foreground);border-radius:4px;margin-bottom:16px}
 .qa label{display:block;margin:10px 0 4px;font-weight:bold}
 textarea{width:100%;box-sizing:border-box;min-height:48px;font-family:inherit;background:var(--vscode-input-background);
  color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border,transparent)}
 button{margin-top:10px;padding:4px 12px;border:none;cursor:pointer;background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
 .final{padding:10px 14px;border-radius:4px;font-weight:bold;background:var(--vscode-inputValidation-infoBackground);
  border:1px solid var(--vscode-inputValidation-infoBorder)}
 .final.err{background:var(--vscode-inputValidation-errorBackground);border-color:var(--vscode-inputValidation-errorBorder)}
</style></head><body>
<h2>Track your process</h2>
<div id="title" class="muted">PBI #${id}</div>
<div class="overall"><div class="row"><b>Overall progress</b><b id="opct">0%</b></div><div class="bar"><div id="obar"></div></div></div>
<div id="qa" class="qa" hidden>
 <b>Copilot has open questions</b>
 <div class="muted">Answer what you can. Blank answers let Copilot make (and document) an assumption.</div>
 <div id="qlist"></div>
 <button id="qsend">Submit answers</button>
</div>
<ul id="steps"></ul>
<div id="final" class="final" hidden></div>
<script>
 const vscode = acquireVsCodeApi();
 const steps = ${steps};
 const pct = steps.map(() => 0);
 const icons = { active: '◌', done: '✔', waiting: '?', error: '✖' };
 const els = steps.map(s => {
  const li = document.createElement('li');
  li.innerHTML = '<div class="row"><span><span class="ic">○</span><span class="lbl"></span></span><span class="pct">0%</span></div><div class="bar"><div></div></div><div class="muted det"></div>';
  li.querySelector('.lbl').textContent = s.label;
  document.getElementById('steps').appendChild(li);
  return li;
 });
 function overall(){
  const v = Math.round(pct.reduce((a, b) => a + b, 0) / pct.length);
  document.getElementById('opct').textContent = v + '%';
  document.getElementById('obar').style.width = v + '%';
 }
 window.addEventListener('message', e => {
  const m = e.data;
  if (m.type === 'pbi') document.getElementById('title').textContent = m.title;
  if (m.type === 'step') {
   const li = els[m.index];
   li.className = m.status;
   li.querySelector('.ic').textContent = icons[m.status] || '○';
   li.querySelector('.lbl').textContent = m.status === 'done' ? steps[m.index].done : steps[m.index].label;
   if (typeof m.percent === 'number') {
    pct[m.index] = m.percent;
    li.querySelector('.pct').textContent = m.percent + '%';
    li.querySelector('.bar>div').style.width = m.percent + '%';
   }
   if (m.detail !== undefined) {
    const det = li.querySelector('.det');
    det.textContent = '';
    if (m.file) {
     const a = document.createElement('a');
     a.textContent = m.detail;
     a.onclick = () => vscode.postMessage({ type: 'open', index: m.index });
     det.appendChild(a);
    } else det.textContent = m.detail;
   }
   overall();
  }
  if (m.type === 'questions') {
   const ql = document.getElementById('qlist');
   ql.textContent = '';
   m.questions.forEach((q, i) => {
    const l = document.createElement('label');
    l.textContent = (i + 1) + '. ' + q;
    ql.append(l, document.createElement('textarea'));
   });
   document.getElementById('qa').hidden = false;
  }
  if (m.type === 'finished') {
   const f = document.getElementById('final');
   f.textContent = m.text;
   f.className = 'final' + (m.ok ? '' : ' err');
   f.hidden = false;
  }
 });
 document.getElementById('qsend').onclick = () => {
  const answers = [...document.querySelectorAll('#qlist textarea')].map(t => t.value);
  document.getElementById('qa').hidden = true;
  vscode.postMessage({ type: 'answers', answers });
 };
 vscode.postMessage({ type: 'ready' });
</script>
</body></html>`;
}

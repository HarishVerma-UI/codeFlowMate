import * as vscode from 'vscode';

export type StepKey = 'pbi' | 'tasks' | 'plan' | 'branch' | 'code' | 'pr';

export interface PbiState {
  id: string;
  title?: string;
  startedAt: number;
  finishedAt?: number;
  done: Partial<Record<StepKey, boolean>>;
  tokens: number;
  tasks: number;
  prUrl?: string;
  baseBranch?: string;
  branch?: string;
  branchVerified?: boolean;
}

const KEY = 'adoPbi.currentPbi';

class State {
  private ctx?: vscode.ExtensionContext;
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  init(ctx: vscode.ExtensionContext) { this.ctx = ctx; }

  get pbi(): PbiState | undefined { return this.ctx?.workspaceState.get<PbiState>(KEY); }

  private async save(p: PbiState | undefined) {
    await this.ctx?.workspaceState.update(KEY, p);
    this.emitter.fire();
  }

  async select(id: string, title?: string) {
    const cur = this.pbi;
    if (cur?.id === id) {
      if (title && cur.title !== title) await this.save({ ...cur, title });
      return;
    }
    await this.save({ id, title, startedAt: Date.now(), done: {}, tokens: 0, tasks: 0 });
  }

  async markDone(id: string, step: StepKey, extra: Partial<PbiState> = {}) {
    await this.select(id, extra.title);
    const cur = this.pbi!;
    await this.save({
      ...cur, ...extra,
      done: { ...cur.done, [step]: true },
      finishedAt: step === 'pr' ? Date.now() : cur.finishedAt
    });
  }

  async addTasks(id: string, count: number) {
    await this.select(id);
    await this.markDone(id, 'tasks', { tasks: (this.pbi?.tasks ?? 0) + count });
  }

  async addTokens(n: number) {
    const cur = this.pbi;
    if (cur) await this.save({ ...cur, tokens: cur.tokens + n });
  }

  reset() { return this.save(undefined); }
}

export const state = new State();

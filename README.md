# DevOps Flowmate

**Go from an Azure DevOps PBI to a pull request without leaving VS Code.**

Open a PBI, let Copilot plan it and write the code, then commit and raise the PR, all from one sidebar.

---

## What you need

- **VS Code** 1.90 or later
- **GitHub Copilot Chat**, signed in (used by the AI steps)
- Your **project folder open in VS Code** (a git repo connected to Azure DevOps)
- An **Azure DevOps Personal Access Token**. See [Create your token](#create-your-token)

---

## Quick start

1. Click the **DevOps Flowmate** icon in the left Activity Bar. The **PBI Workflow** panel opens.
2. Work down the list. Each step turns green ✔ when it's done.

```
SET UP AZURE DEVOPS & INSTRUCTIONS
 ① Add Azure DevOps Token
 ② Choose Organization
    ⚙ Add Coding Instructions (optional)

GET PBI DETAILS
 ③ Get PBI Details

CREATE TASKS & BRANCH (OPTIONAL)
 ④ Create ADO Tasks
 ⑤ Create / Sync Branch            [⟳]

GENERATE CODE WITH AI
 ⑥ Create Implementation Plan
 ⑦ Generate Code with Copilot

DELIVER
 ⑧ Commit & Create Pull Request
 ⑨ Start Over (Reset PBI)

PBI KPIs: files changed · lines changed · Copilot tokens · ADO tasks
```

Steps you can't use yet are greyed out, and hovering tells you why.

---

## The steps

### Set up Azure DevOps & Instructions (one time)

**① Add Azure DevOps Token**
Paste your token. It's stored securely in VS Code and never saved in settings or files.

**② Choose Organization**
Type your organization name or paste its URL, for example `https://dev.azure.com/contoso`.

Once done, both steps show a green ✔ and are locked. To change them later, run **ADO: Clear Token** from the Command Palette, or clear **DevOps Flowmate › Organization** in Settings.

**⚙ Add Coding Instructions (optional)**
Point the extension at a folder of your team's rules, for example `.github/instructions/`, and tick the `.md` / `.txt` files to use. Copilot follows these rules when it suggests tasks, writes the plans and generates code.

### Get PBI Details

**③ Get PBI Details**
Enter the PBI number. It opens beside your code with the title, state, assignee, description, acceptance criteria, comments, images and attachments.

- Every later step uses this PBI automatically, so you won't be asked for the number again.
- Click step ③ again to switch to a different PBI. A new number starts fresh progress.

### Create Tasks & Branch (optional)

**④ Create ADO Tasks**
Copilot suggests 3–10 tasks with hours. Edit, untick or add your own, then click **Create selected tasks in ADO**. They're added as child tasks of the PBI. Skip this step if the PBI already has tasks.

**⑤ Create / Sync Branch**
1. Pick the branch to start from (`develop`, `main` and `master` are listed first).
2. Confirm or edit the branch name (suggested: `pbi/<id>-<title>`).
3. A new branch is created from the latest code. An existing one is updated by merge or rebase.

Your uncommitted work is kept safe during the update.

- **Verify branch** (link under step ⑤) checks the branch is checked out, up to date and ready.
- **⬇ New commits:** step ⑤ tells you when the base branch has commits you don't have, for example *"⬇ 3 new commit(s) on develop"*.
- **⟳ button:** click it to pull those commits in with one click.

### Generate Code with AI

**⑥ Create Implementation Plan**
A **Track your process** panel shows live progress with a percentage for each step:

| Step | Result |
|---|---|
| Open questions | If something in the PBI is unclear, Copilot asks you first. Blank answers become stated assumptions. |
| Implementation plan | `.pbi/<id>/implementation-plan.md` |
| Integration plan | `.pbi/<id>/integration-plan.md` |
| Feasibility plan | `.pbi/<id>/feasibility-plan.md` |
| Test cases | `.pbi/<id>/test-cases.md` |

Click any file name in the panel to open it.

**⑦ Generate Code with Copilot**
Opens Copilot Chat in **Agent** mode with your plans, test cases and coding instructions attached. Copilot makes the code changes, adds tests, and builds and runs them. It asks before running commands or editing files, so keep an eye on the chat.

### Deliver

**⑧ Commit & Create Pull Request**
1. Choose the target branch (defaults to the base from step ⑤).
2. Review the list of changed files and confirm.
3. Every change is committed as `PBI #<id>: <title>` and pushed.
4. A pull request is opened and linked to the PBI. Click **Open PR** to view it.

> This commits **all** changed files, including the `.pbi/` plan folder. Add anything you don't want committed to `.gitignore` first.

**⑨ Start Over (Reset PBI)**
Clears the green ticks and counters for the current PBI. Choose **Reset & Delete Plan Files** to also move `.pbi/<id>` to the recycle bin. Your code, branches and Azure DevOps items are not touched.

---

## PBI KPIs

At the bottom of the sidebar:

| KPI | Meaning |
|---|---|
| Files changed | Files with uncommitted changes |
| Lines changed | Lines added (green) and removed (red), uncommitted |
| Copilot tokens | Tokens used by steps ④ and ⑥ (Agent chat in step ⑦ isn't included) |
| ADO tasks | Tasks created for this PBI |

---

## Create your token

1. Open `https://dev.azure.com/<your-org>/_usersSettings/tokens`.
2. Click **New Token** and give it these scopes:

| Scope | Needed for |
|---|---|
| **Work Items: Read & Write** | Reading the PBI (③) and creating tasks (④) |
| **Code: Read & Write** | Creating the pull request (⑧) |
| User Profile: Read *(optional)* | Detecting your organization automatically |

3. Copy the token and paste it into step ①.

> Never paste your token into chat, files or commits. If it leaks, revoke it on the same page.

---

## Other ways to start a step

- **PBI panel buttons:** the bar at the top of an open PBI has buttons for steps ④–⑧.
- **Command Palette:** press `Ctrl+Shift+P` and type **ADO:**. All steps are numbered in the same order.
- **Shortcut:** `Ctrl+Alt+P` opens **Get PBI Details**.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| *Invalid or expired token* | Run **ADO: Clear Token**, create a new token, and redo step ①. |
| *Token needs … scope* | Create a token with the scopes in [Create your token](#create-your-token). |
| PBI not found (404) | Check the number and organization, and that your token can access that project. |
| Images don't show | Reload VS Code (**Developer: Reload Window**) and open the PBI again. |
| *No GitHub Copilot model available* | Install GitHub Copilot Chat, sign in, and click **Allow** when VS Code asks. |
| Sync stopped because of conflicts | Click **Open Source Control**, resolve the files, then commit or continue the rebase. |
| Push failed | Make sure you can `git push` from a terminal (credentials or VPN). |
| Something else | Open **View → Output** and pick **DevOps Flowmate** from the dropdown to see the log. |

---

## For developers

### Run from source

Requires [Node.js](https://nodejs.org) 18+.

```powershell
npm install
npm run compile
```

Press **F5** in VS Code to launch an Extension Development Host.

### Install locally

```powershell
npx @vscode/vsce package
code --install-extension ado-pbi-viewer-0.0.1.vsix --force
```

Then run **Developer: Reload Window**. To share without the Marketplace, send the `.vsix`; others install it with **Extensions → ⋯ → Install from VSIX…**.

### Publish to the Marketplace

1. Create a publisher at https://marketplace.visualstudio.com/manage whose ID matches `"publisher"` in `package.json`.
2. Create an Azure DevOps token with **All accessible organizations** and **Marketplace: Manage**.
3. Run:

   ```powershell
   npx @vscode/vsce login <publisher>   # paste the token at the prompt
   npx @vscode/vsce publish
   ```

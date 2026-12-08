<h1 align="center">X-agent</h1>

<p align="center">A desktop AI development assistant for Godot 4</p>

<p align="center">
  <a href="https://github.com/Fromlan/X-agent/releases/latest"><img src="https://img.shields.io/github/v/release/Fromlan/X-agent?label=latest" alt="Latest release"/></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-blueviolet" alt="Windows 10/11"/>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Fromlan/X-agent" alt="MIT License"/></a>
</p>

<p align="center">
  <a href="https://github.com/Fromlan/X-agent/releases/latest">Download</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#features">Features</a> ·
  <a href="#development">Development</a> ·
  <a href="https://github.com/Fromlan/X-agent/issues">Issues</a> ·
  <a href="README.md">简体中文</a>
</p>

This branch opens directly in the multi-agent workbench. Existing single-session history stays on disk and is not imported.

## Getting started

1. Select the project folder. For Godot, choose the directory containing `project.godot`.
2. Check the environment and role assignments in the right panel. Sign in to the assigned external tools before running real tasks. Use the simulator to try the workflow offline.
3. Press **Ctrl+N**, enter a title and acceptance criteria, choose an execution profile, then press **Ctrl+Enter** to queue the requirement.
4. Advance the discussion and review any proposed designs. Approving the plan opens Tasks. Dispatch ready tasks, verify the result, deliver it and confirm completion after testing.

![Design selection with the requirement queue and team panel](docs/screenshots/collaboration-workbench.png)

## Features

- Use the buttons at either end of the center toolbar to toggle the queue and team panels. Narrow windows show one side panel at a time. Stage links change the view without approving or delivering work.
- Search all requirements by title, description, status or ID, including rows outside the current page. Press **Enter** to open a single match or **Esc** to clear the search.
- Press **Esc** to put a draft aside. Standard requests and hotfixes keep separate drafts. Starting a hotfix shelves the active requirement. Resume it from the shelved group.
- In the discussion editor, **Ctrl+Enter** sends a directive. Each requirement keeps its own unsent text. Failed submissions retain the input. Drafts live in memory and clear on project switch, reload or exit.
- Use **Ctrl+,** for appearance, diagnostics and Godot settings. The **27 Godot tools** are disabled by default.

## Security and privacy

Check role permissions and review candidate changes before delivery. External tools use their own authentication and billing. Collaboration data lives in `%USERPROFILE%\.x-agent\` by default, with project memory under `.x-agent\memory\`. Set `X_AGENT_2_HOME` to override the data root.

## Development

Development and CI currently target Windows. Install Node.js 24+ and Git for Windows. Dependencies and the lockfile live in `apps/desktop`. In PowerShell:

```powershell
git clone https://github.com/Fromlan/X-agent.git
cd X-agent/apps/desktop
npm ci
npm run dev
```

Run checks from `apps/desktop`:

```powershell
npm run typecheck
npm run lint
npm test
npm run test:coverage
npm run build
npm run test:e2e
```

For real Godot integration tests, set `$env:GODOT_BIN` to the absolute path of a Godot 4.7.2 console executable, then run `npm run test:godot`. For documentation changes, also run `npm run doc:drift` and `npm run test:doc-drift` from the repository root.

`apps/desktop` contains the Electron client, `packages/godot-editor-rpc` the Godot addon, and `packages/godot-pi` the native skill package. Read [CLAUDE.md](CLAUDE.md) for architecture and engineering conventions, and [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow.

## Feedback and contributions

Report bugs or suggest features in [Issues](https://github.com/Fromlan/X-agent/issues). Include the app version, Godot version, model, and reproduction steps. Settings → General → Diagnostics and feedback lets you preview or export local diagnostics and copy a feedback summary. Diagnostics exclude conversations, source code, paths, and credentials, and are not uploaded automatically.

PRs are welcome. Discuss larger changes in an issue first, and read the [contributing guide](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md). See the [changelog](CHANGELOG.md) for version history and the [roadmap](docs/roadmap.md) for future plans.

Contact: [fromlan@qq.com](mailto:fromlan@qq.com) · QQ group: `1074500101`

## Credits and license

X-agent is built on [Pi SDK](https://pi.dev), uses [thinking-orbs](https://github.com/JakubAntalik/thinking-orbs) for status animations, and draws its Godot knowledge base from the [official Godot documentation](https://docs.godotengine.org/).

Licensed under the [MIT License](LICENSE).

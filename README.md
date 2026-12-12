# Agent Control

A desktop cockpit for coding agents that speak the [Agent Client Protocol](https://agentclientprotocol.com) (ACP).

Agent Control scans your machine for ACP-compatible agents, shows them as cards, lets you attach each agent to project folders, and drives real agent sessions — streaming responses, tool calls, plans, permissions, terminals — over JSON-RPC on stdio.

![Agents view](docs/agents.png)

## Features

- **Automatic agent detection.** Scans `PATH` (plus the usual npm/bun/homebrew locations) for 29 known ACP agents and any `*-acp` executable. Version probing runs in the background.
- **One-click ACP installation.** The **Available ACP agents** list installs missing agents through the detected package manager (npm, Bun, pnpm, pip, pipx or Homebrew), streaming the installer output live into the setup dialog. Python agents automatically use pip; your preferred manager is honoured for npm packages. Nothing is installed without a click.
- **Voice input.** A microphone button in the composer records a clip and transcribes it into the prompt box. Choose OpenAI, Groq or a local whisper CLI in **Settings**, optionally with auto-send.
- **Light, dark and system themes.** The UI follows the OS by default and can be pinned in **Settings**.
- **Project workspaces.** Create a project by picking any folder with the native folder picker. Projects are per agent and remember their chats.
- **Persistent chats.** Every chat stores its transcript, ACP session id, model/mode selection, and available slash commands. Reopening a chat resumes the agent session (`session/resume`), replays history (`session/load`), or starts a fresh session when the agent cannot resume. **Resume past sessions** with the history button or by typing `/resume`: Agent Control lists the sessions the agent remembers for the folder (`session/list`) and loads the one you pick.
- **Full ACP client.**
  - Session updates: streamed user/agent messages, reasoning, tool calls, plans, notices, usage, mode and config changes, commands.
  - Permissions: inline allow/deny cards, with optional per-agent auto-approve.
  - Client capabilities: `fs/read_text_file`, `fs/write_text_file`, `terminal/create|output|wait_for_exit|kill|release`, `session/set_config_option`, `session/set_mode`, cancel.
- **Model & mode pickers.** Renders whatever `configOptions` the agent advertises (selects and booleans), with a fallback for legacy `modes`.
- **Custom agents.** Register any executable that speaks ACP over stdio, or remove it later.
- **Connection test.** Sends a live `initialize` handshake and shows the agent's identity, protocol version, latency and capabilities.

## Requirements

- Node.js 20+
- npm (or Bun/pnpm/pip if you want automatic installs to use those)
- At least one ACP agent installed — or install one from the app. ACP mode is usually a subcommand/flag, for example:
  - OpenCode: `npm i -g opencode-ai` → `opencode acp`
  - Claude Code: `npm i -g @zed-industries/claude-code-acp`
  - Codex: `npm i -g @zed-industries/codex-acp`
  - Gemini CLI: `npm i -g @google/gemini-cli` → `gemini --acp`
  - See the [ACP agent directory](https://agentclientprotocol.com/get-started/agents) for the full list.
- Optional for voice input: an OpenAI or Groq API key, or a local `whisper`/`whisper.cpp` binary.

## Run

```bash
npm install
npm start
```

Set `AGENT_CONTROL_DEVTOOLS=1` before `npm start` to open DevTools.

Other scripts:

```bash
npm run typecheck     # tsc --noEmit
npm run lint          # oxlint + oxfmt --check
npm run package       # webpack production build + unpacked app in out/
npm run make          # platform installers
```

## How it works

1. **Detection** (`src/main/agents/detect.ts`) resolves each registry command on `PATH`, probes `--version`, and optionally auto-discovers unknown `*-acp` binaries. Results are cached in memory and refreshed on launch, on window focus (throttled), and via **Rescan**.
2. **Installation** (`src/main/agents/installer.ts`) detects npm/Bun/pnpm/pip/pipx/Homebrew, resolves the agent's package to a manager, and runs the install as a child process. Output is streamed to the renderer (`install:event`); a successful install triggers a rescan and probe.
3. **Workspace** (`src/main/store.ts`) persists projects, chats, transcripts, settings and custom agents to `agent-control.json` in Electron's `userData` directory. API keys stay in that file and are never sent to the renderer.
4. **ACP runtime** (`src/main/acp/`) keeps one agent process per agent, multiplexes sessions over it, and routes `session/update` notifications to the right chat. The renderer never touches Node APIs; it talks through a `contextBridge` API in `src/preload.ts`.
5. **Voice** (`src/renderer/voice.ts` + `src/main/transcribe.ts`) records with `MediaRecorder`, sends the clip over IPC, and calls the configured provider (OpenAI-compatible multipart upload or a local CLI). The transcript is inserted into the composer.
6. **UI** (`src/renderer/`) is dependency-free TypeScript. Agent cards → project sidebar → chat panel, with incremental DOM updates during streaming.

### ACP methods

| Direction      | Method                                                                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client → Agent | `initialize`, `session/new`, `session/load`, `session/resume`, `session/list`, `session/prompt`, `session/cancel`, `session/set_config_option`, `session/set_mode`                             |
| Agent → Client | `session/update`, `session/request_permission`, `fs/read_text_file`, `fs/write_text_file`, `terminal/create`, `terminal/output`, `terminal/wait_for_exit`, `terminal/kill`, `terminal/release` |

`session/update` variants rendered by the UI: `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `available_commands_update`, `current_mode_update`, `config_option_update`, `session_info_update`, `usage_update`, `notice`.

Capabilities are negotiated from the agent's `initialize` result: `loadSession` and `sessionCapabilities.resume` decide how a chat reconnects.

## Project layout

```
src/
  main.ts                 Electron entry point / window
  preload.ts              contextBridge API
  shared/types.ts         Types shared by main, preload and renderer
  main/
    app.ts                App controller: scan, snapshot, broadcasting
    ipc.ts                ipcMain handlers
    store.ts              JSON persistence
    agents/
      registry.ts         Built-in ACP agent catalog
      detect.ts           PATH resolution, version probes, ACP handshake probe
      installer.ts        Package-manager installation with streamed logs
      launcher.ts         Cross-platform spawn (handles Windows .cmd shims)
    transcribe.ts         Speech-to-text (OpenAI, Groq, local CLI)
    acp/
      jsonrpc.ts          Newline-delimited JSON-RPC 2.0 peer
      connection.ts       ACP client for one agent process
      manager.ts          Sessions, transcripts, permissions, lifecycle
      terminals.ts        terminal/* implementation
  renderer/
    format.ts             Markdown, icons, modal/toast helpers
    state.ts              Renderer state and selectors
    agents.ts             Agent cards, setup and probe modals
    workspace.ts          Sidebar, projects, chats overview
    chat.ts               Chat transcript, controls, streaming updates
    settings.ts           Appearance, voice and installation preferences
    voice.ts              Microphone capture and transcription glue
  index.css               Design tokens, light/dark themes, layout
  renderer.ts             Entry point, navigation, event wiring
```

## Data and security

- Data lives in `agent-control.json` under Electron's `userData` path (e.g. `%APPDATA%/agent-control` on Windows). Deleting the file resets the app; project folders themselves are never modified by deletion.
- The renderer is sandboxed from Node (`contextIsolation: true`, `nodeIntegration: false`) and only exposes the explicit IPC API.
- Filesystem access requested by an agent is confined to the project folder. Symlinks are not resolved; paths are checked with `path.relative`.
- Terminals are spawned by the client, inherit the app environment, and can be killed per session.
- Permission prompts are always surfaced unless you explicitly enable **Auto-approve** for an agent. Writes that control execution (hooks, settings) are not special-cased — review them.
- Automatic installs only run when you click **Install**; they execute your local package manager and stream its output. Cancelling kills the child process.
- A transcription API key is stored in plain text in `agent-control.json` in your user data folder and is only used by the main process to call the endpoint you configured.
- Agent processes are terminated when the app quits, and idle processes are disposed after 10 minutes.

## Adding a built-in agent

Add an entry to `src/main/agents/registry.ts`:

```ts
{
  id: 'my-agent',
  name: 'My Agent',
  vendor: 'My Company',
  description: 'What it does.',
  glyph: 'MA',
  color: '#7c8cff',
  command: 'my-agent',
  args: ['acp'],
  homepage: 'https://example.com',
  install: { package: 'my-agent', hint: 'npm i -g my-agent' },
  source: 'builtin',
}
```

Add `manager: 'pip'` (or `brew`) when the package does not come from npm; leave it out to let the user's preferred npm-compatible manager win.

The command is resolved on `PATH`; on Windows npm shims such as `my-agent.cmd` are found and launched through `cmd.exe` automatically.

## Troubleshooting

- **Agent not detected:** confirm the command works in a terminal (`my-agent --version`). Packaged apps inherit the desktop session's `PATH`; if the agent lives in a non-standard directory, use **Custom agent** with an absolute path.
- **"Failed to start …":** open the chat's terminal icon (session log) to see the agent's stderr.
- **Agent exits immediately:** some agents require a login first (`opencode auth login`, `claude` auth, …). See the agent's own docs.
- **Resume seems to restart the conversation:** not all agents advertise `session/load` or `session/resume`; the app falls back to a new session but keeps the visible transcript.

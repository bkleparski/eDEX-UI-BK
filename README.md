# EBARTNET-UI

A terminal workspace for macOS. Open a project folder and keep its shells, web pages and agent conversations together. Each workspace has its own terminal list and persistent browser profile.

![Signal dark theme showing a project workspace with source and test terminals side by side](docs/assets/workspace-signal.png)

## Work in a project

Press **⌘N** and choose a local folder. New terminal tabs start there. **⌘D** splits the active terminal and opens another shell in its current directory. Rename a terminal to find it in the workspace sidebar. Select its name to return to that pane.

| Action | macOS shortcut |
| --- | --- |
| Open a workspace from a folder | ⌘N |
| Split the active terminal | ⌘D |
| Close the active pane | ⇧⌘W |
| Focus the workspace browser’s address bar | ⇧⌘B |
| Start a chat in the workspace | ⇧⌘C |
| Open the Herdr sessions panel | ⌘3 |

### Browser and project files

Links from terminals and chats open inside the active workspace. Its browser remembers open pages and the selected tab. Different workspaces keep separate browser profiles, so you can keep project logins apart.

The files panel follows the active shell. With a local zsh prompt, opening a folder in the panel changes the shell’s directory and preserves the command you were editing. During a supported SSH session, the panel can browse remote directories read-only. Source Control lets you inspect changed files and their diffs.

### Agent sessions

Use a direct terminal or attach to a Herdr worker. The Herdr panel shows the agent, directory and state. Selecting a worker focuses its terminal or reconnects it in a new tab. Detaching a terminal leaves the worker running.

Project chats support model selection and attachments. With a configured Codex or Antigravity CLI, you can continue a conversation in the workspace chat with its history. Provider access and Herdr sessions require the corresponding tools and accounts on your Mac.

### System view and themes

The system panel displays live CPU, GPU, memory, disk, network and process data. The screenshots show the same two-pane demo session in **Signal** (above) and **Tron** (below).

![Tron theme showing the workspace sidebar, live telemetry and two terminal panes](docs/assets/workspace-tron.png)

## Run from source

On a Mac with Node.js 22.22.2+ (22.x), 24.15+ (24.x) or 26+ and Xcode Command Line Tools installed:

```sh
git clone https://github.com/bkleparski/eDEX-UI-BK.git
cd eDEX-UI-BK
npm ci
npm start
```

Run `npm test` for lint and unit tests. On Apple Silicon, `npm run dist` builds the macOS package under `dist/`.

[License (MIT)](LICENSE) · [Release history](https://github.com/bkleparski/eDEX-UI-BK/releases)

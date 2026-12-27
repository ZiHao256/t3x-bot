[简体中文](README.md) | **English**

# t3x-bot

An always-on assistant for T3 Code: chat with it, have it hand out tasks to other threads, approve what they ask for, and get the results. Use it inside T3, or connect Telegram or Discord and use it from your phone.

![The Bot section in the sidebar, expanded and folded, and the avatar picker](docs/bot.png)

An extension for [T3 Code Extensions](https://github.com/ZiHao256/t3code-extensions), the unofficial extension host for [T3 Code](https://github.com/pingdotgg/t3code). It needs host 0.15.0 or later. Install it in Settings → Extensions → Browse, or paste `https://github.com/ZiHao256/t3x-bot` into the link field there. "Check for updates" uses this repository's latest release and installs it after you confirm.

**The interface, the bot's messages and its built-in instructions to the agent are in Chinese only.** It has only been tested on macOS. Read [Limitations](#limitations) before installing: the bot lets agents change files and run commands in the projects you allow. The [Chinese README](README.md) covers every feature in more detail.

## Get started

1. In the T3 sidebar, open Bot → the default bot → 设置 (Settings) and add a project under 项目授权 (Allowed projects). You can chat without one, but the bot can't hand out tasks.
2. Click 新对话 (New chat) at the top right and tell it what you want.

To use it from your phone:

- **Telegram**: send `/newbot` to @BotFather, paste the token under 渠道 (Channel) in the bot's settings, and link your account as shown there.
- **Discord**: create an application in the [Developer Portal](https://discord.com/developers/applications), copy the token from its Bot page (Message Content Intent isn't needed), and paste it in the same place. Add the bot to a server you are in, then send it `/start <code>` in a direct message.

## Features

- **Sidebar**: each bot has a row that shows what it is waiting for, what it is doing, or its latest chat. Bots that need you come first, and the section folds into a row of avatars. An avatar can be an emoji, an image, or the picture of the connected Telegram or Discord bot.
- **Tasks**: the bot starts a thread for work that changes files or takes long, in a separate worktree for code, and tells you when it is done. From Telegram or Discord you can then open a PR, merge, keep or discard the changes with buttons.
- **Approvals and questions** arrive as buttons and can be answered on either side.
- **Access per project**: read only, edit files, or edit files and run commands. Tasks started with more access than you gave are stopped.
- **Scheduled tasks**: ask for them in plain words or add them from templates. Unattended runs have a daily count limit and a time limit.
- **Triggers**: webhooks, pull request changes, and comments that start with `/t3` from your own GitHub account.
- **Gmail and Calendar** (read only): search and read mail, new mail notifications, meeting reminders. Uses an app password and the calendar's private iCal address.
- **Muse** (experimental): hand tasks to [Muse](https://muse.ai), Meta's cloud assistant, from a chat with the bot, and let Muse ask read-only questions about the projects you pick. Needs an https address that forwards `/t3x-muse/` to this computer. Sending, buying and deleting must be approved in Muse itself. Setup (in Chinese): [README.md](README.md#和-muse-互相交活试验).
- **Group chats**: people you allow can ask about a copy of one project. They can't change anything.
- **Several bots**, each with its own role, memory, projects and limits. You can let one hand work to another.
- **Other computers** linked in T3 can run tasks too.
- **Files**: send it images and files, and have it send files back.

Commands in Telegram and Discord: `/new`, `/resume`, `/topics` (Telegram only), `/model`, `/compact`, `/status`, `/pending`, `/stop`, `/tasks`, `/projects`, `/github`, `/groups`, `/help`.

## Install with an agent

Paste this to Claude Code, Codex or another coding agent:

```text
Install the "t3x-bot" extension (https://github.com/ZiHao256/t3x-bot) for T3 Code on this computer.
1. Check that T3 Code Extensions v0.15.0 or later is installed (go by the host version shown in Settings → Extensions). If it is missing or older, install or update it first by following the "Install with an agent" section of https://github.com/ZiHao256/t3code-extensions/blob/main/README.en.md, and ask me before quitting T3 Code.
2. Open T3 Code Extensions, go to Settings → Extensions → Browse, and install t3x-bot from the community extensions, or paste https://github.com/ZiHao256/t3x-bot into the link field and click Add. Check that the source in the confirmation is ZiHao256/t3x-bot before confirming.
3. Check under Installed that it is enabled, tell me its version, and check that a "Bot" section appears above the thread list in the sidebar.
Don't enter a Telegram or Discord token for me, and don't ask me to send you one. I'll enter it in the bot's settings myself.
If you can't operate the app's interface, tell me exactly what to click for steps 2 and 3 once step 1 is done.
```

## Limitations

- It runs in T3's background process. While the computer sleeps or T3 is closed it receives nothing; when it is back it handles messages from the last 24 hours.
- Project access applies to the threads the bot starts. The thread you chat with and scheduled runs are limited by their instructions only, and a thread that breaks a limit may run for a few seconds before it is stopped.
- It can only act on requests that ask for approval. Commands you set to "always allow" in Claude Code run without asking, even in read-only projects.
- Agents can still use T3's own tools, such as merging a pull request or commenting on GitHub, whatever the project access is.
- Mail, pull requests, comments and webhook contents are written by others and may try to steer the agent. The instructions tell it not to follow them, but that is not a guarantee.
- Messages and commands pass through Telegram's or Discord's servers without end-to-end encryption.
- Tokens, the Gmail app password and the calendar address are stored in plain text in `~/.t3/t3x-bot/`, readable only by your user. Uninstalling the extension doesn't delete that folder.
- Read-only projects don't work with Codex, which asks for approval even to read files. Use Claude for them.

## Development

- The interface is in `web/`; refresh the extension's card in Settings → Extensions after a change. After changing `src/`, run `npm run build` first, which bundles it into `server.mjs` with [Bun](https://bun.sh).
- `npm test` runs the tests (Node 22+, no npm dependencies) against local stand-ins for Telegram, Discord and T3.
- To try your changes, use Settings → Extensions → Add local extension and choose this repository's folder.

## Release

1. Update the code and `version` in `plugin.json`, run `npm run build` and `npm test`, and commit `server.mjs` along with the rest.
2. Tag that commit `v<version>`, push it with the tag, and publish a GitHub release ("Check for updates" uses the latest release).

## Community

This project takes part in and recognizes the [LINUX DO community](https://linux.do).

## License

[MIT](LICENSE)

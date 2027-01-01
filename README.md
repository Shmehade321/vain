<img src="assets/icon.svg" width="96" height="96" alt="">

# vain

Run several coding agents at once, see what each one is doing, and find out why when one stops.

![A session with four subagents. One is held because the same command failed three times.](docs/images/session.png)

Vain is a desktop app for the [Claude Code](https://code.claude.com) and [Codex](https://github.com/openai/codex) you already have. It runs on your own computer, with your own Claude API key, and your own ChatGPT plan or API key for Codex. It is not made or endorsed by Anthropic or OpenAI.

> **This is a preview.** The token savings are built but not benchmarked, so vain makes no claim about how much they save. See [Benchmark](#benchmark).

## What it does

- **Shows every agent on one timeline.** Taller blocks used more tokens, dashed outlines were trimmed, red failed.
- **Shows what is running.** Subagents, dev servers, test runs and tool servers, with their load, their log and a Stop button.
- **Loads only what a task needs.** As you type, vain picks the skills and tool servers your words mention and tells you why. You can switch any of them.
- **Trims long command output.** The start, the end and every error stay. The agent can open the complete output, and so can you.
- **Holds an agent that goes in circles.** After the same failure three times, vain pauses it before it spends more. Continue, redirect it, or undo its edits. Other agents keep working.
- **Says what went wrong.** Signed out, out of memory, usage limit, lost network, and more, each with the evidence and a next step.
- **Survives a crash.** Agents run in a background service. Closing the window stops nothing, and a session can be resumed after a restart.

Each session works in its own git worktree on its own branch. Vain never pushes or merges.

## Install

You need git, and Claude Code 2.1.326 or Codex 0.180.0 or newer.

There are no signed installers yet. Build it yourself, with Node 22.18 or newer and pnpm:

```sh
git clone https://github.com/Shmehade321/vain && cd vain
pnpm install
pnpm start      # run it
pnpm run package   # make an installer in release/
```

An installer you did not build yourself is stopped by the system the first time, because it is not signed. On macOS, open System Settings, Privacy & Security, and choose Open Anyway. On Windows, choose More info, then Run anyway.

macOS and Windows are the targets. Linux is used for development.

## Your account and your data

- **Claude needs an API key** from the [Claude Console](https://platform.claude.com/settings/keys), or a cloud provider set up in your environment. [Anthropic does not let other apps](https://code.claude.com/docs/en/legal-and-compliance) use a Claude plan without its approval. Max, Ultra and Team plans include [monthly API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) that can pay for the key.
- For Codex you sign in through Codex's own page, or use an API key. Vain never reads the login that Claude Code or Codex saves. It does read your tool server lists from their settings, and shows them with keys hidden.
- The first time you choose Claude, vain downloads Anthropic's Agent SDK from npm and checks that it is the exact release vain was tested with. After that it is not downloaded again until vain needs a newer one.
- API keys are encrypted with your system's credential store and given only to the agent that uses them. **An agent can run commands, and those commands can read its key.** This is also true when you use the agent without vain.
- Nothing is sent to the makers of vain. There is no usage tracking, and vain opens no network port.
- Sessions are stored on your computer in the folder below. They contain what agents read and wrote. Archiving a session deletes them.

| System | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/vain` |
| Windows | `%LOCALAPPDATA%\vain` |
| Linux | `~/.local/share/vain` |

## Limits worth knowing

- By default an agent asks before commands. Claude Code and Codex run some commands that only read without asking, and your own rules for them can allow more. A command you allow can change files anywhere on your computer. Vain holds *file edits* outside the session's folder, not shell commands.
- Undo restores files the agent changed with its edit tools. It does not undo what its commands did or what you have committed, and it leaves a file alone if something else changed it since.
- Claude Code does not let vain trim the output of a command that failed. For Codex, vain sets Codex's own output limit.
- Files git ignores are not in the new copy. Vain offers to copy `.env` files and to run your install command.
- A repository can bring settings that run programs. Vain shows them first and leaves them out until you allow them.

## Benchmark

`bench/` holds 30 small coding tasks with hidden tests. A saving that is on by default may go into a public release only when at least as many tasks pass with it as without it. `pnpm release:check` enforces that.

```sh
pnpm bench --agent claude --model NAME --savings none,all,pick,trim,loop        # shows the plan
pnpm bench --agent claude --model NAME --savings none,all,pick,trim,loop --yes  # uses your key or plan
```

Thirty tasks show a large drop in quality, not a small one.

## More

- [Design](docs/design.md): how it works and why
- [Contributing](CONTRIBUTING.md)

Vain is under the [MIT license](LICENSE). The Claude Agent SDK is not part of vain. Vain downloads it from Anthropic's npm package, and it is under [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance).

Vain is an independent project. OpenAI and Anthropic do not make, sponsor or endorse it. Codex and its icon belong to OpenAI, and Claude Code belongs to Anthropic. The icon in `assets/agents/` only names the product it stands for, is shown unchanged, and is not covered by vain's license.

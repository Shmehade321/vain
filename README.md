<img src="assets/icon.svg" width="96" height="96" alt="">

# vain

Run several coding agents at once, see what each one is doing, and find out why when one stops.

![A session with four subagents. One is held because the same command failed three times.](docs/images/session.png)

Vain is a desktop app for the [Claude Code](https://code.claude.com), [Codex](https://github.com/openai/codex) and [Google Antigravity](https://antigravity.google) you already have. It runs on your own computer, with your own Claude API key, and your own plan or API key for Codex and Antigravity. It is not made or endorsed by Anthropic, OpenAI or Google.

> **This is a beta.** Three ways to save tokens are experimental and off at first. Two saved very little in our first tests, and the third, starting on a smaller model, cost 35% less with Claude and used roughly 66% less of a ChatGPT plan with Codex in our harder tests, which were few. See [Benchmark](#benchmark).

## What it does

- **Shows one clear question at a time.** Each session is a calm conversation. Steps fold into one line, and only what needs you stands out.
- **Opens the code changes beside the conversation.** See every changed file with line numbers, then commit from the same place.
- **Keeps the details one click away.** Subagents, background processes, context use, and a timeline where taller blocks used more tokens, dashed outlines were trimmed and red failed.
- **Shows what is running.** Subagents, dev servers, test runs and tool servers, with their load, their log and a Stop button.
- **Starts small (experimental, off at first).** If the folder has a test command, a session begins on a cheaper setting. Without one, it uses your own model. For Claude that is Sonnet instead of Opus, for Codex GPT-6.1 Terra instead of Astra. When the agent says it is finished, vain runs your test command. If that fails, your own model goes on in the same conversation. If it passes, your own model reads the request and the changes once, and the cheaper one checks and fixes what it finds. You can turn this second look off. Neither catches everything.
- **Loads only what a task needs (experimental, off at first).** As you type, vain picks the skills and tool servers your words mention and tells you why. You can switch any of them. Antigravity always loads everything it has.
- **Trims long command output (experimental, off at first).** The start, the end and every error stay. The agent can open the complete output, and so can you.
- **Holds an agent that goes in circles.** After the same failure three times, vain pauses it before it spends more. Continue, give it a hint, or undo its edits. Other agents keep working.
- **Says what went wrong.** Signed out, out of memory, usage limit, lost network, and more, each with the evidence and a next step.
- **Survives a crash.** Agents run in a background service. Closing the window stops nothing, and a session can be resumed after a restart.

Each session works in its own git worktree on its own branch. Vain never pushes or merges.

## Install

You need git and at least one agent: Claude Code 2.1.326, Codex 0.180.0 or the [Antigravity CLI](https://github.com/google-antigravity/antigravity-cli) 1.6.7, or newer.

Download the installer for macOS or Windows from [Releases](https://github.com/Shmehade321/vain/releases). The installers are not signed, so the system stops them the first time. On macOS, open System Settings, Privacy & Security, and choose Open Anyway. On Windows, choose More info, then Run anyway.

Or build it yourself, with Node 22.18 or newer and pnpm:

```sh
git clone https://github.com/Shmehade321/vain && cd vain
pnpm install
pnpm start      # run it
pnpm run package   # make an installer in release/
```

macOS and Windows are the targets. Linux is used for development.

## Your account and your data

- **Claude needs an API key** from the [Claude Console](https://platform.claude.com/settings/keys), or a cloud provider set up in your environment. [Anthropic does not let other apps](https://code.claude.com/docs/en/legal-and-compliance) use a Claude plan without its approval. Max, Ultra and Team plans include [monthly API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) that can pay for the key.
- For Codex and Antigravity you sign in through the agent's own page, or use an API key. Vain never reads the login an agent saves. It does read your tool server lists from their settings, and shows them with keys hidden.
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

- By default an agent asks before commands. Claude Code and Codex run some commands that only read without asking, and your own rules for them can allow more. A command you allow can change files anywhere on your computer. Vain holds *file edits* outside the session's folder, not shell commands. In Safe auto the agent's own check judges those edits.
- *Safe auto* stops most questions. The agent's own safety check, made by Anthropic or OpenAI, looks at risky steps and blocks the dangerous ones. It uses some extra tokens and can miss things, so do not use it where a mistake cannot be undone. It is not available for Antigravity.
- Undo restores files the agent changed with its edit tools. It does not undo what its commands did or what you have committed, and it leaves a file alone if something else changed it since.
- Claude Code does not let vain trim the output of a command that failed. For Codex, vain sets Codex's own output limit.
- Antigravity gives other apps less control. It always loads the skills and tool servers you gave it, its long output is not trimmed by vain, and its sandbox cannot be used. Refusing a step ends its turn. A subagent can be held only at its next step that needs a yes, and Stop on one subagent refuses its steps and asks the main agent to end it. A subagent waits only 60 seconds for your answer and then goes on without the step; if you allow it later, vain asks for it again. The tokens its subagents use are not reported.
- Vain makes Antigravity ask before every command, tool server call and change, even those you always allow when you use it by itself. For this it keeps a copy of your Antigravity settings, without the rules that allow things, in `~/.gemini/antigravity-cli/vain`. If Antigravity ever goes ahead without asking, vain ends it and shows you the step.
- Files git ignores are not in the new copy. Vain offers to copy `.env` files and to run your install command.
- A repository can bring settings that run programs. Vain shows them first and leaves them out until you allow them. Antigravity cannot leave them out, so it starts only after you allow them.

## Benchmark

`bench/` holds 30 small coding tasks with hidden tests. Starting small, choosing tools and trimming output may be on by default in a public release only when at least as many tasks pass with them as without them. `pnpm release:check` enforces that. Holding a stuck agent and suggesting a new conversation only ask you, so they are on without a result.

So far there are 16 longer sessions, one per task and setting. All passed. With tool choice, trimming and holding on, Claude Code used 0.6% fewer cost-weighted tokens and Codex 4.5% fewer, which is within what chance can do.

Starting small was tried on the four harder tasks. With Claude, 12 of 12 sessions passed with Opus alone and 12 of 12 starting on Sonnet, for 35% less cost. With Codex on a ChatGPT Plus plan, 4 of 4 passed starting on Terra, and they used about 66% less of the plan's limit than Astra alone. These are few runs on small projects, made before the last fixes, and large repositories are not tested.

```sh
pnpm bench --agent claude --model NAME --savings none,all,pick,trim,loop,step        # shows the plan
pnpm bench --agent claude --model NAME --savings none,all,pick,trim,loop,step --yes  # uses your key or plan
```

Thirty tasks show a large drop in quality, not a small one. `--tasks long` runs four longer sessions instead, each a list of six of these tasks. `--tasks hard` runs four tasks with many rules that touch each other, where the tests in the folder cover little, to see what a cheaper start gets wrong and whether vain notices. Neither counts for a release.

`pnpm bench:look --agent claude --model NAME --yes` asks only the second look: 12 finished tasks with a planted mistake that their tests miss, and 4 without one.

## More

- [Design](docs/design.md): how it works and why
- [Contributing](CONTRIBUTING.md)

Vain is under the [MIT license](LICENSE). The Claude Agent SDK is not part of vain. Vain downloads it from Anthropic's npm package, and it is under [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance).

Vain is an independent project. OpenAI, Anthropic and Google do not make, sponsor or endorse it. Codex and its icon belong to OpenAI, Claude Code belongs to Anthropic, and Antigravity and its icon belong to Google. The icons in `assets/agents/` only name the products they stand for, are shown unchanged, and are not covered by vain's license.

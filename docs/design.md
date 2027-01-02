# Vain design

Vain is a free, open-source desktop app for running several coding agents at once. It gives each agent only the context its task needs, pauses an agent that is going in circles, and says exactly what went wrong when one fails.

It answers three complaints: wasted tokens, unexplained crashes and hangs, and slowness.

**Success** means benchmark tasks pass at least as often as without vain, use at least 30% fewer cost-weighted tokens, and every stopped session shows a cause and a way to go on.

**Not in the first version:** phone apps, a hosted service, team features, a code editor, agents other than Claude Code, Codex and Google Antigravity. Vain is a new codebase, not a fork.

## What a person sees

- **Sessions (left):** Needs you, Working, Ready to review. Each row has the agent's icon, the title and one line of status. Agent sign-in and usage at the bottom.
- **Conversation (middle):** the selected agent's messages. Steps between two messages fold into one line, such as "Read 2 files, ran 3 commands", and open to show each. Subagents appear as a list with what each is doing now. Approvals and stop notices dock above the message box, one at a time, while other agents keep working.
- **Changes (right, closed at first):** the changed files, the selected file's changes with line numbers, and the commit. It opens beside the conversation, from the header, from an edit, or from the notice that the work is ready.
- **Details (right, closed at first):** subagents, background processes and the context used. From here the person opens *Context and tools* and the timeline.
- **Timeline (above the conversation, off at first):** one lane per agent on a shared clock. Block height is tokens added (square-root scale), dashed outline is what was trimmed, red is a failure. Arrow keys move along a lane; Enter opens the step.
- **New session:** task, folder, agent, how commands are approved, and the setup step. As you type, vain lists the skills and MCP servers it will load, why, and what they cost, with a switch for each.
- **Settings:** sign-in of Codex and Antigravity, API keys, loop limit, token limit, each saving on or off.

The screen shows the conversation and at most one thing that needs the person. Everything else is one click away.

Rules: dark and light themes with text contrast of at least 4.5:1; every control works from the keyboard with a visible focus ring; state is never shown by color alone; nothing moves under reduced motion; no invented numbers. A figure vain estimates is marked "about", and one it does not know is left out.

## Parts

```
Electron window (Preact) <-IPC-> Electron main <-local socket-> background service -> agent processes
                                                                       |-> git worktrees
                                                                       |-> trimmer (Blood)
```

- **Background service.** One Node process, started detached from the app with Electron's own Node. It owns sessions and agent processes, so closing or crashing the window stops nothing. It exits after 10 minutes only when no window is open and no session is working, held, paused, asking or running a background process.
- **Socket.** A Unix socket or Windows named pipe with newline-delimited JSON. No network port. The address has a random part and lives with a secret in a file only the user can read; both sides prove they know the secret without sending it. Versions are exchanged first: a newer window offers to restart an older service and says how many agents that stops.
- **Event log.** Every session is an append-only `events.jsonl`. State is `reduce(events)`, using the same code in the service and the window. A torn last line is dropped on load.
- **Worktrees.** Each session works in its own git worktree on a `vain/...` branch, started from the current commit. Uncommitted changes in the main folder are not included, and the new-session view says so. A new worktree also lacks ignored files, so vain has a **setup step**, remembered per repo: files to copy (`.env*`, `.claude/settings.local.json`) and a command (suggested from the lockfile, such as `pnpm install`). A failing setup is its own stop cause.
- **Snapshots.** After each step that changes files, vain writes a git commit object under `refs/vain/<session>/<n>`, using a temporary index so the person's index and branch are untouched. Files ignored by git, untracked files over 5 MB, and untracked files that look like secrets are not covered, and vain lists them. They go into a commit only when the person ticks them. While vain works in a session's folder, Git takes its settings from the original repository, never from the `.git` file within the agent's reach. Archive deletes the refs.

## Agents

**Claude Code** is the person's own unmodified install, driven through Anthropic's Agent SDK (`pathToClaudeCodeExecutable`). Neither the SDK nor its bundled copy of Claude Code is shipped. The app downloads the exact SDK release it was built against from Anthropic's npm package, checks its sha512 fingerprint, and keeps it in the data folder. Claude runs on an API key or a cloud provider only, because Anthropic does not let other apps use a person's plan without approval. A plan token in the environment is removed.

**Codex** is the person's own install, driven through `codex app-server`.

**Antigravity** is the person's own install, driven through `agy acp`, the Agent Client Protocol. [Google's terms](https://antigravity.google/terms) (section 6, read on 1 January 2027) permit running the unmodified program through its supported interfaces, and name a third-party window over that protocol as an example. They forbid using its sign-in directly, changing the program, and sharing or reselling access. Vain does none of these.

**Sign-in** happens in the agent's own flow (`claude auth login`, Codex `account/login/start`, Antigravity `authenticate`). An API key for Antigravity is used in a folder of its own (`~/.gemini/antigravity-vain`), because signing in with a key would otherwise replace the person's own sign-in. Vain never reads an agent's saved login. API keys are encrypted by Electron with the operating system's credential store. The window's main process sends a key to the service, which holds it in memory only and passes it only to the agent that needs it. Known key values are replaced with `[key]` before anything is stored or shown. An agent's own shell can still read its key; the README says so. If the service restarts with no window, a session that needs a key waits for the app to open.

**Finding the programs.** Apps opened from the Dock or Start menu get a short PATH, so vain asks the login shell for the real one, resolves Windows `.cmd` shims, and lets the person set a path. Agents get a clean environment without `ELECTRON_*`. Settings shows the program, version and sign-in, and warns when an `ANTHROPIC_API_KEY` already set on the computer would be billed instead of a plan.

**Approvals.** Edits inside the worktree are allowed, except to files that programs obey, such as `.git`, `.claude`, `.codex`, `.agents`, `.vscode` and `.mcp.json`. For commands the person chooses *Ask first* (default), *Safe auto* or *Run in the agent's sandbox*. Claude Code has no sandbox on Windows, and Antigravity's cannot write to a git worktree, so only *Ask first* is offered there; if a sandbox cannot start, the session stops with that reason and offers *Ask first*. The person's own Claude Code and Codex rules still apply; those of a repository do not skip a question. Rules that always allow something in Antigravity do not apply in vain, see below. A card shows the entire command and offers Allow once, Allow for this session, or Deny. Questions and plans from the agent get their own cards. A request vain does not understand is declined and shown, never left hanging.

**Safe auto.** The agent works without a question for each step, and the agent's own safety check decides about risky ones. Vain has no check of its own, because the makers test theirs against their models and keep them up to date. The choice is made at the start and can be switched in the composer: at once in Claude Code, and from the next message on in Codex.

- *Claude Code* runs in its [auto mode](https://code.claude.com/docs/en/permission-modes). Work in the folder goes ahead, and the check judges the rest. When the check cannot run, for example behind a proxy that drops it, vain asks the person. When the model has no such check, vain goes back to *Ask first* and says so. The check also judges edits outside the folder. Vain itself asks before a file tool changes a file that programs obey, and holds such a change outside the folder. Only words the person wrote are marked as theirs, so that the check does not take vain's own messages for a yes.
- *Codex* runs commands in its sandbox, and its [auto-review](https://learn.chatgpt.com/docs/sandboxing/auto-review.md) judges each step that wants to leave it, also edits outside the folder. A check that fails or takes too long counts as a no. After several blocked steps in a row Codex ends the turn, and vain shows the last reason and offers to ask instead. Its sandbox protects `.git`, `.codex` and `.agents`, but not `.vscode`, `.claude` or `.mcp.json`; those changes show only under Changes. The same is true of *Run in the agent's sandbox*.
- *Antigravity* has an auto mode too, but it needs Google's sandbox, which cannot write to a git worktree, and Google does not offer it to every account. Vain's rules that make it ask would also switch it off. So *Safe auto* is not offered there.

In every other mode vain tells Codex by name that the person decides. Without that, Codex lets its own check decide for people who sign in with ChatGPT.

| Need | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| Choose MCP servers | strict MCP config listing only the chosen servers | `mcp_servers.<name>.enabled=false` for the rest | not possible, all are loaded |
| Choose skills | `skillOverrides: off` for the rest | `skills.config` with `enabled=false` for the rest | not possible, all are loaded |
| Hold an agent | the after-tool hook waits, so no further model call is made; works per subagent | `turn/interrupt` on that agent's thread, and on every thread for Pause all | `session/cancel` for the main agent, which also ends its subagents; a subagent waits at its next question |
| Redirect | the hook returns the person's words as added context | new `turn/start` on that thread | new `session/prompt` |
| Message a working subagent | delivered by its next hook | `turn/steer` | through the main agent |
| Message a finished subagent | sent through the main agent, and the box says so | new turn on its thread | sent through the main agent |
| Trim output | after-tool hook replaces the output | `tool_output_token_limit` | Antigravity's own cap |
| Background process logs | the output file named by the tool result | the command item's output | not available |

**Antigravity's limits.** It takes no words while a question is open, so vain keeps them until the answer. A refusal ends its turn, and words typed with the refusal start the next one. It has no call that ends one subagent: vain refuses every step of a stopped subagent and asks the main agent to end it. It does not name the subagent behind a step, so when several start together vain numbers them. It offers only a single yes, so vain itself remembers *Allow for this session*, for exactly that command. It gives a subagent's question only 60 seconds. The card stays open after that, and a late yes makes vain ask for the same step again. It takes a question closed by Pause for a refusal, so vain tells it otherwise on Continue. It reports no tokens for subagents.

**Making Antigravity ask.** Left alone, Antigravity skips the question for whatever the person allows in its `settings.json`, in rules shared with Google's other apps, or through a hook, and it then tells vain only afterwards. Vain therefore starts it with a settings folder of its own (`--cli_dir_name=vain`), where `ask` rules cover every command, tool server call and change. An `ask` rule wins over all the others. The sign-in is found in the same place as before, and vain does not touch it. The rest of the person's settings is copied at each start, with what they forbid, but not what they allow. Vain never changes their own file. As a last defense, a step that completes without a request, or still runs 10 seconds after it began without one, makes vain end the program at once and show that step.

Two limits come from the other agents. Claude Code lets a hook replace only the output of commands that succeed, so failed output is left at Claude Code's own cap. Codex ignores hooks an app supplies until the person trusts them, so vain uses Codex's own output limit there, and the trimmer serves Claude Code only. A subagent someone stopped cannot be resumed directly; vain offers to ask the main agent to restart it.

A session is *Ready to review* only when the main agent has finished **and** no subagent is running.

## Saving tokens

| Saving | What vain does | Safeguard |
| --- | --- | --- |
| Start small, move up when tests fail | Starts on a cheaper setting: Claude Sonnet at medium effort instead of Opus or Fable, or, for Codex, GPT-6.1 Terra instead of GPT Astra. When the agent says it is finished, vain runs the folder's test command itself. If it fails, or the agent goes in circles, the same conversation goes on with the person's own model and effort | Only for folders with a test command. Moves up once, never down. Anyone can move up by hand. What the tests do not cover, only the second look can notice |
| Choose context at the start | Matches the task's words to skill and server names and descriptions, plus what the person chose last time in that repo. No model call. | The list is shown first; anything can be switched on, also later, from the next message. A tool server that a repository brings stays off until the person turns it on, never replaces one of their own, and is off again when its definition changes |
| Trim output | Over 8,000 characters, keeps the first and last lines and every error with the lines around it. Commands that print files or diffs (`cat`, `sed -n`, `git diff`, `git show`, ...) are never trimmed | The full output is saved where the agent may read it without asking; any trimmer fault passes the original through |
| Stop wrong turns | Holds an agent when a command fails 3 times with the same error, before a file tool writes outside its worktree, or when it uses the token limit with no progress | Continue, Redirect or Undo |
| Keep sessions short | Offers a fresh conversation with a short handover when context passes 60% of the model's window | The person edits and approves the handover |

Shell commands are not contained by the outside-folder check; only the agent's sandbox does that. *Progress* is a file changing to content not seen before in the session, reading a file for the first time, or a command passing that last failed. *Cost-weighted tokens* follow the price list of each model (`src/shared/models.ts`): one is the price of one new input token of Claude Opus 5.6 or GPT-6.3 Astra. Models vain does not know count new input ×1, cache writes ×1.25, cache reads ×0.1, output ×5.

**Why starting small.** In eight long Codex runs about half the cost was the code the agent wrote, a quarter re-read context and a quarter new input. Leaving out tools and trimming output only touch the last two, so they saved a few percent. What a token costs touches all three. Claude Code is started again to move up. Its conversation carries over. Its prompt cache does so only when the model stays the same, because each model has a cache of its own, so moving from Sonnet to Opus pays for the history once more.

**First results, Codex, 2027-01-01.** Six pairs of long runs, GPT-6.3 Astra against a start on GPT-6.2 Sol: 64% less by price per token, but 5 of 6 passed instead of 6 of 6, and no run moved up, because the repository's own tests did not notice the mistake. On a ChatGPT Plus plan it saved almost nothing: the 5-hour limit moved about as much for both. OpenAI's [plan table](https://learn.chatgpt.com/docs/pricing) says the same, 18 to 150 messages with Astra and 17 to 180 with Sol. 

One run each of the four long tasks with two other starts, in a fresh 5-hour limit: GPT-6.1 Terra passed 4 of 4, cost 90% less by price, and moved the limit from 0% to 3%. Astra had moved it about 2 points for each run earlier that day, so Terra used roughly 60% less of the plan. GPT-6 Luna did not move it visibly, but failed the same task as Sol. So Terra is where vain starts Codex. These are whole percentages and single runs, so they show a direction, not a number to promise.

**First results, Claude, 2027-01-01.** Eight runs each of the long tasks against Opus 5.6: starting on Sonnet 5.6 at medium effort cost 59.0% less by price, starting on Opus at low effort 5.8% less. All 24 runs passed and none moved up. Sonnet costs half as much for every kind of token, and the other 9 points are less use. These tasks are easy, so this says that Sonnet can do easy work, not that vain catches its mistakes.

**Second look.** Tests miss what nobody wrote a test for, as the failed run above shows. So when the check passes, the person's own model and effort get one question in a separate conversation: the words of the request and the changes, with no tools, no skills, no history and only one line of instructions (`src/service/review.ts`, `bare` in `RunOptions`). If it answers with anything but OK, the cheaper model gets that answer, checks it against the code and fixes what is right about it, and the test command runs again. The session moves up only when that fails. Each message of the person gets one look at most. The look has its own count, shown as a subagent, and is part of the session's use. It can be switched off in Settings.

**What the first version of it cost.** In twelve runs each of the harder tasks, a Sonnet start with a second look passed 12 of 12, as Opus alone did, but cost only 12.8% less. Sonnet's own work was 39% of what Opus alone costs. The rest was the look: it started as a whole agent, about 32,000 tokens of instructions and tools before the question, and both times it found something the session moved up although the files were already right. The start is now about 15 times smaller for Claude and half as big for Codex, and a finding no longer moves the session up.

**What it costs and finds now.** The same harder tasks:

| | Passed | Against the person's own model alone |
|---|---|---|
| Claude, Sonnet start, Opus 5.6 looks, 12 runs | 12 of 12 | 35.4% less by price (741k against 1,148k) |
| Codex, Terra start, GPT-6.3 Astra looks, 4 runs | 4 of 4 | 83% less by price, 5 points of a Plus plan's 5-hour limit against 13 and 16 |

No run left a mistake that the hidden tests found, so `pnpm bench:look` asks about finished work with a planted one. Opus and Astra each named 12 of 12 that the folder's tests miss. Both also found two real faults in the benchmark's own answer for the filter task. Opus raised nothing else on right answers; Astra named far-fetched cases, such as amounts too large for exact numbers. That costs one short pass of the cheaper model. What is still unproven: larger repositories, where the request and the changes alone say less, and how well the cheaper model fixes what was found.

**Release rule.** `bench/` holds 30 small coding tasks with hidden tests. Each can be run with no savings, all savings, or one saving at a time, three times each. Thirty tasks reveal large quality drops, not small ones. `pnpm release:check` refuses a public release while starting small, choosing tools or trimming output is on by default, alone or together, without a stored result showing at least as many passes. All three are off and marked experimental. Holding a stuck agent and suggesting a new conversation only ask the person, so they are on without a result. Preview builds are exempt.

## Explaining failures

Every stop has a named cause, a sentence, evidence, and at least one action: exited, out of memory, killed, signed out, usage limit, network lost, could not start, same failure repeated, write outside the folder, token limit, setup failed, vain restarted, unknown. When vain cannot tell, it says so and shows the last output. An agent with no activity for two minutes is marked quiet with the command it waits on; it is not stopped.

Out of memory is claimed only with evidence (a heap error, or a kill while free memory was low). Otherwise it says the system killed it.

**Repository settings.** A repository can bring settings that run programs or let commands through: Claude Code hooks, environment, plugins, skills with their own permissions, anything in `.codex`, and anything but skills, rules and workflows in `.agents` and its other spellings. Vain lists them before the session starts and leaves them out until the person allows them. The answer covers exactly what was listed, so a change asks again. Without them, Claude Code still gets the written instructions in `CLAUDE.md`. Antigravity runs them at once and has no way to leave them out, so without permission its session does not start.

**Pause and Stop.** *Pause all* also holds agents that would wake later, until *Continue*. *Stop* also covers the setup command and a start that is under way. It ends everything the agent started, also programs that cut themselves loose, which it knows by a mark in the environment they inherit. On Windows, Git Bash hides the parent of what it starts, so vain asks Git Bash. If the system cannot list its programs, vain ends the agent itself and says that something may still run.

**Undo** works on a held or finished agent and restores the files its *file tools* edited. Agents share a worktree, so vain compares hashes from before and after each edit. A file is left alone, and named, if anything else changed it after that agent's first edit. Changes made by shell commands are not attributed and not undone. A commit ends what Undo covers. A snapshot is taken first and stays in Git until the session is archived.

**Refused sign-in.** Claude Code retries a refused key ten times over several minutes. Vain stops it at the third refusal, and at once for a usage limit.

**After a service crash**, the new service first ends any agent processes the old one left behind (checking start times, so a reused process id is safe), because an orphan would otherwise lose its holds and keep editing. Sessions then show *Vain restarted*, with the subagents that were cut off, and Resume continues the main agent's own conversation. Messages are logged before they are sent, and one that never reached the agent is shown as unsent rather than sent twice.

## Finishing a session

Changes shows the diff against the starting commit. *Commit* commits the worktree to its branch, is unavailable while agents work, never waits on a hidden prompt, and then shows the branch name and the merge command to copy. *Archive* removes the worktree and the session's history and keeps the branch. It first names what would be lost (work in progress, uncommitted changes, commits on no branch, files Git ignores) and goes on only when the person confirms. Vain never pushes or merges.

## Speed targets

Window usable within 1.5 s, switching sessions under 100 ms, typing unaffected by ten running sessions. The end-to-end test measures all three.

## Platforms

macOS and Windows, with Linux used for development and tests. The trimmer is written in Blood for Apple Silicon Macs and Linux x64. Windows and Intel Macs use a TypeScript version held to the same test cases, since Blood does not support them well yet. Installers are unsigned until the project has signing certificates. The automatic checks build them and run a session inside the packaged app on all three systems.

## Changed from the mockup

- Failed command output shows no trimming for Claude Code, because it cannot be replaced.
- *Healthy* and *nobody is reading it* are gone: vain knows only that a process is running, and its load.
- *Resume with 2 test workers* becomes Resume plus a suggested message.
- Token heights for single steps are estimates and say so. Plan usage appears only when the agent reports it. No daily cost for Codex keys.

## Showing agent output safely

Output is untrusted. It is rendered as text with a small Markdown subset built as elements, never as HTML. Links open only for http and https, after showing the full address. Terminal codes are stripped and hidden or right-to-left characters are made visible in commands. Fonts are bundled.

## Open points

- Ask Anthropic for approval to offer Claude plan sign-in, and for a word on downloading the SDK at first use. Until then Claude needs an API key.
- Blood is pre-alpha; vain pins 0.0.27.
- Licence MIT. No usage tracking.

# Changes

## 0.1.0-beta.2

The first public beta. Run Claude, Codex and Google Antigravity side by side, see what each one is doing, and find out why when one stops.

### What you need

- macOS on Apple Silicon or Intel, or Windows. macOS on Apple Silicon has been used with real accounts. Windows and Intel Macs have not been tried by hand yet. The automatic checks run a session in the finished app on both.
- git, and at least one of Claude Code 2.1.326, Codex 0.180.0 or the Antigravity CLI 1.6.7, or newer.
- **For Claude, an API key.** Anthropic does not let other apps use a Claude plan without its approval. Max, Ultra and Team plans include [monthly API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) that can pay for it.
- For Codex and Antigravity, your own plan or an API key.

The first time you choose Claude, vain downloads Anthropic's Agent SDK from npm. It is not part of vain and is under Anthropic's terms.

### Following the work

- **The conversation is the main view.** Finished steps fold into one line, and what needs your answer stands out.
- **Changes open beside it.** You see each changed file with line numbers and can commit from the same place.
- **The rest is under Details:** subagents, background processes, context use with the cost when the agent reports it, and a timeline that you can turn on.
- When an agent is held because it repeats a failure, you can let it continue, give it a hint, or undo its edits.

### Saving tokens

**Start small** begins a session on a cheaper model, for example Sonnet instead of Opus, or GPT-6.1 Terra instead of Astra. Vain then runs your test command. If it fails, your own model goes on in the same conversation. If it passes, your own model reads the changes once, and the cheaper one checks and fixes what it finds. It is experimental and off at first. Turn it on in Settings. It needs a folder with a test command, and it does not work with Antigravity.

What we measured on four harder coding tasks:

| | With your own model alone | Starting small | Saved |
| --- | --- | --- | --- |
| Claude, from Opus 5.6 | 12 of 12 sessions passed | 12 of 12 passed | 35% of the cost |
| Codex on a ChatGPT Plus plan, from GPT-6.3 Astra | 8 of 8 passed | 4 of 4 passed | about 66% of the plan's limit |

These are few runs on small test projects, made before the last fixes to this version. Large repositories are not tested, and your savings can be smaller. A cheaper model can also make mistakes that neither your tests nor the second look notice.

Vain can also choose the tools for each task and trim long command output. Both are experimental and off at first: in 16 longer test sessions they saved 0.6% with Claude and 4.5% with Codex, which is within what chance can do. Vain does hold an agent that repeats the same failure three times, and asks you how to go on.

### Working without a question for each step

**Safe auto** lets Claude Code and Codex work without asking you each time. Their own safety checks look at risky steps and block the ones they find too risky, and vain shows what was blocked and why. Choose it when you start a session, or switch it on and off while the session runs. Vain still asks when a check is not available, and before Claude changes files that programs obey, such as `.vscode`. "Ask me first" stays the default. Antigravity does not have it in vain.

### Known limits

- **The installers are not signed.** macOS and Windows stop them the first time. The README says how to open them. After an update, macOS may also ask whether vain may use your Keychain, where your API keys are. Choose Always Allow.
- **Antigravity gives vain less control.** It always loads every skill and tool server it has, vain cannot trim its output, it has no sandbox in vain, and refusing a step ends its turn. It starts your tool servers again for each session.
- **Safe auto is not a guarantee.** The checks are made by Anthropic and OpenAI and can be wrong. In our sessions with real accounts they blocked nothing, so we have seen a blocked step only with a stand-in model. Claude Haiku 4.5 has no such check, so vain asks you there.
- **Undo covers edits, not commands.** It restores files an agent changed with its edit tools, not what its commands did.
- **Approval is per step, not a wall.** A command you allow can change files anywhere on your computer.

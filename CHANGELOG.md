# Changes

## 0.1.0-beta.1 (not released yet)

The first public beta. Run Claude, Codex and Google Antigravity side by side, see what each one is doing, and find out why when one stops.

### What you need

- macOS on Apple Silicon or Intel, or Windows. macOS on Apple Silicon has been used with real accounts. Windows and Intel Macs have not been tried by hand yet. The automatic checks run a session in the finished app on both.
- git, and at least one of Claude Code 2.1.326, Codex 0.180.0 or the Antigravity CLI 1.6.7, or newer.
- **For Claude, an API key.** Anthropic does not let other apps use a Claude plan without its approval. Max, Ultra and Team plans include [monthly API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) that can pay for it.
- For Codex and Antigravity, your own plan or an API key.

The first time you choose Claude, vain downloads Anthropic's Agent SDK from npm. It is not part of vain and is under Anthropic's terms.

### Saving tokens

Vain can choose the tools for each task and trim long command output. Both are experimental and off at first: in 16 longer test sessions all savings together saved 0.6% with Claude and 4.5% with Codex. Vain does hold an agent that repeats the same failure three times, and asks you how to go on.

### Known limits

- **The installers are not signed.** macOS and Windows stop them the first time. The README says how to open them.
- **Antigravity gives vain less control.** It always loads every skill and tool server it has, vain cannot trim its output, it has no sandbox in vain, and refusing a step ends its turn. It starts your tool servers again for each session.
- **Undo covers edits, not commands.** It restores files an agent changed with its edit tools, not what its commands did.
- **Approval is per step, not a wall.** A command you allow can change files anywhere on your computer.

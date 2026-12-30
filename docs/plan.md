# Vain First Version Implementation Plan

> This is the plan as it was before the build, kept for the record. Names in the code differ in places; `docs/design.md` is kept up to date.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** a working desktop app that runs, explains, pauses and resumes several Claude Code and Codex sessions with less wasted context.

**Architecture:** an Electron window talks over a local socket to a detached Node service. The service owns agent processes and an append-only event log per session; service and window share one reducer.

**Tech stack:** TypeScript (strict), Electron, Preact, esbuild, vitest, Playwright, `@anthropic-ai/claude-agent-sdk`, Blood 0.0.27, electron-builder, pnpm.

**Spec:** `docs/design.md`

## Global constraints

- Never read an agent's saved login. API keys stay out of logs, events and the window.
- No network port, no telemetry, no push or merge.
- Text contrast at least 4.5:1; focus always visible; state never by color alone; smallest text 12px.
- Estimates say "about"; unknown figures are omitted.
- Defaults: 3 identical failures; 200,000 cost-weighted tokens without progress; quiet after 120 s; trim above 8,000 characters; handover at 60% of the window; service exits after 10 idle minutes.
- `renderer`: context isolation on, node integration off, sandbox on, strict CSP, navigation and new windows blocked.

## Review focus

1. The service dies mid-step: on restart the session says "Vain restarted" and Resume continues it. (Task 5)
2. A repo with no commits, or a folder that is not a repo: a clear message, no half-made session. (Task 3)
3. Agent missing, signed out or too old: named cause with the fix, never an endless spinner. (Task 5)
4. Two agents edit the same file, then one is undone: the other's work survives and the person is told. (Task 3)
5. Paths and commands with spaces, quotes and non-ASCII text; Windows paths. (Tasks 3, 4, 6)

## Files

```
src/shared/  events.ts state.ts protocol.ts picker.ts format.ts settings.ts
src/service/ main.ts server.ts manager.ts store.ts git.ts detector.ts causes.ts trim.ts procs.ts catalog.ts paths.ts handover.ts
src/service/agents/ types.ts claude.ts codex.ts rpc.ts
src/app/     main.ts preload.ts client.ts keys.ts
src/ui/      index.html main.tsx store.ts styles.css app.tsx sidebar.tsx timeline.tsx transcript.tsx dock.tsx activity.tsx new-session.tsx settings.tsx bits.tsx
trimmer/     Blood package
bench/       tasks.ts run.ts results.json
scripts/     build.mjs release-check.mjs
test/        fakes/{anthropic,openai}.ts unit/ integration/ e2e/
```

### Task 1: Events and state

`src/shared/events.ts`, `state.ts`, `format.ts`, `settings.ts`

Produces: `VainEvent` (union, each `{seq:number,t:number,type:string,...}`), `SessionState`, `reduce(s: SessionState|undefined, e: VainEvent): SessionState`, `sessionGroup(s): 'needs'|'working'|'ready'`, `statusLine(s): string`.

Event types: `created, agent, agentState, item, itemDone, usage, snapshot, ask, answered, stop, cleared, native, kit, handover, restarted, limits, committed, archived, title`.

- [x] Tests: a subagent stop puts the session in `needs` while other agents stay `work`; `cleared` returns it to `working`; an unanswered `ask` is `needs`; `itemDone` for an unknown item is ignored; the reducer never mutates its input.
- [x] Implement, run `pnpm vitest run test/unit/state.test.ts`, commit.

### Task 2: Store

`src/service/store.ts`: `class Store { constructor(dir); append(id, event): VainEvent; load(): Map<string, SessionState>; saveOutput(id,item,text): string; readOutput(id,item): string }`

- [x] Tests: state survives a reload; a torn last line is dropped and the next append starts a clean line; one corrupt session does not stop the others loading; files are mode 0600.

### Task 3: Git

`src/service/git.ts`: `checkRepo(path): Promise<{root,head,branch,dirty:number}>` throwing `UserError`; `addWorktree(root,id,slug,dir)`; `class Snapshots { take(label): Promise<{n,commit,files}|null>; undoAgent(edits, laterOthers): Promise<{restored:string[],left:string[]}> }`; `diff(dir,base): Promise<FileDiff[]>`; `commit(dir,message)`; `removeWorktree(...)`.

- [x] Tests in temporary repos: not a repo; no commits; snapshot leaves index, HEAD and status unchanged; new, changed, deleted, renamed and binary files; names with spaces, quotes and non-ASCII; undo restores deleted and removes created files; undo leaves a file another agent changed later; archive refuses with uncommitted changes.

### Task 4: Trimmer

`trimmer/` (Blood): reads stdin, writes the trimmed text. `src/service/trim.ts`: `trim(text, savedPath): Promise<{text, trimmed: boolean}>`.

The same cases (`trimmer/cases.json`) run against the Blood program and `trimText()` in TypeScript.

Rule: under the limit, unchanged. Otherwise keep the first 20 and last 40 lines, every line containing `error`, `fail`, `fatal`, `panic`, `exception`, `traceback`, `warning:` or `✗` (case-insensitive) with 2 lines each side, up to 120 such lines, and `[... N lines left out ...]` for each gap. One huge line keeps its first and last 1,000 characters.

- [x] Blood tests for each clause. TypeScript tests: missing binary, non-zero exit, 3-second timeout and empty output all return the original; result longer than the original returns the original; the saved path is named in the result.

### Task 5: Agents, detector and manager

Built in three parts, each with its own real-program tests: 5a Claude Code, 5b Codex, 5c crash and resume.

`agents/types.ts`: `interface AgentRun { send(text); holdAll(); release(agent, text?); stopAgent(agent); stop(); setKit(kit); pid }` and `AgentHooks { emit(event); beforeStep(agent, step); afterStep(agent, step): Promise<string|undefined>; ask(...); exited(info) }`.

`detector.ts`: `class Detector { failed(agent, command, output): Loop|null; passed(agent, command); changed(agent, hashes); used(agent, usage): boolean }`, `signature(output): string`.
`causes.ts`: `explain(exit: {code,signal,stderr,lastError,freeMemory}): Stop`.
`manager.ts`: `class Manager { create, send, pause, resume, resolve, answer, stopAgent, setKit, commit, archive, handover, output }`.

- [x] Unit tests: same failure with different timings, addresses and temp paths has one signature; different failures do not; a pass resets; per agent; OOM only with evidence.
- [x] Integration tests with the real `claude` and `codex` programs and stand-in model servers: a full turn with a subagent; three identical failures hold one subagent while another continues, then Continue, Redirect (the words reach that agent) and Undo; approval allow and deny; write outside the worktree held; output trimmed and saved; only chosen MCP servers and skills load; missing binary; HTTP 401, 429 and dropped connection give their causes; `SIGKILL` of the agent; service killed mid-turn: no orphan survives, nothing is written or called afterwards, and Resume works; Codex Pause all stops child threads too; the session is not Ready while a subagent runs; a hook abort counts as a lost hold and stops the agent; key values never appear on disk; an unknown request is declined.

### Task 6: Processes, catalog and picker

`procs.ts`: `listTree(pid): Promise<Proc[]>`, `stopTree(pid)`, `parsePs(text)`, `parseWindows(json)`. `catalog.ts`: `catalog(agent, repo): Promise<KitItem[]>`. `shared/picker.ts`: `pick(text, items, remembered): KitChoice[]`.

- [x] Tests: `flaky checkout test` picks Playwright; `add a column` picks Postgres; `contest` does not match `test`; remembered choices win; reason text names the matched word; parsers on recorded macOS, Linux and Windows output; a real child tree is listed and stopped.

### Task 7: Socket and service

`server.ts`, `main.ts`, `paths.ts`.

- [x] Tests: wrong token is refused; two services cannot run at once; a client that disconnects does not stop a session; idle exit; malformed JSON closes only that client; a slow client cannot grow memory without bound.

### Task 8: Window

`src/app`, `src/ui`. Follows the approved mockup. Views: session, new session, settings, empty state.

- [x] End-to-end tests in Electron with real agents and stand-in models: create a session, watch subagents and processes, answer an approval, resolve a loop, reply, view a step's full output, review and commit changes, archive, change theme, kill the service and recover, keyboard-only pass, contrast in both themes, speed targets, no page errors.

### Task 9: Benchmark, packaging, docs

- [x] `src/service/find.ts`: login-shell PATH with a timeout, `.cmd` shims, manual path, version check, clean environment. `setup.ts`: copy files and run the setup command.
- [x] 30 tasks, each proven to fail before and pass with its reference answer. Runner with `--savings none|all|trim|pick|loop`, `--runs 3`, resumable. `release:check`.
- [x] electron-builder for macOS and Windows; CI on Linux, macOS and Windows; README, CONTRIBUTING, LICENSE.
- [ ] Final whole-branch review by a fresh reviewer; fix; screenshots.

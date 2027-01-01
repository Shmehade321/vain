# Contributing

```sh
pnpm install
pnpm start        # build and open the app
pnpm typecheck
pnpm test         # unit tests, about a minute
pnpm test:agents  # drives the real claude, codex and agy programs against a stand-in model
pnpm test:e2e     # clicks through the real app
```

`test:agents` and `test:e2e` need all three programs on your PATH. They use temporary folders and a stand-in model on your computer, never your account.

## Where things are

| Folder | What it holds |
| --- | --- |
| `src/shared` | Events, the state made from them, and rules used on both sides |
| `src/service` | The background service: agents, git, snapshots, trimming, loop detection |
| `src/app` | Electron's main process |
| `src/ui` | The window |
| `trimmer` | The output trimmer in Blood |
| `bench` | The benchmark |

## The trimmer

`trimmer/trim.blood` and `src/service/trim.ts` do the same thing. Blood is used on Apple Silicon Macs and Linux x64, TypeScript everywhere else and whenever the Blood program fails. Change both, and add a case to `trimmer/cases.ts`; the tests compare them byte for byte.

You need [Blood](https://github.com/anomalyco/blood) 0.0.27 only to change the trimmer. `pnpm trimmer` tests and builds it.

## Rules

- Never claim a number that was not measured. Mark estimates with "about".
- Never read or copy an agent's saved login.
- Every stop has a cause, evidence and something to do next.
- Text has a contrast of at least 4.5:1, and every control works from the keyboard. The end-to-end tests check both.
- A new way to save tokens needs a benchmark result before it is on by default in a release.

The app icon is drawn in `src/ui/mark.ts` and `scripts/icon.mjs`. `pnpm icon` writes it in every format; commit the files in `assets`.

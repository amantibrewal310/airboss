# Notes for coding agents

Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it covers the checks, the module lifecycle and releases.

## Disk use

Every worktree builds its own `target/`, a few GB each, and parallel tasks have filled the disk before.

- Build in the `target/` of the worktree you are in. Do not set `CARGO_TARGET_DIR` or `--target-dir` to a new folder (scratch, `/tmp`, a "verify" copy): a fresh target is a full rebuild.
- Do not copy the repo to build a second checkout. Use the worktree you have.
- If you did build somewhere else, delete that folder before you finish.
- Release builds (`release-build.sh`, `measure.sh`) add a second full build under `target/release/`. Run them only when the task needs them.

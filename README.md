# Worktree Lookup for Herdr

Browse local Git worktrees, find checkouts unused in Herdr, and review individual removals.

## Install

Follow [SETUP.md](SETUP.md) for manual setup, or give this prompt to a coding agent running on the computer with Herdr:

> Read https://raw.githubusercontent.com/sgoridotla1/herdr-worktree-lookup/main/SETUP.md and set up Worktree Lookup in my Herdr app.

## Browse and clean up

- **Current repo** lists the local worktrees registered to the current space's repository.
- **All repos** scans local Herdr folders and common project and worktree directories. Use **Add folder** to include another location.
- **Group by repo** places the current repo first.
- **Unused in Herdr** surfaces linked checkouts to review.
- Each row shows the worktree directory's disk usage, including ignored files. A directory's size includes worktrees nested inside it.
- **Inspect** lists modified and untracked paths. **Open tab** starts a terminal in that checkout so you can review the full Git status and diffs.
- **Confirm removal** appears for clean checkouts eligible for removal. Git preserves the branch, and ignored files in the checkout can be deleted.
- **Manage with agent** opens a local Herdr agent tab with the current scope, search, selected worktree, and a bundled cleanup skill. The agent reviews candidates and asks which paths to remove. The launcher uses the focused agent type when available, followed by Codex or another installed agent.

Removal checks for active Herdr terminals and spaces, local changes, untracked files, locks, and detached commits that have no ref. Main checkouts and worktrees in the default dev3 and Codex worktree directories are protected.

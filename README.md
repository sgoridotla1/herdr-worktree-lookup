# Worktree Lookup for Herdr

Browse local Git worktrees, find checkouts unused in Herdr, and review individual removals.

## Install

Requires the Herdr desktop app, Git, and Python 3.9 or newer on Herdr's local command path.

Clone into the Herdr mods directory using the exact folder name shown below. For a custom Herdr app home, use its mods directory.

```sh
git clone https://github.com/sgoridotla1/herdr-worktree-lookup.git \
  ~/.config/herdr-app/mods/worktree-lookup
```

Open the command palette and select **Worktree Lookup**. To add a tab to the selected space, run:

```sh
herdr-app do tab.new --name Worktrees --mod worktree-lookup
```

## Browse and clean up

- **Current repo** lists the local worktrees registered to the current space's repository.
- **All repos** scans local Herdr folders and common project and worktree directories. Use **Add folder** to include another location.
- **Group by repo** places the current repo first.
- **Unused in Herdr** surfaces linked checkouts to review. Confirm an individual removal to run Git's standard worktree removal. Git preserves the branch, and ignored files in the checkout can be deleted.

Removal checks for active Herdr terminals and spaces, local changes, untracked files, locks, and detached commits that have no ref. Main checkouts and worktrees in the default dev3 and Codex worktree directories are protected.

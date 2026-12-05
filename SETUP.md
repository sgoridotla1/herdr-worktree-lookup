# Set up Worktree Lookup in Herdr

Install this mod on the computer running the Herdr desktop app. If you are following these instructions as a coding agent, run the applicable steps and report the result to the user.

## Check requirements

Start Herdr once so its configuration directory exists. Check that Herdr, Git, and Python are available. Python 3.9 or newer is required.

```sh
herdr-app status
git --version
python3 --version
```

## Install or update

Use the running window’s Herdr app home. It defaults to `~/.config/herdr-app`. If the window was started with a custom `HERDR_APP_HOME`, use that same value in the terminal.

For a fresh installation, clone the repository into a folder named `worktree-lookup`:

```sh
herdr_mods="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods"
mkdir -p "$herdr_mods"
git clone https://github.com/sgoridotla1/herdr-worktree-lookup.git "$herdr_mods/worktree-lookup"
```

If the destination already exists, check whether it is a clone of this repository and inspect its working state. For a clean clone with the matching remote, update with `git -C "$herdr_mods/worktree-lookup" pull --ff-only`. If it is a manually installed copy or has local edits, ask before replacing those files.

## Open and verify

Run the native mod checker:

```sh
herdr-app check "$herdr_mods/worktree-lookup"
```

In Herdr’s command palette, search for **Worktree Lookup**. To keep it as a tab, select the desired space and run this command once:

```sh
herdr-app do tab.new --name Worktrees --mod worktree-lookup
```

In a space that has a local Git repository, **Current repo** should list its checkouts. **All repos** should let you browse the wider inventory and show the **Group by repo** toggle. Verify setup by browsing the list.

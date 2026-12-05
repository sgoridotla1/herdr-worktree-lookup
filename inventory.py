"""List local Git worktrees and remove a single reviewed checkout."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys

HOME = Path.home()
MANAGED = (HOME / ".dev3.0/worktrees", HOME / ".codex/worktrees")
SKIP = {".git", "node_modules", ".yarn", ".venv", ".cache", "target", ".next", ".turbo", "__pycache__"}


def command(args, cwd=None):
    result = subprocess.run(args, cwd=cwd, capture_output=True, timeout=20)
    if result.returncode:
        raise ValueError(os.fsdecode(result.stderr).strip() or f"{args[0]} failed.")
    return os.fsdecode(result.stdout)


def git(folder, *args):
    return command(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", *args], folder)


def live_folders(folders):
    active = {Path(folder).resolve() for folder in folders}
    for terminal in json.loads(command(["hc", "ls", "--json"]))["terminals"]:
        if terminal.get("machine"):
            continue
        for folder in (terminal.get("cwd"), (terminal.get("foreground") or {}).get("cwd")):
            if folder:
                active.add(Path(folder).resolve())
    return active


def checkouts(repo):
    output = git(repo, "worktree", "list", "--porcelain", "-z")
    for index, record in enumerate(output.rstrip("\0").split("\0\0")):
        fields = dict(field.partition(" ")[::2] for field in record.split("\0"))
        if "worktree" not in fields:
            continue
        path = Path(fields["worktree"])
        resolved = path.resolve()
        yield {
            "path": str(path), "repo": str(repo),
            "branch": fields.get("branch", "").removeprefix("refs/heads/"),
            "head": fields.get("HEAD", ""), "main": index == 0,
            "bare": "bare" in fields, "locked": "locked" in fields,
            "missing": "prunable" in fields or not path.is_dir(),
            "managed": next((root.parent.name for root in MANAGED if resolved.is_relative_to(root.resolve())), ""),
        }


def inventory(roots, folders, current_folders=(), current_only=False):
    errors = []
    live_available = True
    try:
        active = live_folders(folders)
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        errors.append(f"Herdr terminal state: {error}")
        active = {Path(folder).resolve() for folder in folders}
        live_available = False
    repos = set()
    rows = {}

    def inspect(folder, report_error=False):
        try:
            common = git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir").rstrip("\n")
            if common not in repos:
                items = list(checkouts(folder))
                # Store the common Git directory so removal never runs from the target.
                for row in items:
                    row["repo"] = common
                    rows[row["path"]] = row
                repos.add(common)
            return common
        except (ValueError, OSError, subprocess.SubprocessError) as error:
            if report_error:
                errors.append(f"{folder}: {error}")
            return None

    current_repo = None
    for folder in current_folders:
        current_repo = inspect(folder)
        if current_repo:
            break

    def report_walk_error(error):
        if not isinstance(error, FileNotFoundError):
            errors.append(str(error))

    if not current_only:
        for folder in active:
            if folder.is_dir():
                inspect(folder)

        for root in dict.fromkeys(Path(root).expanduser().resolve() for root in roots):
            for folder, dirs, files in os.walk(root, onerror=report_walk_error):
                if ".git" in dirs or ".git" in files:
                    inspect(folder, True)
                elif {"HEAD", "config"}.issubset(files) and {"objects", "refs"}.issubset(dirs):
                    inspect(folder, True)
                    dirs.clear()
                dirs[:] = [name for name in dirs if name not in SKIP]

    for row in rows.values():
        path = Path(row["path"]).resolve()
        row["active"] = any(folder.is_relative_to(path) for folder in active)
        row["liveAvailable"] = live_available
    return {
        "rows": sorted(rows.values(), key=lambda row: (row["main"], row["path"].casefold())),
        "errors": errors,
        "currentRepo": current_repo,
    }


def worktree_status(path):
    return git(path, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")


def disk_usage(paths):
    def measure(path):
        try:
            # One invocation per checkout keeps hard-link accounting independent.
            kibibytes = int(command(["du", "-skx", str(Path(path).resolve())]).partition("\t")[0])
            return path, kibibytes * 1024
        except (ValueError, OSError, subprocess.SubprocessError):
            return path, None

    with ThreadPoolExecutor(max_workers=4) as pool:
        return {"bytesByPath": dict(pool.map(measure, paths))}


def inspect_worktree(path):
    checkout = Path(path).resolve()
    top = Path(git(checkout, "rev-parse", "--show-toplevel").rstrip("\n")).resolve()
    if top != checkout:
        raise ValueError("This path is no longer a worktree root. Refresh the lookup.")
    entries = worktree_status(checkout).splitlines()
    return {"count": len(entries), "entries": entries[:100]}


def remove(selection, folders):
    matches = [row for row in checkouts(selection["repo"]) if row["path"] == selection["path"]]
    if len(matches) != 1:
        raise ValueError("The worktree registration changed. Refresh and review it again.")
    row = matches[0]
    if any(row[key] != selection[key] for key in ("head", "branch")):
        raise ValueError("The checkout changed. Refresh and review it again.")
    if any(row[key] for key in ("main", "bare", "locked", "missing", "managed")):
        raise ValueError("This worktree is protected.")
    path = Path(row["path"]).resolve()
    if any(folder.is_relative_to(path) for folder in live_folders(folders)):
        raise ValueError("A Herdr terminal or space still uses this worktree.")
    if worktree_status(path):
        raise ValueError("The worktree has local changes or untracked files.")
    if not row["branch"] and not git(path, "for-each-ref", f"--contains={row['head']}", "--format=%(refname)"):
        raise ValueError("The detached commit is not reachable from a Git ref.")
    git(row["repo"], "worktree", "remove", "--", row["path"])
    return {"removed": row["path"]}


if __name__ == "__main__":
    try:
        action, payload = sys.argv[1], json.loads(sys.argv[2])
        actions = {"list": inventory, "inspect": inspect_worktree, "remove": remove, "disk_usage": disk_usage}
        result = actions[action](**payload)
        print(json.dumps(result))
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        print(json.dumps({"error": str(error)}))
        sys.exit(1)

import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, Scrollbar } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, home, knownAgents, panes, pickFolder, props, readTextFile, run, setShared, shared, spaces, theme } from "herdr";

const extraRootsKey = "worktree-lookup.roots";
const groupingKey = "worktree-lookup.groupByRepo";
const modDirectory = () => appHome() + "/mods/worktree-lookup";
const localFolders = () => spaces().filter(space => !space.machine).map(space => space.folder).filter(Boolean);
const displayPath = path => path.startsWith(home() + "/") ? "~" + path.slice(home().length) : path;

function formatBytes(bytes) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const unit = bytes === 0 ? 0 : Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  const value = bytes / (1024 ** unit);
  return (unit && value < 10 ? value.toFixed(1) : Math.round(value)) + " " + units[unit];
}

function currentFolders() {
  const space = spaces().find(space => space.active);
  if (!space || space.machine) return [];
  const tabs = new Set(space.tabs.map(tab => tab.id));
  const folders = [focused()?.cwd, space.folder, ...panes().filter(pane => tabs.has(pane.tab)).map(pane => pane.cwd)];
  return [...new Set(folders.filter(Boolean))];
}

function protection(row) {
  if (row.bare) return "Bare repository";
  if (row.main) return "Main checkout";
  if (row.missing) return "Missing";
  if (row.locked) return "Locked";
  if (row.active) return "In Herdr";
  if (row.managed) return row.managed === ".dev3.0" ? "Managed by dev3" : "Managed by Codex";
  if (!row.liveAvailable) return "Herdr state unavailable";
  return "";
}

async function invoke(action, payload) {
  const result = await exec("python3", [modDirectory() + "/inventory.py", action, JSON.stringify(payload)], { timeout: 120000 });
  if (!result.stdout.trim()) throw new Error(result.stderr.trim() || "The worktree command returned no result.");
  const data = JSON.parse(result.stdout);
  if (result.code !== 0) throw new Error(data.error || "The worktree command failed.");
  return data;
}

export default class WorktreeLookup extends View {
  init(_props, cx) {
    this.rows = [];
    this.errors = [];
    this.sizes = new Map();
    this.input = InputState.new({ value: "", placeholder: "Search branch, repository or path" });
    this.input.on("change", (_event, cx) => cx.notify());
    if (!checking()) this.refresh(cx);
  }

  async load(cx) {
    const current = currentFolders();
    const roots = [];
    if (this.allRepos) {
      const settings = JSON.parse(await readTextFile(appHome() + "/settings.json") || "{}");
      roots.push(
        home() + "/dev",
        home() + "/openspec",
        home() + "/openspec-worktrees",
        home() + "/.dev3.0/worktrees",
        home() + "/.codex/worktrees",
        settings.worktrees?.directory || "~/.herdr/worktrees",
        ...(shared(extraRootsKey) ?? []),
      );
    }
    const query = {
      roots,
      folders: localFolders(),
      current_folders: current,
      current_only: !this.allRepos,
    };
    const data = await invoke("list", query);
    this.inventoryQuery = query;
    this.rows = data.rows;
    this.errors = data.errors;
    this.currentRepo = data.currentRepo;
    this.measureSizes(cx, data.rows);
  }

  measureSizes(cx, rows) {
    const sizes = new Map();
    this.sizes = sizes;
    const paths = rows.filter(row => !row.missing).map(row => row.path);
    cx.spawn(async cx => {
      for (let index = 0; index < paths.length && this.sizes === sizes; index += 4) {
        const batch = paths.slice(index, index + 4);
        try {
          const result = await invoke("disk_usage", { paths: batch });
          for (const path of batch) sizes.set(path, result.bytesByPath[path] ?? null);
        } catch {
          for (const path of batch) sizes.set(path, null);
        }
        if (this.sizes === sizes) cx.notify();
      }
    });
  }

  sizeLabel(row) {
    const bytes = this.sizes.get(row.path);
    if (row.missing || bytes === null) return "Size unavailable";
    return bytes === undefined ? "Measuring…" : formatBytes(bytes);
  }

  perform(cx, action) {
    if (this.busy) return;
    this.busy = true;
    this.message = "";
    this.error = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        await action(cx);
      } catch (error) {
        this.error = error.message || String(error);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  refresh(cx) {
    this.perform(cx, async cx => {
      await this.load(cx);
      if (this.selection) {
        const row = this.rows.find(row => row.path === this.selection.path);
        this.selection = row && !row.bare && !row.missing ? row : null;
        this.preview = this.selection ? await invoke("inspect", { path: row.path }) : null;
      }
    });
  }

  changeScope(allRepos, cx) {
    if (this.busy || Boolean(this.allRepos) === allRepos) return;
    this.allRepos = allRepos;
    this.rows = [];
    this.sizes = new Map();
    this.errors = [];
    this.selection = null;
    this.refresh(cx);
  }

  addFolder(cx) {
    this.perform(cx, async cx => {
      const folder = await pickFolder({ prompt: "Scan folder" });
      if (!folder) return;
      setShared(extraRootsKey, [...new Set([...(shared(extraRootsKey) ?? []), folder])]);
      await this.load(cx);
    });
  }

  inspect(row, cx) {
    this.perform(cx, async () => {
      this.selection = row;
      this.preview = null;
      cx.notify();
      this.preview = await invoke("inspect", { path: row.path });
    });
  }

  openTab(cx) {
    const space = spaces().find(space => space.active);
    if (!space || space.machine) return;
    const row = this.selection;
    try {
      run("tab.new", { space: space.id, folder: row.path, name: row.branch || row.path.split("/").at(-1) });
      const overlay = props()?.overlay;
      if (overlay) closeOverlay(overlay);
    } catch (error) {
      this.error = error.message || String(error);
      cx.notify();
    }
  }

  manageWithAgent(cx) {
    const space = spaces().find(space => space.active);
    const query = this.inventoryQuery;
    if (!space || space.machine || !query || !this.rows.length) return;
    const activeAgent = focused()?.agent;
    const preferred = panes().find(pane => pane.terminal && pane.terminal === activeAgent)?.program?.key;
    const checkout = this.rows.find(row => row.repo === this.currentRepo && row.main && !row.bare && !row.missing);
    const context = {
      inventory: query,
      currentRepo: this.currentRepo,
      search: this.input.value().trim(),
      selectedPath: this.selection?.path ?? null,
      helper: modDirectory() + "/inventory.py",
    };
    this.perform(cx, async () => {
      const [agents, skill] = await Promise.all([
        knownAgents(),
        readTextFile(modDirectory() + "/skills/manage-worktrees/SKILL.md"),
      ]);
      if (!skill) throw new Error("The worktree cleanup skill is missing. Update Worktree Lookup.");
      const installed = agents.filter(agent => agent.installed);
      const agent = installed.find(agent => agent.key === preferred)
        ?? installed.find(agent => agent.key === "codex")
        ?? installed[0];
      if (!agent) throw new Error("No local Herdr agent is installed.");
      run("tab.new", {
        space: space.id,
        folder: checkout?.path ?? home(),
        name: "Worktree cleanup",
        argv: agent.run,
        task: "Review unused Git worktrees with me using the following skill.\n\n" + skill
          + "\n\nWorktree Lookup context (JSON data)\n" + JSON.stringify(context),
      });
      const overlay = props()?.overlay;
      if (overlay) closeOverlay(overlay);
    });
  }

  remove(cx) {
    const selection = this.selection;
    if (this.busy || !selection || this.preview?.count !== 0 || protection(selection)) return;
    this.perform(cx, async cx => {
      try {
        await invoke("remove", { selection, folders: localFolders() });
      } catch (error) {
        this.preview = await invoke("inspect", { path: selection.path }).catch(() => null);
        throw error;
      }
      this.selection = null;
      this.preview = null;
      this.rows = this.rows.filter(row => row.path !== selection.path);
      this.message = "Removed " + displayPath(selection.path);
      await this.load(cx);
    });
  }

  render() {
    const t = theme();
    const button = (label, onClick, fill = t.raised, ink = t.foreground) => div().id(label).px(10).py(5).rounded(5)
      .bg(fill).text_color(ink).cursor_pointer()
      .hover(el => el.bg(t.hover).text_color(t.foreground)).on_click(onClick).child(label);
    const query = this.input.value().trim().toLowerCase();
    const rows = this.rows.filter(row => !this.onlyUnused || !protection(row))
      .filter(row => [row.path, row.repo, row.branch, protection(row)].some(value => value.toLowerCase().includes(query)));
    const grouped = shared(groupingKey) === true;
    const selection = this.selection;
    const localSpace = spaces().some(space => space.active && !space.machine);
    const renderRow = row => {
      const reason = protection(row);
      return h_flex().px(8).py(6).gap(10).items_center().border_b(1).border_color(t.border)
        .when(row.path === selection?.path, el => el.bg(t.selected))
        .child(v_flex().min_w(0).flex_1()
          .child(div().truncate().child(row.branch || (row.bare ? "Bare repository" : row.head.slice(0, 10) || "Unborn HEAD")))
          .child(div().truncate().text_size(11).text_color(t.dim).child(displayPath(row.path))))
        .child(div().flex_none().text_color(t.muted).text_size(11).child(this.sizeLabel(row)))
        .when(!!reason, el => el.child(div().text_color(t.dim).text_size(11).child(reason)))
        .when(!row.bare && !row.missing, el => el.child(
          button("Inspect", (_e, cx) => this.inspect(row, cx)).id("inspect:" + row.path)));
    };

    return v_flex().size_full().p(14).gap(8).bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().font_semibold().child("Worktrees"))
        .child(div().text_color(t.dim).child(this.busy ? "Working…" : rows.length + " of " + this.rows.length))
        .child(button("Current repo", (_e, cx) => this.changeScope(false, cx))
          .when(!this.allRepos, el => el.bg(t.selected).text_color(t.accent)))
        .child(button("All repos", (_e, cx) => this.changeScope(true, cx))
          .when(this.allRepos, el => el.bg(t.selected).text_color(t.accent)))
        .when(this.allRepos, el => el.child(button(grouped ? "Ungroup" : "Group by repo", (_e, cx) => {
          setShared(groupingKey, !grouped);
          cx.notify();
        })))
        .child(button(this.onlyUnused ? "Show all" : "Unused in Herdr", (_e, cx) => { this.onlyUnused = !this.onlyUnused; cx.notify(); }))
        .when(this.allRepos, el => el.child(button("Add folder", (_e, cx) => this.addFolder(cx))))
        .child(button("Refresh", (_e, cx) => this.refresh(cx))))
      .child(h_flex().gap(8).items_center()
        .child(div().min_w(0).flex_1().child(Input.new(this.input).h(32).px(8).rounded(5).border(1).border_color(t.input).text_color(t.foreground)))
        .when(localSpace && !!this.rows.length, el => el.child(button("Manage with agent", (_e, cx) => this.manageWithAgent(cx), t.solid, t.solid_foreground))))
      .when(!!this.error, el => el.child(div().text_color(t.blocked).child(this.error)))
      .when(!!this.message, el => el.child(div().child(this.message)))
      .when(this.errors.length > 0, el => el.child(div().truncate().text_color(t.blocked)
        .child(this.errors.length + " scan issues · " + this.errors[0])))
      .when(!!selection, el => el.child(this.renderPreview(selection, localSpace, button, t)))
      .child(div().relative().flex_1().min_h(0)
        .child(v_flex().id("inventory").size_full().overflow_y_scroll()
          .when(!rows.length && !this.busy, el => el.child(div().p(8).text_color(t.dim)
            .child(!this.allRepos && !this.currentRepo ? "No local Git repository in this space. Choose All repos to browse." : "No matching worktrees.")))
          .children(this.allRepos && grouped ? this.renderGroups(rows, renderRow, t) : rows.map(renderRow)))
        .child(Scrollbar.vertical("inventory").absolute().inset_0()));
  }

  renderPreview(selection, localSpace, button, t) {
    const preview = this.preview;
    const reason = protection(selection);
    const canRemove = preview?.count === 0 && !reason;
    const status = preview
      ? (preview.count ? preview.count + (preview.count === 1 ? " changed path" : " changed paths") : "Clean checkout")
      : (this.busy ? "Checking Git status…" : "Git status unavailable");
    return v_flex().rounded(9).border(1).border_color(t.border).bg(t.surface)
      .child(h_flex().px(14).py(11).gap(12).items_center()
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().font_semibold().text_size(16).truncate()
            .child(selection.branch || selection.head.slice(0, 10) || "Worktree"))
          .child(div().text_size(11).text_color(t.muted).truncate().child(displayPath(selection.path))))
        .child(div().text_size(11).text_color(t.muted).child(this.sizeLabel(selection)))
        .child(div().px(9).py(4).rounded(5).bg(t.raised).text_size(11).font_semibold()
          .text_color(preview ? (preview.count ? t.working : t.done) : t.muted).child(status)))
      .when(Boolean(preview?.count), card => card.child(v_flex().mx(14).mb(10).gap(5)
        .child(v_flex().id("worktree-status").max_h(150).overflow_y_scroll()
          .rounded(5).border(1).border_color(t.border).bg(t.background)
          .children(preview.entries.map(entry => {
            const code = entry.slice(0, 2).trim();
            return h_flex().px(8).py(3).gap(8).items_center()
              .child(div().min_w(64).text_size(10).font_semibold()
                .text_color(code === "??" ? t.accent : t.working).child(code === "??" ? "Untracked" : code))
              .child(div().flex_1().min_w(0).text_size(11).truncate().child(entry.slice(3)));
          })))
        .when(preview.count > preview.entries.length, list => list.child(div().text_size(11).text_color(t.muted)
          .child("Showing " + preview.entries.length + " of " + preview.count + " paths. Open the tab for the full list.")))))
      .child(h_flex().px(14).py(8).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(11).text_color(t.muted)
          .child(reason || (canRemove ? "The branch is kept. Ignored files may be deleted." : "")))
        .child(button("Close", (_e, cx) => {
          if (!this.busy) { this.selection = null; this.preview = null; cx.notify(); }
        }, t.surface))
        .when(localSpace && !this.busy, row => row.child(button("Open tab", (_e, cx) => this.openTab(cx),
          canRemove ? t.raised : t.solid, canRemove ? t.foreground : t.solid_foreground)))
        .when(!this.busy && canRemove, row => row.child(button("Confirm removal", (_e, cx) => this.remove(cx))
          .border(1).border_color(t.blocked).text_color(t.blocked))));
  }

  renderGroups(rows, renderRow, t) {
    const mainPaths = new Map(this.rows.filter(row => row.main).map(row => [row.repo, row.path]));
    const groups = new Map();
    for (const row of rows) {
      if (!groups.has(row.repo)) groups.set(row.repo, []);
      groups.get(row.repo).push(row);
    }
    const label = repo => displayPath(mainPaths.get(repo) ?? repo);
    return [...groups].sort(([a], [b]) =>
      Number(b === this.currentRepo) - Number(a === this.currentRepo) || label(a).localeCompare(label(b)))
      .map(([repo, checkouts]) => v_flex()
        .child(h_flex().px(8).py(6).gap(8).items_center().bg(t.raised)
          .child(div().flex_1().min_w(0).truncate().font_semibold().child(label(repo)))
          .when(repo === this.currentRepo, el => el.child(div().text_color(t.accent).child("Current repo")))
          .child(div().text_color(t.dim).child(String(checkouts.length))))
        .children(checkouts.map(renderRow)));
  }
}

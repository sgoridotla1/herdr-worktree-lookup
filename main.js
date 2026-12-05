import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, Scrollbar } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, home, panes, pickFolder, props, readTextFile, run, setShared, shared, spaces, theme } from "herdr";

const extraRootsKey = "worktree-lookup.roots";
const groupingKey = "worktree-lookup.groupByRepo";
const localFolders = () => spaces().filter(space => !space.machine).map(space => space.folder).filter(Boolean);
const displayPath = path => path.startsWith(home() + "/") ? "~" + path.slice(home().length) : path;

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
  const result = await exec("python3", [appHome() + "/mods/worktree-lookup/inventory.py", action, JSON.stringify(payload)], { timeout: 120000 });
  if (!result.stdout.trim()) throw new Error(result.stderr.trim() || "The worktree command returned no result.");
  const data = JSON.parse(result.stdout);
  if (result.code !== 0) throw new Error(data.error || "The worktree command failed.");
  return data;
}

export default class WorktreeLookup extends View {
  init(_props, cx) {
    this.rows = [];
    this.errors = [];
    this.input = InputState.new({ value: "", placeholder: "Search branch, repository or path" });
    this.input.on("change", (_event, cx) => cx.notify());
    if (!checking()) this.refresh(cx);
  }

  async load() {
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
    const data = await invoke("list", {
      roots,
      folders: localFolders(),
      current_folders: current,
      current_only: !this.allRepos,
    });
    this.rows = data.rows;
    this.errors = data.errors;
    this.currentRepo = data.currentRepo;
  }

  perform(cx, action) {
    if (this.busy) return;
    this.busy = true;
    this.message = "";
    this.error = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        await action();
      } catch (error) {
        this.error = error.message || String(error);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  refresh(cx) {
    this.perform(cx, async () => {
      await this.load();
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
    this.errors = [];
    this.selection = null;
    this.refresh(cx);
  }

  addFolder(cx) {
    this.perform(cx, async () => {
      const folder = await pickFolder({ prompt: "Scan folder" });
      if (!folder) return;
      setShared(extraRootsKey, [...new Set([...(shared(extraRootsKey) ?? []), folder])]);
      await this.load();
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

  remove(cx) {
    const selection = this.selection;
    if (this.busy || !selection || this.preview?.count !== 0 || protection(selection)) return;
    this.perform(cx, async () => {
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
      await this.load();
    });
  }

  render() {
    const t = theme();
    const button = (label, onClick) => div().id(label).px(10).py(5).rounded(5)
      .bg(t.raised).text_color(t.foreground).cursor_pointer()
      .hover(el => el.bg(t.hover)).on_click(onClick).child(label);
    const query = this.input.value().trim().toLowerCase();
    const rows = this.rows.filter(row => !this.onlyUnused || !protection(row))
      .filter(row => [row.path, row.repo, row.branch, protection(row)].some(value => value.toLowerCase().includes(query)));
    const grouped = shared(groupingKey) === true;
    const selection = this.selection;
    const preview = this.preview;
    const localSpace = spaces().some(space => space.active && !space.machine);
    const renderRow = row => {
      const reason = protection(row);
      return h_flex().px(8).py(6).gap(10).items_center().border_b(1).border_color(t.border)
        .child(v_flex().min_w(0).flex_1()
          .child(div().truncate().child(row.branch || (row.bare ? "Bare repository" : row.head.slice(0, 10) || "Unborn HEAD")))
          .child(div().truncate().text_size(11).text_color(t.dim).child(displayPath(row.path))))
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
      .child(Input.new(this.input).h(32).px(8).rounded(5).border(1).border_color(t.input).text_color(t.foreground))
      .when(!!this.error, el => el.child(div().text_color(t.blocked).child(this.error)))
      .when(!!this.message, el => el.child(div().child(this.message)))
      .when(this.errors.length > 0, el => el.child(div().truncate().text_color(t.blocked)
        .child(this.errors.length + " scan issues · " + this.errors[0])))
      .when(!!selection, el => el.child(v_flex().p(10).gap(6).rounded(5).bg(t.raised)
        .child(div().font_semibold().truncate().child(displayPath(selection.path)))
        .child(div().text_color(t.dim).child(preview
          ? (preview.count ? preview.count + " changed or untracked paths" : "Working tree clean")
          : (this.busy ? "Checking Git status…" : "Git status unavailable")))
        .when(Boolean(preview?.count), panel => panel
          .child(v_flex().id("worktree-status").max_h(140).overflow_y_scroll()
            .children(preview.entries.map(entry => div().font_family("monospace").truncate().child(entry))))
          .when(preview.count > preview.entries.length, list => list.child(div().text_color(t.dim)
            .child("Showing the first " + preview.entries.length + " paths. Run git status in the worktree for the full list."))))
        .when(preview?.count === 0 && !protection(selection), panel => panel.child(div().text_color(t.dim)
          .child("Removing this checkout keeps the branch. Ignored files in the checkout can be deleted.")))
        .child(h_flex().gap(8)
          .child(button("Close preview", (_e, cx) => {
            if (!this.busy) { this.selection = null; this.preview = null; cx.notify(); }
          }))
          .when(localSpace && !this.busy, row => row.child(button("Open tab", (_e, cx) => this.openTab(cx))))
          .when(!this.busy && preview?.count === 0 && !protection(selection), row =>
            row.child(button("Confirm removal", (_e, cx) => this.remove(cx)))))))
      .child(div().relative().flex_1().min_h(0)
        .child(v_flex().id("inventory").size_full().overflow_y_scroll()
          .when(!rows.length && !this.busy, el => el.child(div().p(8).text_color(t.dim)
            .child(!this.allRepos && !this.currentRepo ? "No local Git repository in this space. Choose All repos to browse." : "No matching worktrees.")))
          .children(this.allRepos && grouped ? this.renderGroups(rows, renderRow, t) : rows.map(renderRow)))
        .child(Scrollbar.vertical("inventory").absolute().inset_0()));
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

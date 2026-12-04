// Adapted from Herdr App 0.1.20 (Apache-2.0): add Git staging, branch actions and commit controls.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const FETCH_EVERY = 5 * 60 * 1000;
const firstLine = (s) => (s || "").trim().split("\n").filter(Boolean).slice(-3).join(" · ");

// Read branch metadata without repeating the working-tree scan shared with Files.
async function branchInfo(git, hasHead, symbolicHead) {
  if (symbolicHead.code === 1 && hasHead) return { name: "detached", detached: true };
  if (symbolicHead.code !== 0) throw new Error(symbolicHead.stderr || "Cannot read the current branch");
  const ref = symbolicHead.stdout.trim();
  const branch = { name: ref.replace(/^refs\/heads\//, ""), upstream: null, ahead: 0, behind: 0 };
  if (!hasHead) return branch;
  const upstream = await git(["for-each-ref", "--format=%(upstream)", ref]);
  if (upstream.code !== 0) throw new Error(upstream.stderr);
  branch.upstream = upstream.stdout.trim() || null;
  if (!branch.upstream) return branch;
  const counts = await git(["rev-list", "--left-right", "--count", `HEAD...${branch.upstream}`]);
  if (counts.code !== 0) {
    const exists = await git(["show-ref", "--verify", "--quiet", branch.upstream]);
    if (exists.code !== 1) throw new Error(counts.stderr);
    branch.gone = true;
  } else {
    [branch.ahead, branch.behind] = counts.stdout.trim().split(/\s+/).map(Number);
  }
  return branch;
}

const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

// The diff was laid out for 11px text: 20px rows, 7px characters.
const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

export default class Changes extends View {
  init(_props, cx) {
    this.files = []; this.rows = []; this.longest = 0; this.gutterChars = 4; this.message = ""; this.handle = cx.focus_handle();
    this.branch = null; this.remotes = []; this.amend = false; this.fetchedAt = new Map();
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx, false));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
    cx.timer.every(60000, cx => this.autoFetch(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, on, dirtyAt: 0 }; this.root = null; this.files = []; this.open = null;
      this.setLines([]); this.message = ""; this.input.set_value(""); this.error = null; this.note = null; this.closed = false; this.limited = false;
      this.branch = null; this.remotes = []; this.staged = 0; this.allStaged = false; this.amend = false; this.armed = null;
      this.loading = false;
    }
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting: visiting || force,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) { this.root = null; this.files = []; this.branch = null; this.remotes = []; this.setLines([]); this.open = null; this.error = "Not a git repository"; return; }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;
        const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
        const tracked = shown.some(entry => !entry.startsWith("??"));
        const [head, remotes, symbolicHead] = await Promise.all([
          git(["rev-parse", "--verify", "--quiet", "HEAD"]), git(["remote"]), git(["symbolic-ref", "--quiet", "HEAD"]),
        ]);
        if (remotes.code !== 0) throw new Error(remotes.stderr);
        const hasHead = head.code === 0;
        const branch = await branchInfo(git, hasHead, symbolicHead);
        const stats = Object.create(null);
        const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
        for (const result of results) {
          if (result.code !== 0) throw new Error(result.stderr);
          for (const entry of result.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (!parts.length) continue;
            const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
            stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
          }
        }
        const files = [];
        for (const entry of shown) {
          const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
          const stat = stats[path] ?? { add: 0, del: 0 };
          const staged = !fresh && xy[0] !== " ", unstaged = fresh || xy[1] !== " ";
          files.push({ path, status: s, fresh, staged, unstaged, conflict, ...stat });
        }
        if (!this.current(context)) return;
        this.root = root; this.on = on; this.hasHead = hasHead; this.files = files; this.limited = entries.length > 1000; this.error = null;
        this.branch = branch; this.remotes = remotes.stdout.split("\n").filter(Boolean);
        this.staged = entries.filter(entry => !entry.startsWith("??") && entry[0] !== " ").length;
        this.allStaged = entries.length > 0 && entries.every(entry => entry[0] !== "?" && entry[0] !== " " && entry[1] === " ");
        if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
        // The first file's diff shows until you pick another.
        if (!this.open && !this.closed && files.length) this.open = files[0].path;
        if (this.open) {
          try { await this.load(this.open, context); }
          catch { if (this.current(context)) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
        }
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) {
          this.loading = false;
          if (!this.error && this.current(context)) this.autoFetch(cx);
        }
        cx.notify();
      }
    });
  }

  async load(path, context) {
    const file = this.files.find((f) => f.path === path), root = this.root, on = this.on;
    if (!file) return;
    let lines;
    if (file.fresh || (!this.hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const r = await exec("git", [...READ, "--literal-pathspecs", "diff", ...(this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (this.current(context) && this.open === path) this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  pick(path, cx) {
    this.open = this.open === path ? null : path; this.setLines([]); this.note = null; this.armed = null;
    this.closed = !this.open;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(path, context); }
      catch (e) { if (this.current(context) && this.open === path) this.note = `Cannot preview this diff (too large or unreadable): ${e}`; }
      cx.notify();
    });
    cx.notify();
  }

  // Runs Git steps in order and stops at the first failure.
  act(cx, label, steps, done, { afterCommit, quiet } = {}) {
    if (!this.root || this.busy || this.loading || !this.current(this.context)) return;
    const root = this.root, on = this.on, context = this.context;
    this.busy = label; this.armed = null;
    if (!quiet) this.note = null;
    cx.spawn(async (cx) => {
      let committed = false;
      try {
        for (const args of steps) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error(firstLine(r.stderr || r.stdout) || `git ${args.find(arg => !arg.startsWith("--"))} failed (${r.code})`);
          if (args[0] === "commit") {
            committed = true;
            if (this.current(context)) afterCommit?.();
          }
        }
        if (this.current(context) && !quiet) this.note = done ? { ok: true, text: done } : null;
      } catch (e) {
        if (this.current(context)) this.note = { ok: false, text: `${committed ? "Committed. Push" : label} failed: ${e.message ?? e}` };
      } finally { this.busy = null; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  pushSteps() {
    const b = this.branch;
    if (b?.upstream && !b.gone) return [["push"]];
    const remote = this.remotes.includes("origin") ? "origin" : this.remotes[0];
    return [["push", "-u", remote, "HEAD"]];
  }

  canPush() {
    const b = this.branch;
    return Boolean(this.hasHead && b && !b.detached && this.remotes.length && (!b.upstream || b.gone || b.ahead > 0));
  }

  fetch(cx, quiet) {
    if (!this.remotes.length || this.busy || this.loading || !this.current(this.context)) return;
    this.fetchedAt.set(JSON.stringify([this.on, this.root]), Date.now());
    this.act(cx, "Fetch", [["fetch", "--prune"]], "Fetched", { quiet });
  }

  // On opening a repo, then every 5 minutes; never while something else runs.
  autoFetch(cx) {
    if (window()?.active === false || !this.root || this.busy || this.loading || !this.remotes.length || !this.branch?.upstream) return;
    if (Date.now() - (this.fetchedAt.get(JSON.stringify([this.on, this.root])) ?? 0) < FETCH_EVERY) return;
    this.fetch(cx, true);
  }

  toggleStage(cx, file) {
    const steps = file.staged && !file.unstaged
      ? [this.hasHead ? ["reset", "-q", "--", file.path] : ["rm", "--cached", "-q", "--", file.path]]
      : [["add", "-A", "--", file.path]];
    this.act(cx, file.staged && !file.unstaged ? "Unstage" : "Stage", steps.map(args => ["--literal-pathspecs", ...args]));
  }

  toggleAll(cx) {
    const all = this.allStaged;
    this.act(cx, all ? "Unstage" : "Stage", [all ? (this.hasHead ? ["reset", "-q"] : ["rm", "-r", "--cached", "-q", "."]) : ["add", "-A"]]);
  }

  // First click arms, second (within 4 s) discards. New files are deleted.
  discard(cx, file) {
    if (this.busy || this.loading || !this.current(this.context) || file.conflict) return;
    if (this.armed?.path !== file.path || Date.now() >= this.armed.until) {
      const armed = { path: file.path, until: Date.now() + 4000 };
      this.armed = armed;
      cx.timer.after(4000, cx => { if (this.armed === armed) { this.armed = null; cx.notify(); } });
      cx.notify();
      return;
    }
    const steps = file.fresh ? [["clean", "-f", "-q", "--", file.path]]
      : file.status === "A" ? [["rm", "-f", "-q", "--", file.path]]
      : [["restore", "--source=HEAD", "--staged", "--worktree", "--", file.path]];
    this.act(cx, "Discard", steps.map(args => ["--literal-pathspecs", ...args]), `Discarded ${file.path.split("/").pop()}`);
  }

  canCommit() {
    if (!this.root || this.busy || this.loading) return false;
    if (this.amend) return this.hasHead;
    return Boolean(this.message.trim() && this.files.length);
  }

  commit(cx, push) {
    if (!this.canCommit() || !this.current(this.context)) return;
    const message = this.message.trim(), staged = this.staged > 0;
    const steps = [];
    if (!staged && this.files.length) steps.push(["add", "-A"]);
    steps.push(["commit", ...(this.amend ? ["--amend"] : []), ...(message ? ["-m", message] : ["--no-edit"])]);
    const clear = () => { this.message = ""; this.input.set_value(""); this.amend = false; };
    if (!push) return this.act(cx, this.amend ? "Amend" : "Commit", steps, this.amend ? "Amended" : "Committed", { afterCommit: clear });
    if (!this.remotes.length || this.branch?.detached) return;
    this.act(cx, "Commit & Push", [...steps, ...this.pushSteps()], "Committed and pushed", { afterCommit: clear });
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow({ kind, number, text }, t, size) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(height).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  // A staging box: full, partly (–) or empty.
  box(t, id, state, onClick) {
    return div().id(id).w(14).h(14).flex_none().flex().items_center().justify_center().rounded(3).border_1()
      .border_color(state ? t.accent : t.input).bg(state === "all" ? t.accent : t.background)
      .text_size(10).text_color(state === "all" ? t.accent_foreground : t.accent).cursor_pointer()
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(state === "all" ? "✓" : state === "some" ? "–" : "");
  }

  button(t, id, label, enabled, onClick, primary) {
    return div().id(id).h(26).px(9).flex().flex_none().items_center().rounded(6).text_size(11)
      .when(primary, (e) => e.bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim))
      .when(!primary, (e) => e.border_1().border_color(t.border).text_color(enabled ? t.foreground : t.dim))
      .when(enabled, (e) => e.cursor_pointer().hover((s) => primary ? s.opacity(0.88) : s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(this.busy === label ? `${label}…` : label);
  }

  branchBar(t) {
    const b = this.branch, idle = !this.busy && !this.loading && Boolean(this.root);
    const remote = idle && this.remotes.length > 0 && Boolean(b) && !b.detached;
    const upstream = b?.upstream && !b.gone;
    return h_flex().h(38).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().text_color(t.dim).text_size(12).child("⎇"))
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().child(b?.name ?? "—"))
      .when(Boolean(upstream && b.ahead), (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`↑${b.ahead}`)))
      .when(Boolean(upstream && b.behind), (e) => e.child(div().text_size(11).text_color(t.blocked).child(`↓${b.behind}`)))
      .when(Boolean(b && !b.detached && this.remotes.length && !upstream), (e) => e.child(div().text_size(11).text_color(t.dim).child(b.gone ? "upstream gone" : "not pushed")))
      .child(this.button(t, "git-fetch", "Fetch", remote, (cx) => this.fetch(cx, false)))
      .child(this.button(t, "git-pull", "Pull", remote && Boolean(upstream), (cx) => this.act(cx, "Pull", [["pull", "--ff-only"]], "Pulled")))
      .child(this.button(t, "git-push", "Push", idle && this.canPush(), (cx) => this.act(cx, "Push", this.pushSteps(), "Pushed")));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), size = settings().font_size, add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const commitable = this.canCommit(), staged = this.staged;
    const allState = this.allStaged ? "all" : staged ? "some" : null;
    const discardable = f => !f.conflict && (this.hasHead || f.fresh);
    const bare = props()?.bare === true;
    return v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(this.files.length > 0, el => el.child(this.box(t, "stage-all", allState, cx => this.toggleAll(cx))))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Changes"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(staged ? `${staged} staged` : `${this.files.length} files`))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
      .when(Boolean(this.root), el => el.child(this.branchBar(t)))
      // overflow_y_scrollbar() wraps the list, so its flex sizing never reached the panel's layout.
      .child(div().flex_1().min_h(44).max_h(this.files.length * 28 + 12).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).children(this.files.map((f) => {
        const parts = f.path.split("/"), name = parts.pop(), open = this.open === f.path, armed = this.armed?.path === f.path;
        return h_flex().id(`change-${f.path}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().when(open, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pick(f.path, cx))
          .child(this.box(t, `stage-${f.path}`, f.staged ? (f.unstaged ? "some" : "all") : null, cx => this.toggleStage(cx, f)))
          .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "U" ? t.ansi1 : t.blocked).child(f.status))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
          .when(f.add > 0 && !armed, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0 && !armed, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)))
          .when(open && discardable(f), (e) => e.child(div().id(`discard-${f.path}`).px(5).h(20).flex().items_center().rounded(4).text_size(11)
            .text_color(armed ? t.solid_foreground : t.muted).when(armed, (e) => e.bg(t.ansi1))
            .hover((s) => s.text_color(armed ? t.solid_foreground : t.ansi1))
            .on_click((_e, cx) => { cx.stop_propagation(); this.discard(cx, f); })
            .child(armed ? (f.fresh || f.status === "A" ? "Delete file?" : "Discard?") : "↺")));
      })).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? "Loading changes…" : this.root ? "No uncommitted changes" : "No folder")))))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
            (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full())))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
        .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes"))))
      .when(Boolean(this.error && this.files.length), el => el.child(div().px(12).pt(8).text_size(11).text_color(t.ansi1).child(this.error)))
      .when(Boolean(this.note), (e) => e.child(div().px(12).pt(8).text_size(11).text_color(this.note.ok ? t.muted : t.ansi1).child(this.note.text)))
      .child(v_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").w_full().h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(h_flex().gap(8).items_center()
          .child(h_flex().id("amend").gap(6).items_center().text_size(11).text_color(this.hasHead ? t.muted : t.dim)
            .when(Boolean(this.hasHead), (e) => e.cursor_pointer().on_click((_e, cx) => { this.amend = !this.amend; cx.notify(); }))
            .child(this.box(t, "amend-box", this.amend ? "all" : null, (cx) => { if (this.hasHead) { this.amend = !this.amend; cx.notify(); } }))
            .child("Amend"))
          .child(div().flex_1())
          .child(this.button(t, "commit-push", "Commit & Push", commitable && this.remotes.length > 0 && !this.branch?.detached, (cx) => this.commit(cx, true)))
          .child(this.button(t, "commit", this.amend ? "Amend" : "Commit", commitable, (cx) => this.commit(cx, false), true))));
  }
}

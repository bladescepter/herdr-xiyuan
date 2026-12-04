# Xiyuan

Herdr App 0.1.20's `main` layout with three additions: its colors follow the system theme (the whole palette of the current Omarchy theme on Linux, the accent color on macOS and Windows, light and dark everywhere); a folder button beside New space drops down ten saved folders, each one key away from a new space there; and the Changes panel does everyday git — stage, discard, commit, amend, fetch, pull, push.

![Xiyuan](preview.png)

## What you see

Left to right, as in `main`:

- **Sidebar, 268px by default**, on the `chrome` color. Search and the sidebar toggle sit above the Spaces and Agents lists, with machines and Settings in the footer.
  - The expanded Spaces header has two 26px icon buttons at the right, a folder and **+**. The folded rail shows only **+** in that header. Spaces can use color dots or initials, and the Agents heading shows the agent count.
- **Work column**: the selected tab joins the terminal surface. The pane header follows the program background and shows the folder and branch. Settings → Look controls pane gaps, sidebar folding or hiding, space marks, and whether agent helpers start folded.
- **Right panel, 368px by default**, opened from the tabs bar. Files and Changes sit on the terminal surface with a shared divider.
  - Changes header (32px): an all-files stage box, "Changes", a changed or staged file count, and added and deleted line counts.
  - Branch bar (38px): `⎇`, the branch name in 12px semibold, `↑ahead` in `ansi2`, `↓behind` in `blocked` color, or "not pushed" / "upstream gone" in `dim`; then **Fetch**, **Pull**, **Push** as 26px outlined buttons (11px text, radius 6).
  - File rows (28px): a stage box, the status letter (A `ansi2`, D and U `ansi1`, else `blocked`), the folder in `dim` and the file name. The open row is `selected` and gets a **↺** button.
  - The diff of the open file uses the configured terminal font and size.
  - Footer: a 32px commit-message field (border turns `accent` while typing), an **Amend** check box, an outlined **Commit & Push** and a solid **Commit** (`solid` / `solid_foreground`).
- **Folder menu** (a popup at the pointer, 300px wide, up to 420px tall, on `popover`): a line "Open in a new space · Shift+digit to change", ten 28px rows in the order 1–9, 0 — an 18px digit badge (`accent` border and digit when set, `border`/`dim` when empty), the folder's name, its path with `~` for home in 11px `dim`, and small **Set** and **×** — then a divider and a **Browse…** row with "Enter" at the right. Empty rows read "Empty · click to set".
- **Colors**: the layout's themes are `xiyuan-light` and `xiyuan-dark`, Flexoki by default (light: background `#FFFCF0`, foreground `#100F0F`, accent `#205EA6`; dark: background `#100F0F`, foreground `#CECDC3`, accent `#4385BE`). Panel colors are derived by Herdr from these.

## How it behaves

- **Agents** keep the `main` behavior. The Agents list can sort by priority or group by space. Working agents show activity, blocked agents need your attention, done agents have finished since you last looked, and idle agents are available. Helpers use the layout's default and remember individual folds.
- **Theme**: Herdr picks `xiyuan-light` or `xiyuan-dark` with the system's appearance. Inside them:
  - Linux with Omarchy: the current Omarchy theme is written into the theme of its mode (background, foreground, selection, cursor, the 16 terminal colors from Omarchy's `alacritty.toml`, else `colors.toml`, and the accent). It follows within about 2 seconds of an Omarchy theme switch, with a check every 30 seconds as a safety net.
  - macOS and Windows: only the accent is replaced with the system accent color, checked every minute.
  - Any platform: a missing theme file is first written with the Flexoki defaults.
  - Files are only written when their text changes; a failed write posts one warning notification.
- **+** (header, "This computer", and "New space there") makes a new space at once, as in `main`. `Ctrl+Shift+N` is Herdr's default New space.
- **Folder button** opens the folder menu:
  - A digit, or a click on a row, opens a new space in that folder on this computer and closes the menu. An empty slot asks for its folder first (the system folder picker), and remembers it.
  - Shift+digit, or **Set**, picks a new folder for the slot; **×** clears it.
  - **Browse…** or Enter picks any folder once and opens it; Esc closes the menu.
  - The ten folders are kept in shared state `xiyuan.folders` (an array of 10, index = digit).
- **Changes**:
  - A row's box stages or unstages that file; the header box stages or unstages all. Partly staged files show "–".
  - **↺** on the open row turns into a red "Discard?" (or "Delete file?" for new files); a second click within 4 seconds discards. Conflicted files can't be discarded.
  - **Commit** commits what's staged, or everything when nothing is. **Amend** (check box) rewrites the last commit, keeping its message when the field is empty. **Commit & Push** commits, then pushes.
  - **Fetch** runs `git fetch --prune`; **Pull** only fast-forwards; **Push** sets the upstream on a branch's first push.
  - When the window is active, a branch with an upstream fetches on open and about every 5 minutes. Automatic fetch only shows a message if it fails.
  - While a command runs its button shows activity. Results and Git errors show above the commit field.
  - Changes and Files share the repository status scan. Folder changes and a polling interval refresh the panel, with backoff for slow scans and periodic refresh paused while the window is inactive.

## Built from

- **Layout** `layouts/xiyuan.json` starts with `layout.clone main` in 0.1.20. Keep its four layout options and the IDs they target.
  - Set the root theme to `{ "light": "xiyuan-light", "dark": "xiyuan-dark" }` and the preview to `layouts/xiyuan.svg`.
  - In the sidebar, use `xiyuan-spaces` with `{ "part": "spaces" }` for the `spaces` block. The top, Agents and footer blocks keep the built-in `sheet-side`. Append a zero-height `xiyuan-theme` block.
  - In the work column, `sheet-tabs` sits above the `sheet` surface. The `main` terminal block uses `sheet-pane` with `program_background`. Its neighbor `panel` contains the `panel-body` stack. Keep the `files` and `changes` IDs, and pass `{ "bare": true }` to built-in `files` and `xiyuan-changes`.
- **`mods/xiyuan-theme/`** (`{"place":"none"}`, draws nothing): `readTextFile`, `writeTextFile`, `watchFolder` on `~/.local/state/omarchy/current`, `appHome()`, `window().platform`, `notify`. Runs `defaults read -g AppleAccentColor` (macOS) and `reg query HKCU\Software\Microsoft\Windows\DWM /v AccentColor` (Windows, `0xAABBGGRR`). Writes only `themes/xiyuan-light.json` and `themes/xiyuan-dark.json`.
- **`mods/xiyuan-launch/`** (`{"place":"none","title":"Folders","overlay":{"kind":"popup","width":300,"height":420}}`): the folder menu. `pickFolder`, `shared`/`setShared("xiyuan.folders")`, `run("space.new", { folder, machine: "" })`, `closeOverlay(props().overlay)`.
- **`mods/xiyuan-spaces/`** derives from `mod.clone sheet-side` (0.1.20), with the same local modules and context menu. Its extra button calls `openOverlay({ mod: "xiyuan-launch", kind: "popup", width: 300, height: 420 })`. It runs Git queries and `hc` like the original.
- **`mods/xiyuan-changes/`** derives from `mod.clone changes` (0.1.20), which shares Git status scans with built-in Files. Read branch metadata separately from the shared status scan. Add the branch bar, stage boxes, double-click discard, commit/amend/push. Git runs through `exec` in the repo on the selected machine. Path-specific write commands use literal Git pathspecs.
- **Themes** `themes/xiyuan-light.json`, `themes/xiyuan-dark.json`: Flexoki; light uses the 600 shades for normal colors and the 400 shades for bright ones.
- **Art**: `layouts/xiyuan.svg` (the settings preview), `mods/xiyuan-changes/changes.svg`.

## Watch out

- **What it touches**: `xiyuan-theme` reads `~/.local/state/omarchy/current/theme/` and runs `defaults` / `reg`; `xiyuan-changes` runs git in your repos and can push to your remotes; `xiyuan-spaces` runs `git status` like the built-in. None of them reaches the network except through git (fetch, pull, push).
- **Copy the two files in `themes/` before loading a fresh install.** Herdr validates the theme names before starting the layout's mods. A theme chosen in Settings overrides the layout's theme pair.
- On Omarchy the theme files are rewritten to the current Omarchy theme, so editing them by hand doesn't last.
- Write a new mod's `mod.json` before its `main.js`: a folder without `mod.json` gets docked into the layout.
- `window()` is null under `herdr-app check`; use `window()?.platform`.
- `exec` takes no environment and no terminal: git that asks for a password fails with its message (use ssh-agent or a credential helper). Each command times out after 30 seconds.
- The folder menu only opens spaces on this computer: the system folder picker can't browse another machine. Remote machines keep their own + in the spaces list.
- It never force-pushes, resets, merges or rebases. A diverged branch can't Pull (fast-forward only); settle it in a terminal.
- The Changes list shows at most 1,000 files; a diff shows at most 1,500 lines, each cut at 4,000 characters.
- `xiyuan-spaces` and `xiyuan-changes` are clones of 0.1.20. Merge future changes to built-in `sheet-side` and `changes` when updating them.
- Not tested: the macOS and Windows accent paths.

## Done when

- `herdr-app check mods/<name>` passes for all four mods and `herdr-app status` shows no errors after `layout.switch {"name":"xiyuan"}`.
- Settings shows the xiyuan preview picture.
- `themes/xiyuan-light.json` and `xiyuan-dark.json` exist before enabling the layout. Switching the system between light and dark switches the layout's colors. The four Xiyuan options appear in Settings → Look.
- On Omarchy, switching the Omarchy theme changes Herdr's background and terminal colors within a few seconds.
- The folder button opens the menu at the pointer; setting slot 1 and pressing `1` opens a new space in that folder; + and `Ctrl+Shift+N` make a new space without the menu.
- In a git repo with changes, the panel shows the branch bar; ticking a box stages the file (`git status` agrees); ↺ twice discards; Commit with a message makes a commit; Push sets the upstream on a new branch; Pull refuses on a diverged branch.

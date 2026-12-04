# herdr-xiyuan

A [Herdr](https://herdr.dev) layout based on Herdr App 0.1.20's `main`. It brings the joined tab and terminal surface, the new sidebar and the layout controls in Settings → Look, plus

- **Colors that follow the system** — light and dark everywhere; the whole palette of the current Omarchy theme on Linux; the system accent color on macOS and Windows. Flexoki by default.
- **A folder menu** beside New space — ten saved folders, press a digit to open a new space in one.
- **Git in the Changes panel** — stage, discard, commit, amend, fetch, pull (fast-forward only), push. No force push, reset, merge or rebase.

![Xiyuan](preview.png)

## Install

Ask your agent inside Herdr:

```
add herdr.dev/layouts/bladescepter/herdr-xiyuan
```

or point it at this repo: `add github.com/bladescepter/herdr-xiyuan`.

Use Herdr App **0.1.20 or later**. Copy the two `themes/xiyuan-*.json` files first on a fresh install, then copy `layouts/xiyuan.{json,svg}` and the four `mods/xiyuan-*` folders into `~/.config/herdr-app`. Herdr checks the theme names when it loads the layout. Existing Xiyuan installations can keep their current theme files and saved folders. Switch layouts with `Ctrl+Shift+L`.

Heads-up: `xiyuan-changes` runs `git` in your repos and can push; `xiyuan-theme` reads Omarchy's theme folder and runs `defaults` (macOS) or `reg` (Windows) to read the accent color.

See [RECIPE.md](RECIPE.md) for how it is built.

## License

Xiyuan additions are [MIT](LICENSE). The layout and code adapted from Herdr App are covered by its [Apache 2.0 license](LICENSE-APACHE). The default colors are [Flexoki](https://github.com/kepano/flexoki) by Steph Ango (MIT).

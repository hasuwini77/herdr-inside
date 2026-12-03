# Many agents, one keyboard: 17 Herdr habits from the docs

Short habits for people who run a lot of agents at once. Every item is taken from the official docs at **v0.9.5** and links the exact lines. Nothing here was lab-tested in this repo: where the docs are the only evidence, the link is the proof.

The pages live in [`docs/next/website/src/content/docs`](https://github.com/herdrdev/herdr/tree/v0.9.5/docs/next/website/src/content/docs) at the `v0.9.5` tag.

## Find the agent that needs you

**1. Filter the Goto picker by state.** `prefix+g` opens it. Outside search, `b`, `w`, `i`, `d` show only blocked, working, idle or done agents, and `a` shows everything again. `/` searches names, agent kinds, tabs, workspaces, branches and paths. ([keyboard.mdx#L65](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/keyboard.mdx#L65))

**2. Jump to agent 1 to 9 without the picker.** ([configuration.mdx#L177-L188](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L177-L188))

```toml
[keys]
focus_agent = "prefix+alt+1..9"
```

**3. Let Herdr tell you.** A toast appears when a background agent finishes or needs input. Herdr does not show it for the tab you are looking at. `delivery` can be `herdr` (in-app), `terminal` (the outer terminal, also works over SSH), `system` (the OS notification service) or `off`. ([configuration.mdx#L482-L495](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L482-L495))

```toml
[ui.toast]
delivery = "herdr"
delay_seconds = 1

[ui.toast.herdr]
position = "bottom-right"
```

**4. Give "finished" and "needs input" different sounds.** Sounds play through the local client and must be mp3 files. Relative paths start at the config file's folder. You can also mute or unmute per agent, and the `HERDR_DISABLE_SOUND` environment variable turns sound off even when `[ui.sound] enabled = true` ([configuration.mdx#L601](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L601)). ([configuration.mdx#L501-L520](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L501-L520))

```toml
[ui.sound]
done_path = "sounds/done.mp3"
request_path = "sounds/request.mp3"

[ui.sound.agents]
claude = "on"
droid = "off"
```

## Let a script wait, not you

**5. Block until an agent asks for input, then read what it asked.** ([agent-automation.mdx#L112-L118](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/agent-automation.mdx#L112-L118))

```bash
herdr agent wait reviewer --until blocked --timeout 120000
herdr agent read reviewer --source recent-unwrapped --lines 80
```

**6. Send your own toast from any script**, for example when a long test run ends. It uses your `[ui.toast]` delivery, and `--sound` is `none` unless you say otherwise. ([cli-reference.mdx#L137-L140](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/cli-reference.mdx#L137-L140))

```bash
herdr notification show "Tests finished" --body "api: all green" --sound done
```

**7. Put a live number in the tab bar.** A `command` entry runs your script on an interval and shows the last line it printed. A failed run, empty output or a timeout clears the entry. ([configuration.mdx#L322-L334](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L322-L334))

```toml
[ui]
tab_bar_right = [
  { type = "command", command = "~/.config/herdr/status.sh", interval_seconds = 5, timeout_seconds = 2 },
]
```

## Survive a restart

**8. Agents resume their conversation after a server restart, by default.** They start one at a time, 100 ms apart. Only panes with a session reference from an official integration can resume; the rest come back as plain shells. Check yours with `herdr integration status`. ([configuration.mdx#L553-L563](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L553-L563), [session-state.mdx#L111](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/session-state.mdx#L111))

```toml
[session]
resume_agents_on_restore = true
startup_per_agent_delay_ms = 100
```

**9. A lost layout is probably still on disk.** Herdr keeps up to 48 layout snapshots in `session-snapshots/` beside `session.json`. Nothing restores them for you. To get one back: find the session folder with `herdr session list --json`, stop that server, keep a copy of the current `session.json`, copy the snapshot over it, start again. ([session-state.mdx#L47-L54](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/session-state.mdx#L47-L54))

**10. Updating the binary does not update the running server.** Check with `herdr status`. Stopping the server exits every pane process, so do it when your agents can take it. ([troubleshooting.mdx#L62-L71](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/troubleshooting.mdx#L62-L71))

**11. Screen contents can survive a restart too, but it is off for a reason.** Pane output can hold secrets, tokens and prompts, so pane history is opt-in. ([session-state.mdx#L58-L67](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/session-state.mdx#L58-L67))

```toml
[experimental]
pane_history = true
```

## Read and copy without stopping anything

**12. Copy mode does not pause the pane.** `prefix+[` enters it. `/` or `?` searches, `n` and `N` repeat, `v` or Space starts a selection, `y` or Enter copies, `q` or Esc leaves. Output keeps arriving while you read history. With the default prefix, `ctrl+b` enters prefix mode here instead of paging up. A mouse drag copies without copy mode at all. ([keyboard.mdx#L93](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/keyboard.mdx#L93))

**13. Search the key list instead of scrolling it.** `prefix+?`, then `/`. `ctrl+u` clears the filter. ([keyboard.mdx#L18](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/keyboard.mdx#L18))

## Fewer keystrokes

**14. Add direct chords next to the prefix ones.** The docs mapped the default shortcuts of ten terminals plus GNOME and KDE, and found `ctrl+alt` almost unused everywhere. A binding takes a list, so the prefix version keeps working. ([keyboard.mdx#L112-L128](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/keyboard.mdx#L112-L128))

```toml
[keys]
focus_pane_left = ["prefix+h", "ctrl+alt+h"]
next_tab = ["prefix+n", "ctrl+alt+]"]
zoom = ["prefix+z", "ctrl+alt+z"]
```

**15. Name the outer window after the workspace.** Useful when several terminal windows each hold a Herdr. Tokens: `{hostname}`, `{workspace}`, `{tab}`, `{pane}`, `{terminal_title}`. An empty string leaves the title alone. ([configuration.mdx#L338-L351](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L338-L351))

```toml
[ui]
window_title = "{hostname}: {workspace}"
```

## When a status looks wrong

**16. Ask Herdr why.** `explain` shows the final state and the rule that matched. Do not treat `idle` as permission to send input: the docs say an unusual new prompt may show as `idle` instead of `blocked` until Herdr learns that screen. ([agents.mdx#L98-L107](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/agents.mdx#L98-L107), [agents.mdx#L76-L78](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/agents.mdx#L76-L78))

```bash
herdr agent explain <target>
```

Chapter 02 covers where states come from: [How Herdr knows an agent is working](../chapters/02-agent-status.md).

**17. Know where the logs are before you need them.** `herdr.log`, `herdr-client.log` and `herdr-server.log` live in `~/.config/herdr/`. For more detail set `HERDR_LOG=herdr=debug`. A report should include the current log and its rotated siblings. ([troubleshooting.mdx#L110-L120](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/troubleshooting.mdx#L110-L120))

## Two notes for WSL and Windows

- **The cursor is drawn by Herdr, on purpose.** On native Windows and WSL the default is a cell-drawn cursor, because native cursors can flicker or jump while the screen repaints. ([troubleshooting.mdx#L17](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/troubleshooting.mdx#L17))
- **Popup commands get a different variable.** A popup does not receive `HERDR_PANE_ID`. Use `HERDR_ACTIVE_PANE_ID` for the tiled pane underneath. ([configuration.mdx#L209-L210](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L209-L210))

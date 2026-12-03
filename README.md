# Herdr from the inside

Herdr runs your coding agents in panes and tells you which one needs you. This repo explains how it does that, read from its source, with small labs you can run against your own Herdr.

Unofficial. Not affiliated with the Herdr maintainers. Pinned to **Herdr v0.9.5** (`2ecf19a`).

## Chapters

| # | Chapter | Lab |
|---|---|---|
| 01 | [The socket API](chapters/01-socket-api.md) | `node labs/01-socket.mjs` |
| 02 | [How Herdr knows an agent is working](chapters/02-agent-status.md) | `node labs/02-status-watch.mjs` |
| 03 | [Plugins and sidebar metadata](chapters/03-plugins-metadata.md) | `node labs/03-metadata-token.mjs` |
| 04 | [The server, its clients, and a client that stops reading](chapters/04-server-and-clients.md) | `node labs/04-client-stall.mjs --bin <herdr>` |

New chapters land as pull requests. The [changelog notes](whats-new/) track each release.

Short on time? [Many agents, one keyboard](tips/many-agents.md) is 17 habits from the official docs, each linked to its line.

## Run the labs

Labs need Node 20+ and a running Herdr. They have no dependencies. Run them from a pane inside Herdr, so `HERDR_SOCKET_PATH` is set.

```bash
git clone https://github.com/hasuwini77/herdr-inside
cd herdr-inside
node labs/01-socket.mjs
```

Labs 01 and 02 only read. Lab 03 writes one short-lived token to your own pane. Lab 04 never touches your session: it starts a throwaway server in a temporary home, needs `--bin`, Linux and `script`, and removes everything when it ends.

## How claims are checked

Every claim about Herdr points to a file at the pinned tag. If a behaviour changes in a later release, the chapter says so and links the changelog entry. Chapter 04 also covers one fix that is **unreleased master, not in v0.9.5**. Those links use a full commit id and are labelled each time.

## License

MIT for this repo's text and labs. Quoted Herdr code stays Apache-2.0; see [NOTICE](NOTICE).

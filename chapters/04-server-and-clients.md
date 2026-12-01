# 04. The server, its clients, and a client that stops reading

Herdr version: v0.9.5, plus one fix that is only on master. Links to `v0.9.5` show released behaviour. Links to a long commit id (`e8d7d970…`) show **unreleased master, not in v0.9.5**. They can still change before a release.

You close the terminal and your agents keep working. This chapter shows why, how a client attaches, how data reaches it, and what the server does when a client stops reading. The hook is upstream fix #6097, "stop queuing stale screens for tui clients that stop reading" (commit `48987295`, refs #5471).

## Two processes

By default Herdr is a background server plus one or more attached clients. The server owns panes and process state. The client is the terminal UI. Detach with `ctrl+b q` and the server and agents keep running ([concepts.mdx#L69-L75](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/concepts.mdx#L69-L75)).

When you type `herdr`, the launcher asks one question: is a server listening? If yes it attaches. If no it spawns one, waits for its socket, then attaches ([autodetect.rs#L314-L330](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/autodetect.rs#L314-L330)).

The spawned server is built to outlive you:

- It runs as `herdr server` with stdin, stdout and stderr on `/dev/null` ([autodetect.rs#L225-L233](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/autodetect.rs#L225-L233)).
- On Linux and macOS it calls `setsid` before exec, so it has its own session ([platform/mod.rs#L293-L308](https://github.com/herdrdev/herdr/blob/v0.9.5/src/platform/mod.rs#L293-L308)).
- It also installs a `SIGHUP` handler at start, so a hangup cannot stop it ([unix_common.rs#L269-L281](https://github.com/herdrdev/herdr/blob/v0.9.5/src/platform/unix_common.rs#L269-L281)). That arrived in 0.9.4. Scripts that stopped Herdr with `SIGHUP` must use `herdr server stop` or `SIGTERM` ([CHANGELOG.md#L25](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/CHANGELOG.md#L25)).

```rust
command.pre_exec(|| {
    if libc::setsid() < 0 { return Err(std::io::Error::last_os_error()); }
    Ok(())
});
```

The server can tell whether it is a session leader: `getsid(0) == getpid()` ([platform/mod.rs#L310-L313](https://github.com/herdrdev/herdr/blob/v0.9.5/src/platform/mod.rs#L310-L313)). `ping` reports the result as `detached_server_daemon` ([api/server.rs#L70-L74](https://github.com/herdrdev/herdr/blob/v0.9.5/src/api/server.rs#L70-L74)). Chapter 01 shows that call.

So closing the terminal kills the client, not the server. `herdr server stop` is the command that ends panes.

## Two sockets

The server listens on two sockets: `herdr.sock` for the JSON API and `herdr-client.sock` for a binary client protocol ([headless.rs#L5-L6](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless.rs#L5-L6)). If `HERDR_SOCKET_PATH` is set, the client socket path is derived from it by inserting `-client` before `.sock` ([socket_paths.rs#L18-L20](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/socket_paths.rs#L18-L20)).

Chapters 01 to 03 used the first one. The second carries frames: a 4-byte little-endian length, then a bincode payload ([wire.rs#L1646-L1647](https://github.com/herdrdev/herdr/blob/v0.9.5/src/protocol/wire.rs#L1646-L1647)). The protocol version is 22 ([wire.rs#L20](https://github.com/herdrdev/herdr/blob/v0.9.5/src/protocol/wire.rs#L20)) and a frame is capped at 2 MB ([wire.rs#L24](https://github.com/herdrdev/herdr/blob/v0.9.5/src/protocol/wire.rs#L24)).

## Attaching

A client connects to the client socket and sends a hello. The server gives it 4 seconds to do so ([client_transport.rs#L38-L42](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L38-L42)). Then it validates the version, sends `Welcome`, and enters a read loop that turns client messages into server events ([client_transport.rs#L666-L669](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L666-L669)). It also starts a thread named `herdr-client-writer` that owns all writes to that client ([client_transport.rs#L864-L869](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L864-L869)).

There are two kinds of client:

- The normal TUI. It sends an endpoint hello, a JSON object inside a framed message. A plain `herdr` launch passes no attach request, so the client draws its own shell ([handshake.rs#L192-L233](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/handshake.rs#L192-L233), [client/mod.rs#L188](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/mod.rs#L188), [startup.rs#L4-L6](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/startup.rs#L4-L6)). The server tracks it as `ClientConnectionMode::ClientShell` ([headless.rs#L1945-L1946](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless.rs#L1945-L1946)).
- Direct attach (`herdr agent attach`, `herdr terminal attach`). It sends `TerminalHello` and shows one terminal instead of the full UI ([handshake.rs#L223-L232](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/handshake.rs#L223-L232), [startup.rs#L8-L15](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/startup.rs#L8-L15), [agents.mdx#L157-L163](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/agents.mdx#L157-L163)).

Several clients can attach at once, each viewing its own workspace and tab ([concepts.mdx#L73](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/concepts.mdx#L73)).

Detach is a disconnect event. The server logs `client disconnected` and removes that client ([headless.rs#L2646-L2649](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless.rs#L2646-L2649)). With no clients left, pane terminals keep their last size ([configuration.mdx#L65](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L65)).

## What the server sends

Each client has one writer thread and one queue. The queue has two lanes ([client_transport.rs#L120-L126](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L120-L126)):

- **control**: reliable messages such as shutdown, notifications and clipboard writes.
- **render**: droppable frames. "Capacity is one so slow clients cannot build lag."

The state behind them ([client_transport.rs#L273-L280](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L273-L280)):

```rust
struct ClientWriterQueueState {
    control: VecDeque<Vec<u8>>,
    ordered: VecDeque<Vec<u8>>,
    render: Option<Vec<u8>>,
    // ...
}
```

The render lane is one `Option`. If a frame is already waiting, the next `try_send_render` returns `Full` ([client_transport.rs#L320-L331](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L320-L331)). On `Full` the server does not keep the frame. It marks that client as needing a render later ([render.rs#L988-L990](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless/render.rs#L988-L990)). When the writer takes a frame it sends the server a `ClientWriterDrained` event ([client_transport.rs#L960-L963](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L960-L963)), and the server then renders again if one was owed ([headless.rs#L2651-L2656](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless.rs#L2651-L2656); the handler returns true when an event needs a re-render, [headless.rs#L1848](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless.rs#L1848)). A slow client therefore gets a fresh frame when it catches up, not a backlog of old ones.

The writer serves control first, then ordered frames, then the render slot ([client_transport.rs#L356-L368](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L356-L368)).

The TUI client needs more than frames. Its sidebar, tabs and agent states come from a snapshot the server builds for it. On each render the server rebuilds the snapshot and compares it with the last one it sent. If anything differs it bumps a revision number ([render.rs#L626-L660](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless/render.rs#L626-L660)). It then sends up to three framed messages (an optional agent view, the agent completions and the snapshot) down the **control** lane ([render.rs#L720-L722](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless/render.rs#L720-L722)).

## When a client stops reading (v0.9.5)

Put those two facts together.

1. The writer thread does a blocking write. For a TUI client no send timeout is set, so `write_client_stream` falls through to `write_all` ([unix_common.rs#L87-L91](https://github.com/herdrdev/herdr/blob/v0.9.5/src/platform/unix_common.rs#L87-L91)). Only a read-only terminal observer gets a timeout, 30 seconds without progress ([client_transport.rs#L44-L45](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L44-L45), [client_transport.rs#L1072-L1079](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L1072-L1079)).
2. The control lane has no limit. `send_control` pushes onto the `VecDeque` and returns ([client_transport.rs#L310-L318](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L310-L318)).

When a client stops reading, the writer blocks on the full socket. Every later snapshot revision is appended to the control lane and nothing removes it. Each queued snapshot is stale as soon as the next one exists, but the queue keeps all of them. That is what #6097 targets.

I read this from the code. I did not instrument the queue. The lab below measures the effect from outside.

## The fix (unreleased master, not in v0.9.5)

Commit `48987295` touches the client writer, the snapshot send path and the Windows platform file. Links below are at master `e8d7d970`.

**State is replaced, not appended.** The three snapshot messages are now joined into one buffer and sent with `send_state` ([render.rs#L720-L724](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/headless/render.rs#L720-L724)). The queue keeps at most one pending state. A newer state takes the place of the older one ([client_transport.rs#L411-L429](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L411-L429)):

```rust
let previous = state.pending_state.replace(data);
// The newest revision follows every reliable control published before it.
state.controls_before_state = state.control.len();
```

The comment is the ordering rule. The state still comes after every reliable control message queued before it, and `take_control` hands it out at that point ([client_transport.rs#L320-L331](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L320-L331)).

**The control lane has a byte budget.** The limit is 64 MiB per client ([client_transport.rs#L49](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L49)). `reserve` refuses a frame that would pass it ([client_transport.rs#L387-L394](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L387-L394)). The writer releases the bytes as it takes frames ([client_transport.rs#L1098-L1110](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L1098-L1110)).

**Past the budget, the client is dropped.** `disconnect_overflow` logs a warning, closes the writer and shuts the socket down ([client_transport.rs#L498-L510](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L498-L510)). The failed send marks the client broken and the server removes it ([render.rs#L724-L727](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/headless/render.rs#L724-L727)). Each client gets its own queue, so the limit is per client ([client_transport.rs#L995-L999](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L995-L999)). The fix adds a Windows named-pipe version of the socket shutdown ([windows.rs#L75-L87](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/platform/windows.rs#L75-L87)). The Unix one already existed in v0.9.5 ([unix_common.rs#L45-L48](https://github.com/herdrdev/herdr/blob/v0.9.5/src/platform/unix_common.rs#L45-L48)).

Two parts of the fix do different jobs. Replacing the state keeps snapshots from piling up at all. The byte cap protects against the other reliable messages. From the code, a client that only misses snapshots should not reach the cap. The lab agrees, but I did not read a test for it, so treat it as likely rather than proven.

## Try it

The lab starts its own throwaway server in a temporary home. It never touches your session. Each Herdr process runs under `env -i` with `HOME`, `XDG_RUNTIME_DIR`, `HERDR_CONFIG_PATH` and `HERDR_SOCKET_PATH` pinned to that directory. Before each call that changes state it checks that the socket is inside the temp dir and that the server's own environment carries that socket path. It ends the server with `kill <pid>` and never runs `herdr server stop`.

It needs Linux and `script` from util-linux, because the TUI needs a pty.

```bash
node labs/04-client-stall.mjs --dry-run                       # print the plan, start nothing
node labs/04-client-stall.mjs --bin "$(command -v herdr)"     # about 20 seconds
```

Steps:

1. Attach a real TUI client in a pty. It starts the server. Create 20 workspaces.
2. Close the pty. Check the server, the pane shell and the API.
3. Attach a new client. Warm up with 1000 workspace renames, then do 4000 more and read the server's `VmRSS` from `/proc`.
4. Send the client `SIGSTOP`, so it stops reading. Do 4000 more renames and read `VmRSS` again.
5. Resume, close, kill the server, delete the temp dir.

Renames are cheap API calls that change the snapshot. Each one gives the server a new revision to send.

Both runs below are recorded output ([v0.9.5](../fixtures/04-stall-v0.9.5.json), [master](../fixtures/04-stall-master.json)). The master binary is `e8d7d970` and reports itself as `0.9.5`, because the version number has not moved. Both binaries carry local UI-only patches.

| After closing the client | v0.9.5 | master |
| --- | --- | --- |
| client process alive | no | no |
| server process alive | yes | yes |
| pane shell alive | yes | yes |
| workspaces via the API | 21 | 21 |

| Server `VmRSS`, 4000 renames per row | v0.9.5 | master |
| --- | --- | --- |
| client reading | +640 kB | +232 kB |
| client stopped | **+2176 kB** | **+128 kB** |
| after the client resumes | 28800 kB, from 29616 | 27932 kB, unchanged |

The first table is the server/client split. The second is the fix. On v0.9.5 the server grows by a few MB while the client is stopped, and gives some back when the client resumes and the queue drains. On master it stays flat.

## Gotchas

- **Numbers are one run each, and they are noisy.** In earlier trial runs, with slightly different counts, v0.9.5 grew by 2 to 4 MB while stopped and master by 0 to 0.2 MB. A rerun of v0.9.5 after recording gave +1280 kB reading and +1920 kB stopped, and 2176 kB released on resume. The gap between the two phases is smaller there. What held in every run: master stayed within a few hundred kB, and v0.9.5 grew while the client was stopped and shrank after it resumed.
- **`VmRSS` is a proxy.** It shows the process got bigger, not that the control lane is the cause. The code reading above gives the cause. The lab only shows the effect.
- **`SIGSTOP` is one way to stall.** A frozen SSH link or a suspended terminal may behave differently at the socket.
- **Growth needs state changes.** An idle session adds nothing to the queue. A busy one with many panes changing state adds snapshots faster.
- **This is the TUI path.** Direct attach and observers use other code. An observer already had a 30 second timeout in v0.9.5.
- **`herdr server stop` ends your agents.** Closing the terminal does not.
- **Master can change.** Re-check the links after a release. If the fix ships, the `v0.9.5` links in the stall section describe old behaviour.

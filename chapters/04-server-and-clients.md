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

So closing the terminal kills the client, not the server. `herdr server stop` is the command that ends the session and stops its panes ([concepts.mdx#L77-L81](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/concepts.mdx#L77-L81)).

## Two sockets

The server listens on two sockets: `herdr.sock` for the JSON API and `herdr-client.sock` for a binary client protocol ([headless.rs#L5-L6](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless.rs#L5-L6)). If `HERDR_SOCKET_PATH` is set, the client socket path is derived from it by inserting `-client` before `.sock` ([socket_paths.rs#L18-L20](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/socket_paths.rs#L18-L20)).

Chapters 01 to 03 used the first one. The second carries frames: a 4-byte little-endian length, then a bincode payload ([wire.rs#L1646-L1647](https://github.com/herdrdev/herdr/blob/v0.9.5/src/protocol/wire.rs#L1646-L1647)). The protocol version is 22 ([wire.rs#L20](https://github.com/herdrdev/herdr/blob/v0.9.5/src/protocol/wire.rs#L20)) and a frame is capped at 2 MiB ([wire.rs#L24](https://github.com/herdrdev/herdr/blob/v0.9.5/src/protocol/wire.rs#L24)).

## Attaching

A client connects to the client socket and sends a hello. The server gives it 4 seconds to do so ([client_transport.rs#L38-L42](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L38-L42)). Then it validates the version, sends `Welcome`, and enters a read loop that turns client messages into server events ([client_transport.rs#L666-L669](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L666-L669)). It also starts a thread named `herdr-client-writer` that owns all writes to that client ([client_transport.rs#L864-L869](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L864-L869)).

There are two kinds of client:

- The normal TUI. It sends an endpoint hello, a JSON object inside a framed message. A plain `herdr` launch passes no attach request, so the client draws its own shell ([handshake.rs#L192-L233](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/handshake.rs#L192-L233), [client/mod.rs#L188](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/mod.rs#L188), [startup.rs#L4-L6](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/startup.rs#L4-L6)). The server tracks it as `ClientConnectionMode::ClientShell` ([headless.rs#L1945-L1946](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless.rs#L1945-L1946)).
- Direct attach (`herdr agent attach`, `herdr terminal attach`). It sends `TerminalHello` and shows one terminal instead of the full UI ([handshake.rs#L223-L232](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/handshake.rs#L223-L232), [startup.rs#L8-L15](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/startup.rs#L8-L15), [agents.mdx#L157-L163](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/agents.mdx#L157-L163)).

Several clients can attach at once, each viewing its own workspace and tab ([concepts.mdx#L73](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/concepts.mdx#L73)).

A clean detach (`ctrl+b q`) makes the TUI send a `Detach` message ([shell_runtime.rs#L707-L709](https://github.com/herdrdev/herdr/blob/v0.9.5/src/client/shell_runtime.rs#L707-L709)). The read loop turns it into a `ClientDetach` event ([client_transport.rs#L1366-L1368](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L1366-L1368)), and the server logs `client detached` and removes the client ([headless.rs#L2640-L2645](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless.rs#L2640-L2645)). If the terminal just closes, no `Detach` arrives. The read loop sees end of file and sends `ClientDisconnected` instead ([client_transport.rs#L1019-L1023](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L1019-L1023)), which removes the client the same way ([headless.rs#L2646-L2649](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless.rs#L2646-L2649)). With no clients left, pane terminals keep their last size ([configuration.mdx#L65](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/configuration.mdx#L65)).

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

The TUI client needs more than frames. The server also builds a snapshot of session state for it: workspaces (label, git branch, tokens, agent status) and tabs, among other fields ([client_shell.rs#L58-L120](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_shell.rs#L58-L120)). On each render the server rebuilds the snapshot and compares it with the last one it sent. If anything differs it bumps a revision number ([render.rs#L626-L660](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless/render.rs#L626-L660)). It then sends up to three framed messages (an optional agent view, the agent completions and the snapshot) down the **control** lane ([render.rs#L720-L722](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless/render.rs#L720-L722)).

## When a client stops reading (v0.9.5)

Put those two facts together.

1. The writer thread does a blocking write. For a TUI client no send timeout is set, so `write_client_stream` falls through to `write_all` ([unix_common.rs#L87-L91](https://github.com/herdrdev/herdr/blob/v0.9.5/src/platform/unix_common.rs#L87-L91)). Only a read-only terminal observer gets a timeout, 30 seconds without progress ([client_transport.rs#L44-L45](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L44-L45), [client_transport.rs#L1072-L1079](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L1072-L1079)).
2. The control lane has no limit. `send_control` pushes onto the `VecDeque` and returns ([client_transport.rs#L310-L318](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_transport.rs#L310-L318)).

When a client stops reading, the writer blocks on the full socket. Every later snapshot revision is appended to the control lane and nothing removes it. Each queued snapshot is stale as soon as the next one exists, but the queue keeps all of them. That is what #6097 targets.

This comes from reading the code. The queue itself was not instrumented. The lab below measures the effect from outside.

## The fix (unreleased master, not in v0.9.5)

Commit `48987295` touches the client writer, the snapshot send path and the Windows platform file. Links below are at master `e8d7d970`.

**State is replaced, not appended.** The three snapshot messages are now joined into one buffer and sent with `send_state` ([render.rs#L720-L724](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/headless/render.rs#L720-L724)). The queue keeps at most one pending state. A newer state takes the place of the older one ([client_transport.rs#L411-L429](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L411-L429)):

```rust
let previous = state.pending_state.replace(data);
// The newest revision follows every reliable control published before it.
state.controls_before_state = state.control.len();
```

The comment is the ordering rule. The state still comes after every reliable control message queued before it, and `take_control` hands it out at that point ([client_transport.rs#L320-L331](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L320-L331)).

**The control lane has a byte budget.** The limit is 64 MiB per client ([client_transport.rs#L49](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L49)). `reserve` refuses a frame that would pass it ([client_transport.rs#L387-L394](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L387-L394)). The writer releases a frame's bytes after its write returns ([client_transport.rs#L1098-L1110](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L1098-L1110)).

**Past the budget, the client is dropped.** `disconnect_overflow` logs a warning, closes the writer and shuts the socket down ([client_transport.rs#L498-L510](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L498-L510)). The failed send marks the client broken and the server removes it ([render.rs#L724-L727](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/headless/render.rs#L724-L727)). Each client gets its own queue, so the limit is per client ([client_transport.rs#L995-L999](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L995-L999)). The fix adds a Windows named-pipe version of the socket shutdown ([windows.rs#L75-L87](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/platform/windows.rs#L75-L87)). The Unix one already existed in v0.9.5 ([unix_common.rs#L45-L48](https://github.com/herdrdev/herdr/blob/v0.9.5/src/platform/unix_common.rs#L45-L48)).

Two parts of the fix do different jobs. Replacing the state keeps snapshots from piling up at all. The byte cap protects against the other reliable messages. A unit test covers the first part: it sends 250 states of 8 KiB each into a queue with a 32 KiB limit; after the first is claimed by the writer, only the newest of the rest comes out ([client_transport.rs#L1712-L1726](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/server/client_transport.rs#L1712-L1726)). A client that only misses snapshots therefore does not reach the cap.

## Try it

The lab starts its own throwaway server in a temporary home. It never touches your session. Each Herdr process runs under `env -i` with `HOME`, `XDG_RUNTIME_DIR`, `HERDR_CONFIG_PATH` and `HERDR_SOCKET_PATH` pinned to that directory. Before each call that changes state it checks that the socket is inside the temp dir and that the server's own environment carries that socket path. It ends the server with `kill <pid>` and never runs `herdr server stop`. At the end it kills any process that still carries that socket path.

It needs Linux and `script` from util-linux, because the TUI needs a pty.

```bash
node labs/04-client-stall.mjs --dry-run                                  # print the plan, start nothing
node labs/04-client-stall.mjs --bin "$(command -v herdr)"                # one run, about 25 seconds
node labs/04-client-stall.mjs --bin "$(command -v herdr)" --repeat 3     # three fresh servers in a row
```

Steps in each run:

1. Attach a real TUI client in a pty. It starts the server. Create 20 workspaces.
2. Close the pty, the way closing a terminal window does. Check the client, the server, the pane shell and the API.
3. Attach a new client. Warm up with 1000 workspace renames, then do 6000 more and sample the server's `VmRSS` from `/proc` every 1000.
4. Send the client `SIGSTOP`, so it stops reading. Do 6000 more renames with the same sampling.
5. Resume, close, kill the server, delete the temp dir.

A rename is a cheap API call that changes the snapshot (the workspace label is in it, [client_shell.rs#L84-L86](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/client_shell.rs#L84-L86)). Each one gives the server a new revision to send.

Both files below are recorded output, three runs each ([v0.9.5](../fixtures/04-stall-v0.9.5.json), [master](../fixtures/04-stall-master.json)). The master binary is `e8d7d970`. It reports itself as `0.9.5`, because the version number has not moved. Both binaries carry local UI-only patches.

**The split.** In all six runs the same thing happened after the pty closed: the client exited on its own, the server stayed alive, the pane shell stayed alive, and the API still listed 21 workspaces. Before that, the server was a session leader and `ping` reported `detached_server_daemon: true`.

**The stalled client.** Server `VmRSS` change per 6000 renames, in kB, one value per run:

| Phase | v0.9.5 | master |
| --- | --- | --- |
| client reading | +716, +1336, +708 | +284, +128, +128 |
| client stopped | **+2944, +8064, +3072** | **+128, +0, +128** |

The samples taken every 1000 renames tell the same story. On v0.9.5 the stopped phase climbs at every sample, for example 27728, 27984, 28624, 29008, 29776, 30288, 30672. On master the seven samples of that phase span at most 128 kB, for example 27292, 27420, 27420, 27420, 27420, 27420, 27420.

This is consistent with the code reading above: on v0.9.5 each revision is queued for a client that cannot read, and on master it replaces the previous one. It is not proof of the cause. The lab sees only the size of the process.

## Gotchas

- **Three runs per binary, not a benchmark.** The size of the growth moves from run to run: 2.9 to 8.1 MB on v0.9.5 while stopped. The pattern held in all six: master stayed within 128 kB while stopped, and v0.9.5 grew at every sample.
- **A reading client also grows a little on v0.9.5** in these runs, more than on master. The lab does not explain that.
- **After the resume, memory dropped** by 0.9 to 3.4 MB in all three v0.9.5 runs, taken one second after `SIGCONT`. On master it dropped by 0, 0 and 380 kB. The larger drop on v0.9.5 fits a queue draining, but master also moved once, and `VmRSS` is only a rough view of what the allocator returns.
- **`VmRSS` is a proxy.** It shows the process got bigger, not that the control lane is the cause.
- **`SIGSTOP` is one way to stall.** A frozen SSH link or a suspended terminal may behave differently at the socket.
- **Growth needs state changes.** An idle session adds nothing to the queue. A busy one with many panes changing state adds snapshots faster.
- **This is the TUI path.** Direct attach and observers use other code. An observer already had a 30 second timeout in v0.9.5.
- **`herdr server stop` ends your agents.** Closing the terminal does not (see the first section).
- **Master can change.** Re-check the links after a release. If the fix ships, the `v0.9.5` links in the stall section describe old behaviour.

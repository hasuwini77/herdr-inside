#!/usr/bin/env node
// Lab 04: the Herdr server outlives its client, and a stopped client costs memory.
//
// This lab starts its OWN throwaway Herdr server in a temporary home. It never
// touches your running session. One run does this:
//   1. attaches a real Herdr TUI client (inside a pty), then closes the pty.
//      The server and the pane shell keep running.
//   2. attaches a client again, warms the server up, and renames workspaces
//      through the API while the client reads.
//   3. sends that client SIGSTOP, so it stops reading, and renames the same
//      number of times again.
// It samples the server's memory (VmRSS from /proc) every 1000 renames.
//
// Bounds per run: 1000 warm-up + 2 x 6000 API calls, 30 s per phase, 20 small
// workspaces, a few MB of extra server memory on a build that queues. The temp
// dir and every process it started are removed at the end, also on Ctrl-C.
//
// Zero dependencies, Node 20+, Linux only (it reads /proc and uses `script`).
//   node labs/04-client-stall.mjs --bin /path/to/herdr            # one run, narrated
//   node labs/04-client-stall.mjs --bin /path/to/herdr --repeat 3 # three runs, fresh server each
//   node labs/04-client-stall.mjs --bin /path/to/herdr --json     # JSON on stdout, narration on stderr
//   node labs/04-client-stall.mjs --dry-run                       # print the plan, start nothing
// Add --label "text" to store a note (for example the git revision) in the JSON.
//
// Safety rules the code enforces:
//   - every Herdr process is started through `env -i` with HOME, XDG_RUNTIME_DIR,
//     HERDR_CONFIG_PATH and HERDR_SOCKET_PATH pinned to the temp dir;
//   - before each state-changing call it checks that the socket is a socket
//     inside the temp dir and that the server pid carries that same
//     HERDR_SOCKET_PATH in /proc/<pid>/environ;
//   - every signal sent to a raw pid passes the same environ check first;
//   - it never runs `herdr server stop`; it ends its own server with kill <pid>;
//   - at the end it kills any process that still carries that socket path.

import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

process.stdout.on("error", (err) => {
  if (err.code === "EPIPE") process.exit(0);
  throw err;
});

const args = process.argv.slice(2);
const flagValue = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const dryRun = args.includes("--dry-run");
const asJson = args.includes("--json");
const bin = flagValue("--bin") ? path.resolve(flagValue("--bin")) : null;
const label = flagValue("--label");
const repeat = Math.min(Math.max(Number(flagValue("--repeat") ?? 1) || 1, 1), 5);

const WORKSPACES = 20;
const WARMUP_RENAMES = 1000;
const RENAMES_PER_PHASE = 6000;
const SAMPLE_EVERY = 1000;
const PHASE_MAX_MS = 30_000;
const LABEL_PAD = "x".repeat(60);

const say = (line = "") => (asJson ? console.error(line) : console.log(line));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (dryRun) {
  say("Plan (nothing is started):");
  say("  1. mkdtemp /tmp/hi4.XXXXXX with home/, run/ and a config.toml (onboarding off, update checks off)");
  say("  2. env -i HOME=.. XDG_RUNTIME_DIR=.. HERDR_CONFIG_PATH=.. HERDR_SOCKET_PATH=.. PATH=.. script -qfec 'exec <bin>' /dev/null");
  say("     (the client starts the server for us, detached, in that temp home)");
  say("  3. ping, create 20 workspaces, read pane.process_info of the first pane");
  say("  4. close the client's pty; check the client exits, the server pid and the pane shell stay alive");
  say("  5. attach a new client; 1000 warm-up renames, then 6000 renames, sampling server VmRSS every 1000");
  say("  6. SIGSTOP that client; 6000 more renames with the same sampling");
  say("  7. SIGCONT, close the client, kill <server pid>, rm -rf the temp dir; repeat for --repeat N (max 5)");
  say("Needs: --bin <path to a herdr binary>, Linux, `script` from util-linux.");
  process.exit(0);
}

if (process.platform !== "linux") {
  console.error("This lab reads /proc and needs util-linux `script`: Linux only.");
  process.exit(1);
}
if (!bin || !fs.existsSync(bin)) {
  console.error("Pass --bin <path to a herdr binary>. Use --dry-run to see the plan.");
  process.exit(1);
}
const scriptBin = (process.env.PATH ?? "")
  .split(":")
  .map((d) => path.join(d, "script"))
  .find((p) => fs.existsSync(p));
if (!scriptBin) {
  console.error("`script` (util-linux) was not found on PATH.");
  process.exit(1);
}

// A zombie has exited and only waits to be reaped, so it does not count as alive.
const alive = (pid) => {
  try {
    const st = fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "")[0];
    return st !== "Z" && st !== "X";
  } catch {
    return false;
  }
};
const rssKb = (pid) => Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))[1]);
// /proc/<pid>/stat: pid (comm) state ppid pgrp session ...; comm may hold spaces.
const sessionOf = (pid) => Number(fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "").split(" ")[3]);

let activeRun = null; // the run in progress, so Ctrl-C can clean it up

async function oneRun() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "hi4."));
  fs.mkdirSync(path.join(state, "home"));
  fs.mkdirSync(path.join(state, "run"));
  fs.writeFileSync(
    path.join(state, "config.toml"),
    "onboarding = false\n\n[update]\nversion_check = false\nmanifest_check = false\n",
  );
  const sockPath = path.join(state, "home", ".config", "herdr", "herdr.sock");
  const logPath = path.join(state, "home", ".config", "herdr", "herdr-server.log");
  const sockPin = `HERDR_SOCKET_PATH=${sockPath}`;
  const pins = [
    `HOME=${path.join(state, "home")}`,
    `XDG_RUNTIME_DIR=${path.join(state, "run")}`,
    `HERDR_CONFIG_PATH=${path.join(state, "config.toml")}`,
    sockPin,
    `PATH=${process.env.PATH}`,
    "SHELL=/bin/sh",
    "TERM=xterm-256color",
  ];
  let serverPid = null;
  const clients = []; // { pty, pid }

  // True only if this pid carries our pinned socket path in its environment.
  const isOurs = (pid) => {
    try {
      return fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(sockPin);
    } catch {
      return false;
    }
  };
  const signalOurs = (pid, sig) => {
    if (pid && alive(pid) && isOurs(pid)) process.kill(pid, sig);
  };

  // The guard. Throws unless the socket and the server pid are provably ours.
  const assertIsolated = () => {
    if (!sockPath.startsWith(state + path.sep)) throw new Error("socket path is outside the temp dir");
    if (!fs.statSync(sockPath).isSocket()) throw new Error("socket path is not a socket");
    if (!serverPid || !alive(serverPid)) throw new Error("server pid is not alive");
    if (!isOurs(serverPid)) throw new Error("server pid is not ours");
  };

  // One request per connection, one JSON line each way. Only ever our own socket.
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const sock = net.createConnection(sockPath);
      let buf = "";
      sock.setTimeout(5000, () => sock.destroy(new Error("socket timeout")));
      sock.on("connect", () => sock.write(JSON.stringify({ id: "lab04", method, params }) + "\n"));
      sock.on("data", (chunk) => {
        buf += chunk;
        if (buf.includes("\n")) sock.end();
      });
      sock.on("error", reject);
      sock.on("close", () => (buf.includes("\n") ? resolve(JSON.parse(buf)) : reject(new Error("no reply"))));
    });

  // Start a real TUI client in a pty. The first client also starts the server.
  async function attachClient(tag) {
    const pidFile = path.join(state, `${tag}.pid`);
    const inner = `echo $$ > ${pidFile}; stty cols 120 rows 40; exec ${bin}`;
    const pty = spawn("/usr/bin/env", ["-i", ...pins, scriptBin, "-qfec", inner, "/dev/null"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    pty.stdout.on("data", () => {}); // keep the pty drained; the stalled client is stopped by SIGSTOP, not by us
    pty.stderr.on("data", () => {});
    for (let i = 0; i < 60 && !fs.existsSync(pidFile); i++) await sleep(100);
    const entry = { pty, pid: Number(fs.readFileSync(pidFile, "utf8")) };
    clients.push(entry);
    return entry;
  }

  // Close the pty (the client gets SIGHUP) and wait for the client to exit on its own.
  // SIGKILL is only a fallback, and the result says whether it was needed.
  async function closeClient(entry) {
    signalOurs(entry.pid, "SIGCONT"); // a stopped process cannot act on SIGHUP
    try { entry.pty.kill("SIGCONT"); } catch {} // `script` stops itself when its child is stopped
    try { entry.pty.kill("SIGTERM"); } catch {} // ends `script`, which closes the pty
    for (let i = 0; i < 30; i++) {
      if (!alive(entry.pid)) break;
      await sleep(100);
    }
    let result = "exited_when_pty_closed";
    if (alive(entry.pid)) {
      signalOurs(entry.pid, "SIGKILL");
      result = "needed_sigkill";
      await sleep(300);
    }
    clients.splice(clients.indexOf(entry), 1);
    return result;
  }

  async function waitForServer() {
    for (let i = 0; i < 60; i++) {
      try {
        return await call("ping");
      } catch {
        await sleep(200);
      }
    }
    throw new Error("server did not answer ping");
  }

  async function renamePhase(ids, startAt, count) {
    const t0 = Date.now();
    const samples = [rssKb(serverPid)];
    let done = 0;
    let errors = 0;
    while (done < count && Date.now() - t0 < PHASE_MAX_MS) {
      assertIsolated();
      const r = await call("workspace.rename", {
        workspace_id: ids[(startAt + done) % ids.length],
        label: `${LABEL_PAD}${startAt + done}`,
      });
      if (!r.result) errors++;
      done++;
      if (done % SAMPLE_EVERY === 0) samples.push(rssKb(serverPid));
    }
    const end = rssKb(serverPid);
    return {
      renames: done,
      errors,
      ms: Date.now() - t0,
      rss_start_kb: samples[0],
      rss_end_kb: end,
      rss_delta_kb: end - samples[0],
      rss_samples_kb: samples,
    };
  }

  // Ends everything this run started, then removes the temp dir.
  const cleanup = async () => {
    for (const c of [...clients]) await closeClient(c).catch(() => {});
    try {
      assertIsolated();
      process.kill(serverPid, "SIGTERM");
    } catch {}
    for (let i = 0; i < 30 && serverPid && alive(serverPid); i++) await sleep(100);
    // Last sweep: end any process that still carries this run's socket path.
    for (const name of fs.readdirSync("/proc")) {
      const pid = Number(name);
      if (pid && pid !== process.pid && isOurs(pid)) {
        try { process.kill(pid, "SIGKILL"); } catch {}
      }
    }
    fs.rmSync(state, { recursive: true, force: true });
  };
  activeRun = { cleanup };

  try {
    say(`Binary: ${path.basename(bin)}   temp home: ${state}`);

    // 1. attach, then close the terminal
    const first = await attachClient("c1");
    const pong = await waitForServer();
    await sleep(1500);
    const startLine = fs.readFileSync(logPath, "utf8").split("\n").find((l) => l.includes('event="app.startup"'));
    serverPid = Number(/pid=(\d+)/.exec(startLine)[1]);
    assertIsolated();
    const ids = [];
    for (let i = 0; i < WORKSPACES; i++) {
      const r = await call("workspace.create", { label: `ws-${i}`, focus: false });
      ids.push(r.result.workspace.workspace_id);
    }
    const listBefore = await call("workspace.list");
    const paneBefore = (await call("pane.list")).result.panes[0].pane_id;
    const shellPid = (await call("pane.process_info", { pane_id: paneBefore })).result.process_info.shell_pid;
    const before = {
      server_pid: serverPid,
      server_is_session_leader: sessionOf(serverPid) === serverPid,
      client_pid: first.pid,
      version: pong.result.version,
      detached_server_daemon: pong.result.capabilities.detached_server_daemon,
      workspaces: listBefore.result.workspaces.length,
      pane_shell_pid: shellPid,
    };
    say(`attached: client pid ${first.pid}, server pid ${serverPid}, ${before.workspaces} workspaces`);

    const closeResult = await closeClient(first);
    await sleep(1000);
    assertIsolated();
    const pongAfter = await call("ping");
    const listAfter = await call("workspace.list");
    const after = {
      client_close: closeResult,
      client_alive: alive(first.pid),
      server_alive: alive(serverPid),
      ping_type: pongAfter.result.type,
      workspaces: listAfter.result.workspaces.length,
      pane_shell_alive: alive(shellPid),
    };
    say(`pty closed: client ${closeResult}, server alive=${after.server_alive}, pane shell alive=${after.pane_shell_alive}`);

    // 2 and 3. a client that reads, then the same client stopped
    const second = await attachClient("c2");
    await sleep(2000);
    assertIsolated();
    await renamePhase(ids, 0, WARMUP_RENAMES); // lets the allocator settle; not recorded
    const reading = await renamePhase(ids, WARMUP_RENAMES, RENAMES_PER_PHASE);
    say(`client reading : ${reading.renames} renames, VmRSS ${reading.rss_start_kb} -> ${reading.rss_end_kb} kB (${reading.rss_delta_kb >= 0 ? "+" : ""}${reading.rss_delta_kb})`);

    signalOurs(second.pid, "SIGSTOP");
    await sleep(500);
    const stopped = await renamePhase(ids, WARMUP_RENAMES + RENAMES_PER_PHASE, RENAMES_PER_PHASE);
    say(`client stopped : ${stopped.renames} renames, VmRSS ${stopped.rss_start_kb} -> ${stopped.rss_end_kb} kB (${stopped.rss_delta_kb >= 0 ? "+" : ""}${stopped.rss_delta_kb})`);

    signalOurs(second.pid, "SIGCONT");
    try { second.pty.kill("SIGCONT"); } catch {} // wake `script` too, so the pty drains again
    await sleep(1000);
    const afterResume = rssKb(serverPid);
    say(`client resumed : VmRSS ${afterResume} kB`);

    return {
      reported_version: pong.result.version,
      split: { before_client_closed: before, after_client_closed: after },
      memory: { client_reading: reading, client_stopped: stopped, after_resume_rss_kb: afterResume },
    };
  } finally {
    await cleanup();
    activeRun = null;
  }
}

async function onSignal(code) {
  if (activeRun) await activeRun.cleanup().catch(() => {});
  process.exit(code);
}
process.on("SIGINT", () => onSignal(130));
process.on("SIGTERM", () => onSignal(143));

let exitCode = 0;
const runs = [];
try {
  for (let i = 0; i < repeat; i++) {
    if (repeat > 1) say(`\n--- run ${i + 1} of ${repeat} ---`);
    runs.push(await oneRun());
  }
  if (asJson) {
    console.log(
      JSON.stringify(
        {
          _note: "Recorded output of labs/04-client-stall.mjs. Real runs against throwaway servers in temp homes.",
          label,
          binary: path.basename(bin),
          reported_version: runs[0].reported_version,
          runs: runs.map(({ split, memory }) => ({ split, memory })),
        },
        null,
        2,
      ),
    );
  }
} catch (err) {
  console.error(`lab failed: ${err.message}`);
  exitCode = 1;
}
process.exit(exitCode);

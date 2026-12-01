#!/usr/bin/env node
// Lab 04: the Herdr server outlives its client, and a stopped client costs memory.
//
// This lab starts its OWN throwaway Herdr server in a temporary home. It never
// touches your running session. It does three things:
//   1. attaches a real Herdr TUI client (inside a pty), then closes it.
//      The server and the pane shell keep running.
//   2. attaches a client again and sends it SIGSTOP, so it stops reading.
//   3. renames workspaces through the API and samples the server's memory
//      (VmRSS) while the client reads, then while it is stopped.
//
// Bounds: 1000 warm-up + 2 x 4000 API calls, 25 s per phase, 20 small workspaces, about 30 MB
// of server memory on a build that queues. The temp dir and every process it
// starts are removed at the end, also on Ctrl-C.
//
// Zero dependencies, Node 20+, Linux only (it reads /proc and uses `script`).
//   node labs/04-client-stall.mjs --bin /path/to/herdr            # run, narrate on stdout
//   node labs/04-client-stall.mjs --bin /path/to/herdr --json     # JSON on stdout, narration on stderr
//   add --label "text" to store a note (for example the git revision) in the JSON
//   node labs/04-client-stall.mjs --dry-run                       # print the plan, start nothing
//
// Safety rules the code enforces:
//   - every Herdr process runs under `env -i` with HOME, XDG_RUNTIME_DIR,
//     HERDR_CONFIG_PATH and HERDR_SOCKET_PATH pinned to the temp dir;
//   - before each state-changing call it checks that the socket is a socket
//     inside the temp dir and that the server pid carries that same
//     HERDR_SOCKET_PATH in /proc/<pid>/environ;
//   - it never runs `herdr server stop`; it ends its own server with kill <pid>.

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
const dryRun = args.includes("--dry-run");
const asJson = args.includes("--json");
const binIdx = args.indexOf("--bin");
const bin = binIdx >= 0 ? path.resolve(args[binIdx + 1] ?? "") : null;
const labelIdx = args.indexOf("--label");
const label = labelIdx >= 0 ? args[labelIdx + 1] : null; // free text stored in the JSON, e.g. a git revision

const WORKSPACES = 20;
const WARMUP_RENAMES = 1000;
const RENAMES_PER_PHASE = 4000;
const PHASE_MAX_MS = 25_000;
const LABEL_PAD = "x".repeat(60);

const say = (line = "") => (asJson ? console.error(line) : console.log(line));

if (dryRun) {
  say("Plan (nothing is started):");
  say("  1. mkdtemp /tmp/hi4.XXXXXX with home/, run/ and a config.toml (onboarding off, update checks off)");
  say("  2. env -i HOME=.. XDG_RUNTIME_DIR=.. HERDR_CONFIG_PATH=.. HERDR_SOCKET_PATH=.. script -qfec 'exec <bin>'");
  say("     (the client starts the server for us, detached, in that temp home)");
  say("  3. ping, create 20 workspaces, read pane.process_info of the first pane");
  say("  4. close the client's pty; check the server pid and the pane shell are still alive");
  say("  5. attach a new client; rename workspaces 4000 times (after 1000 warm-up), sample server VmRSS");
  say("  6. SIGSTOP that client; rename 4000 more times, sample VmRSS again");
  say("  7. SIGCONT, close the client, kill <server pid>, rm -rf the temp dir");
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const state = fs.mkdtempSync(path.join(os.tmpdir(), "hi4."));
fs.mkdirSync(path.join(state, "home"));
fs.mkdirSync(path.join(state, "run"));
fs.writeFileSync(
  path.join(state, "config.toml"),
  "onboarding = false\n\n[update]\nversion_check = false\nmanifest_check = false\n",
);
const sockPath = path.join(state, "home", ".config", "herdr", "herdr.sock");
const logPath = path.join(state, "home", ".config", "herdr", "herdr-server.log");
const pins = [
  `HOME=${path.join(state, "home")}`,
  `XDG_RUNTIME_DIR=${path.join(state, "run")}`,
  `HERDR_CONFIG_PATH=${path.join(state, "config.toml")}`,
  `HERDR_SOCKET_PATH=${sockPath}`,
  `PATH=${process.env.PATH}`,
  "SHELL=/bin/sh",
  "TERM=xterm-256color",
];

let serverPid = null;
const clients = []; // { pty, pid }

// One request per connection, one JSON line each way. Only ever our own socket.
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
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
}

// A zombie has exited and only waits to be reaped, so it does not count as alive.
const alive = (pid) => {
  try {
    const state = fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "")[0];
    return state !== "Z" && state !== "X";
  } catch {
    return false;
  }
};

// The guard. Throws unless the socket and the server pid are provably ours.
function assertIsolated() {
  if (!sockPath.startsWith(state + path.sep)) throw new Error("socket path is outside the temp dir");
  if (!fs.statSync(sockPath).isSocket()) throw new Error("socket path is not a socket");
  if (!serverPid || !alive(serverPid)) throw new Error("server pid is not alive");
  const environ = fs.readFileSync(`/proc/${serverPid}/environ`, "utf8").split("\0");
  if (!environ.includes(`HERDR_SOCKET_PATH=${sockPath}`)) throw new Error("server pid is not ours");
}

const rssKb = () => Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${serverPid}/status`, "utf8"))[1]);
// /proc/<pid>/stat: pid (comm) state ppid pgrp session ...; comm may hold spaces.
const sessionOf = (pid) => Number(fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "").split(" ")[3]);

// Start a real TUI client in a pty. The first client also starts the server.
async function attachClient(tag) {
  const pidFile = path.join(state, `${tag}.pid`);
  const inner = `echo $$ > ${pidFile}; stty cols 120 rows 40; exec ${bin}`;
  const pty = spawn("/usr/bin/env", ["-i", ...pins, scriptBin, "-qfec", inner, "/dev/null"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  pty.stdout.on("data", () => {}); // the lab reads the client's screen; the client is the one that may stall
  pty.stderr.on("data", () => {});
  for (let i = 0; i < 60 && !fs.existsSync(pidFile); i++) await sleep(100);
  const entry = { pty, pid: Number(fs.readFileSync(pidFile, "utf8")) };
  clients.push(entry);
  return entry;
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

function closeClient(entry) {
  try { process.kill(entry.pid, "SIGCONT"); } catch {}
  try { entry.pty.kill("SIGTERM"); } catch {} // closes the pty: the client gets SIGHUP
  try { process.kill(entry.pid, "SIGKILL"); } catch {}
}

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const c of clients) closeClient(c);
  try {
    assertIsolated();
    process.kill(serverPid, "SIGTERM");
  } catch {}
}
async function finish(code) {
  cleanup();
  await sleep(1500);
  fs.rmSync(state, { recursive: true, force: true });
  process.exit(code);
}
process.on("SIGINT", () => finish(130));
process.on("SIGTERM", () => finish(143));

async function renamePhase(ids, startAt, count) {
  const t0 = Date.now();
  let done = 0;
  let errors = 0;
  const rssStart = rssKb();
  while (done < count && Date.now() - t0 < PHASE_MAX_MS) {
    assertIsolated();
    const r = await call("workspace.rename", {
      workspace_id: ids[(startAt + done) % ids.length],
      label: `${LABEL_PAD}${startAt + done}`,
    });
    if (!r.result) errors++;
    done++;
  }
  const rssEnd = rssKb();
  return { renames: done, errors, ms: Date.now() - t0, rss_start_kb: rssStart, rss_end_kb: rssEnd, rss_delta_kb: rssEnd - rssStart };
}

let exitCode = 0;
try {
  say(`Binary: ${path.basename(bin)}   temp home: ${state}`);

  // 1. attach, then close the terminal
  const first = await attachClient("c1");
  const pong = await waitForServer();
  await sleep(1500);
  const startLine = fs.readFileSync(logPath, "utf8").split("\n").find((l) => l.includes("event=\"app.startup\""));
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
  const splitBefore = {
    server_pid: serverPid,
    server_is_session_leader: sessionOf(serverPid) === serverPid,
    client_pid: first.pid,
    version: pong.result.version,
    detached_server_daemon: pong.result.capabilities.detached_server_daemon,
    workspaces: listBefore.result.workspaces.length,
    pane_shell_pid: shellPid,
  };
  say(`attached: client pid ${first.pid}, server pid ${serverPid}, ${splitBefore.workspaces} workspaces`);

  closeClient(first);
  await sleep(1500);
  assertIsolated();
  const pongAfter = await call("ping");
  const listAfter = await call("workspace.list");
  const splitAfter = {
    client_alive: alive(first.pid),
    server_alive: alive(serverPid),
    ping_type: pongAfter.result.type,
    workspaces: listAfter.result.workspaces.length,
    pane_shell_alive: alive(shellPid),
  };
  say(`client closed: client alive=${splitAfter.client_alive}, server alive=${splitAfter.server_alive}, pane shell alive=${splitAfter.pane_shell_alive}`);

  // 2 and 3. a client that reads, then one that is stopped
  const second = await attachClient("c2");
  await sleep(2000);
  assertIsolated();
  await renamePhase(ids, 0, WARMUP_RENAMES); // lets the allocator settle; not recorded
  const reading = await renamePhase(ids, WARMUP_RENAMES, RENAMES_PER_PHASE);
  say(`client reading : ${reading.renames} renames, VmRSS ${reading.rss_start_kb} -> ${reading.rss_end_kb} kB (${reading.rss_delta_kb >= 0 ? "+" : ""}${reading.rss_delta_kb})`);

  process.kill(second.pid, "SIGSTOP");
  await sleep(500);
  const stopped = await renamePhase(ids, WARMUP_RENAMES + RENAMES_PER_PHASE, RENAMES_PER_PHASE);
  say(`client stopped : ${stopped.renames} renames, VmRSS ${stopped.rss_start_kb} -> ${stopped.rss_end_kb} kB (${stopped.rss_delta_kb >= 0 ? "+" : ""}${stopped.rss_delta_kb})`);

  process.kill(second.pid, "SIGCONT");
  await sleep(1000);
  const afterResume = rssKb();
  say(`client resumed : VmRSS ${afterResume} kB`);

  const result = {
    _note: "Recorded output of labs/04-client-stall.mjs. Real run against a throwaway server in a temp home.",
    label,
    binary: path.basename(bin),
    reported_version: pong.result.version,
    split: { before_client_closed: splitBefore, after_client_closed: splitAfter },
    memory: { client_reading: reading, client_stopped: stopped, after_resume_rss_kb: afterResume },
  };
  if (asJson) console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error(`lab failed: ${err.message}`);
  exitCode = 1;
} finally {
  await finish(exitCode);
}

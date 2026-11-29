/**
 * Runs a Worker under `wrangler dev`: real code in workerd with real local bindings, reachable
 * over HTTP. A Worker can be stopped and started again on the same state directory, which is how
 * the tests take core away and bring it back, and how they deploy a new build of the app.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** How a Worker is started. */
export interface WorkerOptions {
  name: string;
  /** Directory wrangler runs in; `node_modules` is resolved from here. */
  cwd: string;
  /** The wrangler configuration file, absolute or relative to `cwd`. */
  config?: string;
  port: number;
  /** Where the local bindings keep their data. Kept across restarts. */
  persistTo: string;
  variables: Record<string, string>;
  /** Secrets, written to a file only wrangler reads. */
  secrets: Record<string, string>;
  /** Directory for the secrets file and the log. */
  stateDir: string;
}

/** A Worker that may be running. */
export interface WorkerProcess {
  readonly origin: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Runs the Worker's `scheduled` handler once. */
  runScheduled(): Promise<void>;
  /** The end of the Worker's log, for a failing test. */
  logTail(): string;
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** Waits until `check` is true; throws `what` after `timeoutMs`. */
export async function until(
  check: () => Promise<boolean> | boolean,
  what: string,
  timeoutMs = 60_000,
  everyMs = 250,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

/** Describes a Worker under `wrangler dev`. Nothing runs until `start`. */
export function worker(options: WorkerOptions): WorkerProcess {
  const origin = `http://127.0.0.1:${options.port}`;
  const logFile = join(options.stateDir, `${options.name}.log`);
  const secretsFile = join(options.stateDir, `${options.name}.secrets.env`);
  let child: ChildProcess | undefined;

  async function stop(): Promise<void> {
    const running = child;
    child = undefined;
    if (running?.pid !== undefined && running.exitCode === null) {
      const exited = new Promise((resolve) => running.once("exit", resolve));
      // wrangler runs workerd as a child: the whole group has to go.
      try {
        process.kill(-running.pid, "SIGTERM");
      } catch {
        running.kill("SIGTERM");
      }
      await Promise.race([exited, sleep(10_000)]);
      if (running.exitCode === null) {
        try {
          process.kill(-running.pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }
    await until(async () => !(await portOpen(options.port)), `${options.name} to stop`, 20_000);
  }

  async function start(): Promise<void> {
    if (child) return;
    if (await portOpen(options.port)) {
      throw new Error(`Port ${options.port} is in use; ${options.name} cannot start`);
    }
    // A JWK holds no single quote, so a value can stand in single quotes as it is.
    writeFileSync(
      secretsFile,
      Object.entries(options.secrets)
        .map(([name, value]) => `${name}='${value}'\n`)
        .join(""),
      { mode: 0o600 },
    );
    const log = createWriteStream(logFile, { flags: "a" });
    const started = spawn(
      process.execPath,
      [
        join(options.cwd, "node_modules/wrangler/bin/wrangler.js"),
        "dev",
        ...(options.config === undefined ? [] : ["--config", options.config]),
        "--port",
        String(options.port),
        "--ip",
        "127.0.0.1",
        "--persist-to",
        options.persistTo,
        "--env-file",
        secretsFile,
        "--test-scheduled",
        "--show-interactive-dev-session=false",
        ...Object.entries(options.variables).flatMap(([name, value]) => [
          "--var",
          `${name}:${value}`,
        ]),
      ],
      {
        cwd: options.cwd,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
      },
    );
    started.stdout?.pipe(log);
    started.stderr?.pipe(log);
    child = started;
    await until(
      async () => {
        if (started.exitCode !== null) {
          throw new Error(`${options.name} exited at start:\n${logTail()}`);
        }
        try {
          return (await fetch(`${origin}/`, { signal: AbortSignal.timeout(2000) })).ok;
        } catch {
          return false;
        }
      },
      `${options.name} to answer`,
      120_000,
    );
  }

  function logTail(): string {
    try {
      return readFileSync(logFile, "utf8").split("\n").slice(-60).join("\n");
    } catch {
      return "(no log)";
    }
  }

  return {
    origin,
    start,
    stop,
    logTail,
    async runScheduled() {
      const response = await fetch(`${origin}/__scheduled?cron=*/5+*+*+*+*`);
      if (!response.ok)
        throw new Error(`${options.name}: scheduled run failed: ${response.status}`);
      await response.text();
    },
  };
}

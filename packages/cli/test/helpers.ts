import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { onTestFinished } from "vitest";
import { run, type CliIo, type ExitCode } from "../src/index.ts";

/** The checked-in sample app. */
export const SAMPLE_APP = fileURLToPath(new URL("../fixtures/sample-app", import.meta.url));

/** A temporary directory, removed when the test ends. */
export async function tempDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "consentedge-cli-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** A private copy of the sample app's declarations (without generated files). */
export async function sampleApp(): Promise<string> {
  const root = await tempDir();
  await cp(path.join(SAMPLE_APP, "privacy"), path.join(root, "privacy"), {
    recursive: true,
    filter: (source) => !source.includes(".generated"),
  });
  return root;
}

/** Rewrites one file of a project. */
export async function edit(
  root: string,
  file: string,
  change: (text: string) => string,
): Promise<void> {
  const target = path.join(root, file);
  const before = await readFile(target, "utf8");
  const after = change(before);
  if (after === before) throw new Error(`The edit of ${file} changed nothing`);
  await writeFile(target, after);
}

/** What one run of the CLI produced. */
export interface RunResult {
  code: ExitCode;
  stdout: string;
  stderr: string;
}

/** Runs the CLI in process. */
export async function cli(
  args: readonly string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
): Promise<RunResult> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    cwd: options.cwd,
    env: options.env ?? {},
    stdout: (text) => void (stdout += text),
    stderr: (text) => void (stderr += text),
    fetch,
  };
  const code = await run(args, io);
  return { code, stdout, stderr };
}

/** A request a local server received. */
export interface Received {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

/** A local HTTP server, closed when the test ends. `requests` collects what it received. */
export async function httpServer(
  handler: (request: Received, response: ServerResponse) => void | Promise<void>,
): Promise<{ url: string; requests: Received[] }> {
  const requests: Received[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const received: Received = {
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(received);
      void Promise.resolve(handler(received, response)).catch((error: unknown) => {
        response.writeHead(500).end(String(error));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, requests };
}

/** Sends a JSON response. */
export function json(response: ServerResponse, status: number, body: unknown, type?: string): void {
  response.writeHead(status, { "content-type": type ?? "application/json" });
  response.end(JSON.stringify(body));
}

const exec = promisify(execFile);

/** Runs git in a directory with a fixed identity, independent of the machine's configuration. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    {
      cwd,
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    },
  );
  return stdout.trim();
}

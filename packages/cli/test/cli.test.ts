import { expect, test } from "vitest";
import { COMMANDS, EXIT, USAGE } from "../src/index.ts";
import { cli, tempDir } from "./helpers.ts";

test("without a command the usage is printed and the exit code says wrong usage", async () => {
  const result = await cli([], { cwd: await tempDir() });
  expect(result.code).toBe(EXIT.usage);
  expect(result.stdout).toBe(USAGE);
});

test.each([["--help"], ["-h"], ["help"], ["check", "--help"], ["update", "-h"]])(
  "%s prints the usage",
  async (...args) => {
    const result = await cli(args, { cwd: await tempDir() });
    expect(result.code).toBe(EXIT.ok);
    expect(result.stdout).toBe(USAGE);
  },
);

test("the usage names every command and every exit code", () => {
  for (const command of COMMANDS) expect(USAGE).toContain(`\n  ${command} `);
  for (const code of Object.values(EXIT)) expect(USAGE).toContain(`\n  ${code}  `);
});

test("the commands of the old model are gone", async () => {
  expect(COMMANDS).toEqual(["init", "check", "update"]);
  for (const command of ["push", "build"]) {
    const result = await cli([command], { cwd: await tempDir() });
    expect(result.code).toBe(EXIT.usage);
    expect(result.stderr).toContain(`Unknown command: ${command}`);
  }
});

test.each([
  [["check", "--token", "x"]],
  [["check", "--tier", "breaking"]],
  [["check", "--base-ref", "main"]],
  [["update", "--commit", "abc"]],
  [["init", "--core", "https://core.example"]],
  [["check", "extra"]],
])("%j is wrong usage", async (args) => {
  const result = await cli(args, { cwd: await tempDir() });
  expect(result.code).toBe(EXIT.usage);
  expect(result.stderr).toContain('Run "consentedge --help" for usage.');
});

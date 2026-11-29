/**
 * Entry point of the `consentedge` command.
 */
import { run } from "./cli.ts";
import { processIo } from "./io.ts";

process.exitCode = await run(process.argv.slice(2), processIo());

/** Offene Handarbeits-Issues frisch prüfen. --config <datei>, --help; immer nur lesend. */
import { runHandarbeitCli } from "../src/lib/handarbeit/cli";

if (import.meta.main) process.exitCode = await runHandarbeitCli(process.argv.slice(2), "read");

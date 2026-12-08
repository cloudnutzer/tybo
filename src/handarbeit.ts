/** Tägliche Routine; --probelauf schreibt nichts. Der Wrapper hält den Verlauf fest. */
import { runHandarbeitCli } from "./lib/handarbeit/cli";

if (import.meta.main) process.exitCode = await runHandarbeitCli(process.argv.slice(2), "routine");

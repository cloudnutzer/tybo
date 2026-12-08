/** Separater Prozess ausschließlich für den atomaren Merker-Test; keine CLI-Anmeldung. */
import { claimFirstAccountNotice } from "../../src/lib/engines/agy-access";

const [directory, bindingId, version] = process.argv.slice(2);
try {
  console.log(await claimFirstAccountNotice(bindingId, version, directory) ? "first" : "seen");
} catch {
  console.log("blocked");
  process.exitCode = 1;
}

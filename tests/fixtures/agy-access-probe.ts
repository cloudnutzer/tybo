/** Separater Testprozess, ausschließlich synthetische Bindung und injizierter Temp-Ordner. */
import { blockAgyBinding, claimAgyBlockNotice, readAgyBindingAccess } from "../../src/lib/engines/agy-access";
const [directory, bindingId, action] = process.argv.slice(2);
const auth = { mode: "account" as const, bindingId };
if (action === "claim") {
  blockAgyBinding(auth, directory);
  process.stdout.write(JSON.stringify({ claimed: await claimAgyBlockNotice(auth, directory) }));
} else process.stdout.write(JSON.stringify(readAgyBindingAccess(auth, directory)));

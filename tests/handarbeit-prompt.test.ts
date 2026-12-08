import { expect, test } from "bun:test";
import { manualIssuesSection } from "../src/agents/prompt-parts";
import { bashNetworkReason } from "../src/lib/bash-network";

test("Handarbeitsregel nennt nur einen erlaubten Befehl", () => {
  for (const tools of [undefined, ["Bash"], ["Bash(bun:*)"], ["Bash(bun run offen:*)"], ["Bash(bun run offen)"], ["Bash(*)"]]) {
    expect(manualIssuesSection(tools)).toContain("bun run offen");
  }
  for (const tools of [[], ["Read"], ["history_search"], ["Bash(bun test:*)"], ["Bash(bun run offen-alt:*)"], ["Bash(bun run nachschlagen:*)"]]) {
    expect(manualIssuesSection(tools)).toBe("");
  }
});

test("offen bleibt fremder Inhalt für das Merk-Tor, auch bei vertrauenswürdigem GitHub-Konto", () => {
  for (const command of ["bun run offen", "bun run offen --config config/handarbeit.json", "bun run src/handarbeit.ts --probelauf"]) {
    expect(bashNetworkReason(command, ["owner"])).not.toBeNull();
  }
});

/**
 * Bauordner im Prüfbericht (Issue #1061): Pfad, was Claude Code dort darf, ob
 * die Sandbox verfügbar ist und welche Netzstufe gilt. Liest nur die .env und
 * den Rechner, startet nichts und schreibt nichts. Die Sätze teilt der
 * Bericht mit dem Status der WebUI (describeBuildFolder).
 */
import { BRAND } from "../../brand";
import { BUILD_FOLDER_COMMANDS, commandSetting, describeBuildFolder, resolveBuildFolder, sandboxAvailability, type BuildFolderState } from "../../lib/bauordner";
import { buildFolderEngineNote, setupBuildFolderContext } from "../steps/bauordner";
import type { SetupContext } from "../context";
import type { CheckStatus, SpecialCheck } from "./report";

/** Stand des Bauordners laut .env des Projekts, wie ihn der Bot nach einem Neustart sieht */
export function reportBuildFolder(ctx: SetupContext, env: Record<string, string>): BuildFolderState {
  return resolveBuildFolder(env, setupBuildFolderContext(ctx, env));
}

/** Satz zu Claude Code im Abschnitt Rechte, je nach Bauordner */
export function claudeRightsText(state: BuildFolderState): string {
  if (!state.active) return `${BRAND.name} setzt im Chat keinen Rechte-Schalter. Es gelten ~/.claude/settings.json und .claude/settings*.json.`;
  return `${BRAND.name} gibt im Chat nur die Rechte für den Bauordner mit (je Aufruf, ohne eine Datei zu ändern). Sonst gelten ~/.claude/settings.json und .claude/settings*.json; Verbote daraus gelten auch im Bauordner.`;
}

const STATUS: Record<"ok" | "warn" | "off", CheckStatus> = { ok: "pass", warn: "warn", off: "skip" };

export const buildFolderCheck: SpecialCheck = {
  id: "bauordner",
  section: "Rechte",
  async run({ ctx, env }) {
    const state = reportBuildFolder(ctx, env);
    const sandbox = sandboxAvailability(setupBuildFolderContext(ctx, env), commandSetting(env[BUILD_FOLDER_COMMANDS]));
    const engineNote = state.active ? await buildFolderEngineNote(ctx) : null;
    return describeBuildFolder(state, { sandboxAvailable: sandbox.available, engineNote })
      .map(line => ({ label: line.label, status: STATUS[line.level], detail: line.text }));
  },
};

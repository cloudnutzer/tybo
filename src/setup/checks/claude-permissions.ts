/** Eigene Prüfung: läuft auch bei unlesbarer config/settings.json. */
import { inspectClaudePermissions } from "../../lib/claude-permissions";
import { CLAUDE_PERMISSION_CATALOG_DATE } from "../../web/claude-permission-catalog";
import { claudePermissionText } from "../../web/claude-permission-types";
import type { SpecialCheck } from "./report";

export const claudePermissionsCheck: SpecialCheck = {
  id: "claude-rechte",
  section: "Rechte",
  async run({ ctx }) {
    const result = await inspectClaudePermissions(ctx);
    const label = "Claude-Dateirechte";
    if (result.warnings.length) return result.warnings.map(warning => ({ label, status: "warn" as const, detail: claudePermissionText(warning) }));
    return [{ label, status: "pass", detail: result.filesRead
      ? `Keine Auffälligkeiten in den bekannten Regeln (Liste: ${CLAUDE_PERMISSION_CATALOG_DATE}). Unbekannte Server werden nicht bewertet.`
      : "Keine Claude-Einstellungsdatei gefunden. Keine Dateirechte zu bewerten." }];
  },
};

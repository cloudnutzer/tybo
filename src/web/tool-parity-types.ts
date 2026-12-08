/** Gemeinsamer Vertrag für Werkzeug-Bestand und Anzeigen, ohne Laufzeit-Abhängigkeiten. */
export const MCP_GAP_REASONS = [
  "disabled", "user_skip", "sandbox", "codex_config_unreadable", "transport", "invalid_name",
  "invalid_value", "secret_in_command", "secret_in_url", "placeholder_unresolved", "reserved_env",
  "env_conflict", "auth_unknown", "not_in_engine", "agy_config_unreadable", "own", "server_disabled", "http_unproven", "command_missing",
  "claude_disabled", "not_approved", "unsupported_source",
] as const;
export const TOOL_HINT_REASONS = MCP_GAP_REASONS;
export const SKILL_STATUS_REASONS = ["native", "temporary", "version_unproven", "mechanism_unproven", "head", "name", "conflict", "excluded", "plugin", "plugin_disabled", "config_unreadable", "link_missing"] as const;
export const SKILL_STATUSES = ["found", "bound", "verified", "not_transferable"] as const;
export const SKILL_GAP_REASONS = ["skills_off", "not_in_engine", ...SKILL_STATUS_REASONS] as const;
export const TOOL_GAP_IDS = ["connectors", "plugins", "hooks", "builtin", "skills"] as const;
export const TOOL_ORIGINS = ["tybo", "engine", "native", "account"] as const;
export const TOOL_NOTES = ["self", "passed", "none", "off"] as const;
export const TOOL_STATES = ["ok", "unknown"] as const;
export const TOOL_SOURCE_TEXT = {
  agy_mcp_global: "agy-MCP, globale Konfiguration",
  agy_mcp_project: "agy-MCP, Projekt oder Elternordner",
  tybo_mcp: "MCP-Konfiguration von tybo",
  extra_mcp: "zusätzliche MCP-Konfiguration",
  claude_mcp: "MCP-Konfiguration von Claude Code",
  claude_project_mcp: "MCP-Konfiguration im Projekt",
  claude_settings: "Einstellungen von Claude Code",
  agy_rules_global: "globale Regeln von agy",
  agy_rules_project: "native Projektregeln von agy",
  claude_rules: "Projektregeln aus CLAUDE.md",
  claude_notes: "Claude-Notizen",
  agy_skills_global: "globale Skills von agy",
  agy_skills_project: "native Projekt-Skills von agy",
  agy_skill_manifest: "Skill-Manifest von agy",
  agy_personal_config: "persönliche Skill-Konfiguration von agy",
  claude_skills: "Skills von Claude Code",
  claude_plugins: "Plugin-Quellen von Claude Code",
  project_root: "Projektordner oder Repository-Grenze",
} as const;
export const TOOL_SOURCE_REASONS = ["unreadable", "permission_denied"] as const;
export const TOOL_SOURCE_REASON_TEXT = { unreadable: "Quelle unlesbar oder Format ungültig", permission_denied: "Leseberechtigung fehlt" } as const;
export interface ToolSourceIssue { source: keyof typeof TOOL_SOURCE_TEXT; reason: typeof TOOL_SOURCE_REASONS[number] }
export const toolSourceIssueText = (issue: ToolSourceIssue): string => `${TOOL_SOURCE_TEXT[issue.source]}: ${TOOL_SOURCE_REASON_TEXT[issue.reason]}`;
export type ToolGapId = typeof TOOL_GAP_IDS[number];
export type McpGapReason = typeof MCP_GAP_REASONS[number];
export type ToolHintReason = typeof TOOL_HINT_REASONS[number];
export type SkillGapReason = typeof SKILL_GAP_REASONS[number];
export type ToolReason = ToolHintReason | SkillGapReason;
export interface ToolItem { name: string; origin: typeof TOOL_ORIGINS[number] }
/** agy: Kopfprüfung und belegter Lademechanismus, keine Ausführungs- oder Sandboxzusage. */
export type SkillStatus = typeof SKILL_STATUSES[number];
export type SkillStatusReason = typeof SKILL_STATUS_REASONS[number];
export interface SkillItem extends ToolItem { status?: SkillStatus; reason?: SkillStatusReason }
/** Daten für M15-13; keine Inhalte oder absoluten Nutzerpfade im Bestand. */
export interface ProjectRulesInventory {
  sources: { file: "AGENTS.md" | "GEMINI.md" | "CLAUDE.md"; scope: "project" | "global"; origin: "engine" | "tybo"; depth?: number }[];
  claude: "passed" | "off" | "none" | "unreadable";
  conflict: boolean;
  truncated: boolean;
}
export interface ToolInventory {
  mcp: ToolItem[];
  skills: SkillItem[];
  notes: typeof TOOL_NOTES[number];
  state: typeof TOOL_STATES[number];
  sourceIssues?: ToolSourceIssue[];
  rules?: ProjectRulesInventory;
  claudeNotes?: { status: "passed" | "off" | "missing" | "empty" | "unreadable"; truncated: boolean };
  /** Eine Bestandsanzeige prüft keine Version und verspricht keine Skill-Ausführung. */
  skillVersion?: "unproven";
  /** Feste Grenzen, ohne Aufzählung oder Anmeldung von Werkzeugkonten. */
  skillLimits?: { id: "plugins" | "connectors" | "hooks"; reason: "separate_approval" | "not_transferred" }[];
}
export interface ToolGap<R extends ToolReason = ToolReason> { name: string; reason: R }
export interface ToolGaps {
  mcp: ToolGap<McpGapReason>[];
  hints: ToolGap<ToolHintReason>[];
  skills: ToolGap<SkillGapReason>[];
  notes: boolean;
  plugins: number | null;
  fixed: ToolGapId[];
}
export interface ToolGapsResponse {
  mcp: (ToolGap<McpGapReason> & { text: string })[];
  hints: (ToolGap<ToolHintReason> & { text: string })[];
  skills: (ToolGap<SkillGapReason> & { text: string })[];
  notes: boolean;
  plugins: number | null;
  fixed: { id: ToolGapId; text: string }[];
}
export interface EngineTools { inventory: ToolInventory; gaps: ToolGaps }
export interface EngineToolsResponse { inventory: ToolInventory; gaps: ToolGapsResponse }

export const TOOL_GAP_TEXT: Record<ToolReason | ToolGapId, string> = {
  claude_disabled: "Server ist in Claude Code abgeschaltet",
  not_approved: "Projektserver ist in Claude Code nicht freigegeben",
  agy_config_unreadable: "Konfiguration von agy ist nicht lesbar; tybo gibt vorsichtshalber keine Server mit",
  own: "gleichnamiger eigener Server hat Vorrang; dessen Konfiguration wird nicht überschrieben",
  server_disabled: "Server ist in seiner Quelle abgeschaltet",
  http_unproven: "entfernter Server: sichere Übergabe und Betrieb ohne Anmeldung sind für agy nicht belegt",
  command_missing: "Programm des lokalen Servers fehlt oder ist nicht ausführbar",
  native: "nativer Lademechanismus für diese Version belegt, keine Ausführungszusage",
  temporary: "für den privaten Laufordner vorgesehen; noch nicht eingebunden",
  version_unproven: "Version für Skills nicht geprüft",
  mechanism_unproven: "Lademechanismus nicht belegt",
  conflict: "gleichnamige Skill-Quellen widersprechen sich",
  excluded: "Skill ist durch seine Quelle ausgeschlossen",
  plugin: "Plugin-Skill braucht eine eigene Freigabe und wird nicht übernommen",
  plugin_disabled: "Plugin ist in seiner Quelle abgeschaltet",
  config_unreadable: "Skill-Quellen sind nicht vollständig lesbar",
  auth_unknown: "ohne Zugangsdaten eingetragen: braucht keine Anmeldung oder eine über OAuth. Wenn keine, in `engine.codex.mcp.public` eintragen",
  sandbox: "Rechte-Stufe von Codex ist nicht ‚Voller Zugriff‘",
  secret_in_command: "Zugangsdaten im Befehl oder in den Argumenten",
  secret_in_url: "Zugangsdaten in der Adresse",
  transport: "Transport-Art SSE, die Codex nicht kennt",
  user_skip: "in den Einstellungen ausgenommen",
  not_in_engine: "im Motor nicht eingerichtet",
  invalid_name: "Name enthält Zeichen, die Codex in einem Aufrufparameter nicht annimmt; angezeigt wird ein Ersatzname",
  link_missing: "Link von tybo fehlt; er entsteht beim nächsten Start des Bots oder vor der nächsten neuen Codex-Session neu",
  skills_off: "Skills für Codex sind in den Einstellungen abgeschaltet",
  connectors: "Konnektoren des Claude-Kontos lassen sich keinem anderen Motor mitgeben",
  disabled: "Weitergabe von MCP-Servern an Codex ist in den Einstellungen abgeschaltet",
  codex_config_unreadable: "Konfiguration von Codex ist nicht lesbar; tybo gibt vorsichtshalber keine Server mit",
  invalid_value: "Eintrag enthält ungültige oder fehlende Angaben",
  placeholder_unresolved: "ein Platzhalter für Zugangsdaten lässt sich nicht auflösen",
  reserved_env: "Eintrag greift auf geschützte Umgebungsvariablen zu",
  env_conflict: "Umgebungswerte widersprechen denen des Motors oder eines anderen Servers",
  unsupported_source: "in einer Einstellungsdatei von Claude Code eingetragen; tybo übernimmt diese Quelle nicht",
  name: "Ordnername ist unzulässig oder der Name im Kopf ist bereits durch einen anderen Skill belegt",
  head: "Skill hat keinen lesbaren Kopf mit Beschreibung",
  plugins: "Skills und MCP-Server aus Plugins von Claude Code werden nicht mitgegeben",
  hooks: "Hooks von Claude Code werden nicht mitgegeben",
  builtin: "eingebaute Werkzeuge können abweichen; siehe die Tabelle „Eingebaute Werkzeuge von Claude Code und ihr Gegenstück in Codex“ in der Erweiterungsanleitung",
  skills: "dieser Motor kennt keine Skills",
};

/** Texte erst an der Antwortgrenze ergänzen, intern bleiben feste Kennungen. */
export function toolGapText(reason: ToolReason | ToolGapId, engine?: string): string {
  const agy: Partial<Record<ToolReason | ToolGapId, string>> = {
    auth_unknown: "Anmeldung des Servers nicht belegt; keine automatische Anmeldung",
    sandbox: "Weitergabe an agy ist nur bei vollem Zugriff belegt",
    transport: "Transport-Art für agy nicht belegt",
    invalid_name: "Servername ist für die Übergabe unzulässig; angezeigt wird ein Ersatzname",
    disabled: "Weitergabe von MCP-Servern an agy ist in den Einstellungen abgeschaltet",
    link_missing: "Skill-Verweis fehlt oder sein Ziel ist nicht lesbar",
    skills_off: "Skill-Weitergabe ist abgeschaltet",
    connectors: "Konto-Konnektoren brauchen eine eigene Freigabe; werden nicht übernommen",
    plugins: "Plugins brauchen eine eigene Freigabe; werden nicht übernommen",
    hooks: "Fremde Hooks werden nicht übernommen",
    builtin: "Eingebaute Werkzeuge können abweichen; der gelesene Bestand belegt keine Verfügbarkeit",
  };
  return (engine === "agy" ? agy[reason] : undefined) ?? TOOL_GAP_TEXT[reason];
}

export function toolGapsResponse(gaps: ToolGaps, engine?: string): ToolGapsResponse {
  const withText = <R extends ToolReason>(items: ToolGap<R>[]) => items.map(({ name, reason }) => ({ name, reason, text: toolGapText(reason, engine) }));
  return { mcp: withText(gaps.mcp), hints: withText(gaps.hints), skills: withText(gaps.skills),
    notes: gaps.notes, plugins: gaps.plugins, fixed: gaps.fixed.map(id => ({ id, text: toolGapText(id, engine) })) };
}

export const TOOL_ORIGIN_TEXT = { tybo: "von tybo", engine: "im Motor", native: "nativ in agy", account: "Kontoquelle, nicht freigegeben" } as const;
export const SKILL_STATUS_TEXT: Record<SkillStatus, string> = { found: "gefunden", bound: "eingebunden", verified: "Lademechanismus geprüft", not_transferable: "nicht übertragbar" };
export const CONTEXT_STATUS_TEXT = { passed: "von tybo", off: "nicht mitgegeben", none: "keine vorhanden", missing: "fehlt", empty: "leer", unreadable: "unlesbar" } as const;
/** Gleicher Rechtehinweis in WebUI, Chat und Einrichtung. */
export const AGY_RIGHTS_TEXT = "Voller Zugriff (full): Dateien und Befehle auch außerhalb des Projekts, mit Netz. Sandbox ungeprüft; eingeschränkte Rechte sind nicht freigegeben.";

/** Nur Metadaten, keine Inhalte. Chat und Prüfbericht verwenden dieselben Zeilen. */
export function agyInventoryLines(inventory: ToolInventory): string[] {
  const lines: string[] = [AGY_RIGHTS_TEXT, ...(inventory.sourceIssues ?? []).map(toolSourceIssueText)];
  if (inventory.skillVersion) lines.push(TOOL_GAP_TEXT.version_unproven);
  if (inventory.rules) {
    const rules = inventory.rules;
    for (const source of rules.sources) lines.push(`Regeln: ${source.file} (${source.scope === "global" ? "global" : `Projekt, Ebene ${source.depth ?? 0}`}, ${TOOL_ORIGIN_TEXT[source.origin]})`);
    lines.push(`CLAUDE.md: ${CONTEXT_STATUS_TEXT[rules.claude]}${rules.truncated ? ", gekürzt" : ""}`);
    if (rules.conflict) lines.push("Regelkonflikt: native Regeln haben Vorrang vor CLAUDE.md");
  }
  if (inventory.claudeNotes) lines.push(`Claude-Notizen: ${CONTEXT_STATUS_TEXT[inventory.claudeNotes.status]}${inventory.claudeNotes.truncated ? ", gekürzt" : ""}`);
  for (const limit of inventory.skillLimits ?? []) lines.push(`${limit.id === "connectors" ? "Konto-Konnektoren" : limit.id === "plugins" ? "Plugins (Kontoquelle)" : "Hooks"}: ${limit.reason === "separate_approval" ? "nicht freigegeben, eigene Freigabe nötig" : "werden nicht übernommen"}`);
  return lines;
}

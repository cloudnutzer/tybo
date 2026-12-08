/** Rechte im Chat: nur Projekteinstellungen und Netzadressen lesen, keine Motoren starten. */
import { BRAND } from "../../brand";
import { codexSandbox } from "../../lib/engines/codex";
import { agyRightsProblem } from "../../lib/engines/agy-release";
import { AGY_RIGHTS_TEXT } from "../../web/tool-parity-types";
import { DEFAULT_OPENCODE_PERMISSION, engineBackups, type ConfiguredEngine } from "../../lib/settings";
import { readSetupSettings, SETUP_ENGINE_LABELS, setupAgySelected, setupEngine } from "../engine";
import { publicNetwork } from "../network";
import type { Finding, SpecialCheck } from "./report";

export const rightsCheck: SpecialCheck = {
  id: "rechte",
  section: "Rechte",
  async run({ ctx }) {
    const found: Finding[] = [{
      label: "Geltung",
      status: "pass",
      detail: "Rechte im Chat, auch bei Motorwahl je Agent oder Gespräch (/motor). Hintergrund-Jobs haben eigene Werkzeugrechte.",
    }];
    const settings = await readSetupSettings(ctx);
    if (settings === null) {
      found.push({
        label: "Einstellungen",
        status: "warn",
        detail: "config/settings.json nicht lesbar oder ungültig; Standard-Motor, Ersatzstufen und Rechte nicht bestimmbar.",
      });
      return found;
    }

    const { engine } = await setupEngine(ctx, settings);
    const backups = engineBackups(settings);
    const agentEngines = [...new Set(Object.values(settings.agents ?? {}).flatMap(agent => agent.engine ? [agent.engine] : []))];
    const topicEngines = [...new Set(Object.values(settings.engine?.topics ?? {}))];
    const selected = new Set<ConfiguredEngine>([engine, ...backups.map(stage => stage.engine), ...agentEngines, ...topicEngines]);
    if (await setupAgySelected(ctx)) selected.add("agy");
    found.push({ label: "Standard-Motor", status: "pass", detail: SETUP_ENGINE_LABELS[engine] });
    if (!backups.length) found.push({ label: "Ersatzstufen", status: "pass", detail: "Keine eingestellt." });
    backups.forEach((stage, i) => found.push({
      label: `Ersatzstufe ${i + 1}`,
      status: "pass",
      detail: `${SETUP_ENGINE_LABELS[stage.engine]}${stage.engine === "claude" && stage.model ? ` (${stage.model})` : ""}${stage.engine === "claude" && stage.effort ? `, Effort ${stage.effort}` : ""}`,
    }));
    if (agentEngines.length) found.push({ label: "Motoren je Agent", status: "pass", detail: agentEngines.map(id => SETUP_ENGINE_LABELS[id]).join(", ") });
    if (topicEngines.length) found.push({ label: "Motoren je Gespräch", status: "pass", detail: topicEngines.map(id => SETUP_ENGINE_LABELS[id]).join(", ") });
    // Auch bei abgeschalteter Limit-Automatik springen Ersatzstufen bei Fehlern ein.
    const selectionNote = (id: ConfiguredEngine) => selected.has(id)
      ? "Als Standard, Ersatzstufe, je Agent oder Gespräch eingestellt."
      : `Nicht als Standard, Ersatzstufe, je Agent oder Gespräch eingestellt; gilt auch bei /motor ${id}.`;

    found.push({ label: "agy", status: selected.has("agy") ? "warn" : "pass",
      detail: `${agyRightsProblem(settings.engine?.agy?.sandbox) ?? AGY_RIGHTS_TEXT} ${selectionNote("agy")}` });

    const sandbox = codexSandbox(settings);
    const sandboxText = {
      full: "Voller Zugriff, ohne Sandbox; Dateien und Befehle auch außerhalb des Projekts, mit Netz",
      "workspace-write": "Projekt schreiben, mit Netz",
      "read-only": "Nur lesen",
    }[sandbox];
    found.push({
      label: "Codex",
      status: sandbox === "full" && selected.has("codex") ? "warn" : "pass",
      detail: `${sandbox}: ${sandboxText}. ${selectionNote("codex")}`,
    });

    const permission = settings.engine?.opencode?.permission ?? DEFAULT_OPENCODE_PERMISSION;
    const permissionText = permission === "auto"
      ? "Fragen automatisch bestätigen (--auto), auch außerhalb des Projekts; deny aus der OpenCode-Konfiguration gilt"
      : "Fragen ablehnen";
    found.push({
      label: "OpenCode",
      status: permission === "auto" && selected.has("opencode") ? "warn" : "pass",
      detail: `${permission}: ${permissionText}. ${selectionNote("opencode")}`,
    });
    found.push({
      label: "Claude Code",
      status: "pass",
      detail: `${BRAND.name} setzt im Chat keinen Rechte-Schalter. Es gelten ~/.claude/settings.json und .claude/settings*.json.`,
    });

    if (sandbox === "full") {
      const network = publicNetwork(ctx);
      if (network !== "local") found.push({
        label: "sudo",
        status: "warn",
        detail: `${network === "public" ? "Öffentliche Adresse" : "Netzadressen nicht prüfbar"}. Codex full: Ohne Passwort erlaubte sudo-Befehle stehen auch Codex zur Verfügung. Für den Dienst ein Konto ohne sudo wählen; sudo-Rechte werden hier nicht geprüft.`,
      });
    }
    return found;
  },
};

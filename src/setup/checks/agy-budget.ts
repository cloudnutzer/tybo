/** Nur für apiKey aufrufen: Kontingente eines Kontos werden nie aus Dollarwerten abgeleitet. */
import { resolve } from "node:path";
import { agyBudgetSettings } from "../../lib/settings";
import { dailyLimitUsd, inspectAgyBudget } from "../../lib/spend/ledger";
import type { SetupContext } from "../context";
import type { Finding } from "./report";

export function agyBudgetFindings(ctx: SetupContext, env: Record<string, string>, failure: "fail" | "warn"): Finding[] {
  try {
    const limits = { ...agyBudgetSettings(ctx.settingsPath), globalUsd: dailyLimitUsd(env) };
    const dollars = (value: number) => value.toFixed(2).replace(".", ",");
    const remaining = inspectAgyBudget(limits, resolve(ctx.root, env.BUDGET_DB_PATH || "data/api-budget.sqlite"));
    const enough = remaining.globalUsd >= limits.runUsd && remaining.agyUsd >= limits.runUsd;
    return [
      { label: "agy Budgetgrenzen", status: "pass", detail: `US-Dollar: global ${dollars(limits.globalUsd)}/Tag (UTC), agy ${dollars(limits.dailyUsd)}/Tag, ${dollars(limits.runUsd)}/Lauf. Einstellungen bleiben unverändert.` },
      { label: "agy Budgetbereitschaft", status: !enough ? failure : remaining.ledger === "missing" ? "warn" : "pass",
        detail: !enough ? "Tagesbudget reicht nicht für die nächste Laufreservierung. Verbuchte Kosten und offene Reservierungen zählen; kein Modellaufruf."
          : remaining.ledger === "missing" ? "Noch keine Kostenablage. Konfigurierte Grenzen reichen für einen Lauf; Speicherbarkeit ungeprüft. Erst beim freigegebenen Start wird atomar reserviert."
            : `Für die nächste Laufreservierung verfügbar: global ${dollars(remaining.globalUsd)}, agy ${dollars(remaining.agyUsd)} US-Dollar. Lesender Stand; endgültige Reservierung erst beim freigegebenen Start.` },
    ];
  } catch {
    return [{ label: "agy Budgetbereitschaft", status: failure,
      detail: "Schlüsselbudget nicht prüfbar. DAILY_API_BUDGET, engine.agy.budget in config/settings.json und Kostenablage (BUDGET_DB_PATH) prüfen. Keine Ablage angelegt oder repariert." }];
  }
}

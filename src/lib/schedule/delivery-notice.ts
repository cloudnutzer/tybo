/**
 * Nachmeldung zu einer unbestätigten Zustellung (Issue #572). Ein eigener
 * einmaliger Eintrag erhält Termin und Text auch dann, wenn eine Serie
 * weiterläuft. addOnce mit derselben UUID verhindert doppelte Nachmeldungen.
 * Der Merker steht in der vorhandenen Spalte last_error und bleibt beim
 * Abschluss erhalten, auch nach erfolgreicher Zustellung der Nachmeldung.
 */
import { createHash } from "node:crypto";
import { clockAt } from "../when";
import type { ScheduledTask } from "./contract";

export const DELIVERY_NOTICE_PREFIX = "Nachmeldung: ";
export const PLANNER_ERRORS = {
  unclear: "Zustellung unklar, nicht wiederholt",
  orphaned: "Übernahme abgelaufen, Ausgang unbekannt, nicht wiederholt",
  rejected: "Zustellung abgelehnt",
  notSent: "Keine Verbindung, noch nicht gesendet",
} as const;

/** Auch vor diesem Update abgeschlossene Zweifelsfälle bleiben sichtbar. */
export function isUnconfirmedDelivery(task: Pick<ScheduledTask, "kind" | "status" | "lastError">): boolean {
  return task.kind === "reminder" && (task.status === "failed" || isDeliveryNotice(task)
    || (task.status === "done" && (task.lastError === PLANNER_ERRORS.unclear || task.lastError === PLANNER_ERRORS.orphaned)));
}

export function isDeliveryNotice(task: Pick<ScheduledTask, "lastError">): boolean {
  return task.lastError?.startsWith(DELIVERY_NOTICE_PREFIX) === true;
}

/** Feste UUID aus Namensraum, ID und ursprünglichem Termin. */
export function deliveryNoticeId(task: Pick<ScheduledTask, "id" | "dueAt">): string {
  const hash = createHash("sha1").update("tybo/reminder-delivery-notice/v1\0").update(task.id).update("\0").update(task.dueAt).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const h = hash.subarray(0, 16).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function deliveryNoticeMessage(task: Pick<ScheduledTask, "text" | "dueAt">, timeZone: string): string {
  const c = clockAt(Date.parse(task.dueAt), timeZone);
  const two = (n: number) => String(n).padStart(2, "0");
  return `Die Erinnerung von ${two(c.hour)}:${two(c.minute)} kam möglicherweise nicht an: ${task.text}\n(Fällig am ${two(c.day)}.${two(c.month)}.${c.year})`;
}

/** Eine Nachmeldung erzeugt auch nach eigenem Fehlschlag keine weitere. */
export function deliveryError(task: Pick<ScheduledTask, "lastError">, error: string | null): string | null {
  return isDeliveryNotice(task) ? DELIVERY_NOTICE_PREFIX + (error ?? "Ursprüngliche Zustellung unbestätigt") : error;
}

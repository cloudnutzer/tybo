/** Sitzungsformat bleibt für Rückweg und Sicherung bei version 1 und expires. */
import { randomUUID } from "node:crypto";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
export const TOOL_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const SESSION_USE_WRITE_MS = 60 * 60 * 1000;
export const MAX_SESSIONS = 20;
export const MAX_TOOL_SESSIONS = 5;
export const SESSION_ORIGINS = ["loopback", "tunnel", "heimnetz", "werkzeug", "unbekannt"] as const;
export type SessionOrigin = typeof SESSION_ORIGINS[number];

export interface StoredSession {
  hash: string;
  id: string;
  expires: number;
  createdAt: number;
  lastUsedAt: number;
  origin: SessionOrigin;
}
export type PublicSession = Omit<StoredSession, "hash"> & { current: boolean };

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function readSession(value: unknown): StoredSession | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Partial<StoredSession>;
  if (typeof entry.hash !== "string" || !/^[0-9a-f]{64}$/.test(entry.hash) || !finite(entry.expires)) return null;
  // Ohne Nutzungsnachweis konservativ vom Anlegen ausgehen, Herkunft nie raten.
  if (entry.createdAt === undefined && entry.lastUsedAt === undefined && entry.id === undefined && entry.origin === undefined) {
    const createdAt = entry.expires - SESSION_TTL_MS;
    return { hash: entry.hash, expires: entry.expires, id: randomUUID(), createdAt, lastUsedAt: createdAt, origin: "unbekannt" };
  }
  if (typeof entry.id !== "string" || !ID_PATTERN.test(entry.id)
    || !finite(entry.createdAt) || !finite(entry.lastUsedAt) || entry.lastUsedAt < entry.createdAt
    || !SESSION_ORIGINS.includes(entry.origin as SessionOrigin)) return null;
  const origin = entry.origin as SessionOrigin;
  const expires = Math.min(entry.expires, entry.createdAt + (origin === "werkzeug" ? TOOL_SESSION_TTL_MS : SESSION_TTL_MS));
  return { hash: entry.hash, id: entry.id, expires, createdAt: entry.createdAt, lastUsedAt: entry.lastUsedAt, origin };
}

export function sessionExpired(session: StoredSession, now: number): boolean {
  return session.expires <= now || session.lastUsedAt + SESSION_IDLE_MS <= now;
}

export class SessionCapacityError extends Error {
  constructor() { super("Alle Sitzungsplätze sind belegt. Bitte zuerst eine Browser-Sitzung abmelden."); }
}

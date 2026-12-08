import { z } from "zod";

export class HandarbeitError extends Error {}
export interface HandarbeitConfig { repos: string[]; label: string }
const schema = z.object({
  repos: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/)).min(1).max(100),
  label: z.string().min(1).max(100).regex(/^[^\u0000-\u001f,]+$/),
}).strict();

export function parseHandarbeitConfig(raw: string): HandarbeitConfig {
  try {
    const config = schema.parse(JSON.parse(raw));
    if (new Set(config.repos.map(repo => repo.toLowerCase())).size !== config.repos.length || config.label.trim() !== config.label) throw new Error();
    return config;
  } catch { throw new HandarbeitError("Handarbeits-Konfiguration ungültig; repos und label anhand der Vorlage prüfen."); }
}

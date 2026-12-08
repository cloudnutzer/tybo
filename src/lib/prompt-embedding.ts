/**
 * Ein Suchvektor pro Turn (#935), erst bei Bedarf. Auch ein fehlgeschlagener
 * Versuch wird innerhalb dieses Turns geteilt; der nächste Turn versucht neu.
 * Ein Neuaufbau nach Resume-Fehler nutzt denselben Vektor. Verschachtelte
 * Turns bekommen über withTurnEmbedding einen eigenen Speicher.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { embedWithConfig, type ConfiguredEmbedding } from "./embedding";
import { getStore } from "./store";
import { readSupabaseContext } from "./supabase-request";

export type PromptEmbedding = () => Promise<ConfiguredEmbedding | null>;
const turns = new AsyncLocalStorage<Map<string, PromptEmbedding>>();
const TEXT_LIMIT = 8000;

export function withTurnEmbedding<T>(run: () => Promise<T>): Promise<T> {
  return turns.run(new Map(), run);
}

export function promptEmbedding(text: string): PromptEmbedding {
  const turn = turns.getStore();
  const existing = turn?.get(text);
  if (existing) return existing;
  let pending: Promise<ConfiguredEmbedding | null> | undefined;
  const read = (): Promise<ConfiguredEmbedding | null> => {
    if (!text.trim() || getStore().backend !== "supabase") return Promise.resolve(null);
    pending ??= readSupabaseContext(() => embedWithConfig(text.slice(0, TEXT_LIMIT)), null).catch(() => null);
    return pending;
  };
  turn?.set(text, read);
  return read;
}

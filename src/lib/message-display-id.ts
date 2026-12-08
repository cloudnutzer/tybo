/** Stabile sichtbare ID einer Speicherzeile, gemeinsam für Verlauf und Cursor. */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const uuid = new RegExp(`^${UUID}$`);
const web = /^web-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function messageDisplayId(metadata: Record<string, unknown> | null): string | null {
  const value = metadata?.msgId;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && (/^\d{1,20}$/.test(value) || uuid.test(value) || web.test(value))) return value;
  return null;
}

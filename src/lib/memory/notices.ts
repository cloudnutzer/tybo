import { AsyncLocalStorage } from "node:async_hooks";

/** Meldungen warten auf die Antwort, ohne in deren Text oder Kontext zu gelangen. */
export type MemoryNotices = Array<() => Promise<void>>;
const pending = new AsyncLocalStorage<MemoryNotices>();

export function deferMemoryNotices<T>(notices: MemoryNotices, work: () => Promise<T>): Promise<T> {
  return pending.run(notices, work);
}

export async function queueMemoryNotice(send: () => Promise<void>): Promise<void> {
  const notices = pending.getStore();
  if (notices) notices.push(send);
  else await send();
}

/** Entnimmt vor dem Senden: auch zweimaliger Abschluss quittiert nur einmal. */
export async function flushMemoryNotices(notices: MemoryNotices): Promise<void> {
  for (const send of notices.splice(0)) await send();
}

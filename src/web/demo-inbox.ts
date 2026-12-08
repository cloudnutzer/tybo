/** Nur die äußeren Dienste sind Attrappen; Journal, Annahme und Verlauf bleiben die echten. */
import type { InboxStoragePort } from "./inbox-storage";

export function createDemoInbox(): InboxStoragePort {
  const reserved = new Set<string>();
  return {
    closing: () => false,
    busy: (id) => reserved.has(id),
    reserve(id) {
      if (reserved.has(id)) return null;
      reserved.add(id);
      return {
        release: () => {
          reserved.delete(id);
        },
      };
    },
    transfer: async () => false,
    mirror: async () => {},
  };
}

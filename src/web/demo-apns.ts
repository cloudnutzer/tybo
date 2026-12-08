/** APNs in der lokalen Demo: voller Vertrag im Speicher, keine Adresse und kein Netz. */
import { apnsPayload, type ApnsEnvironment, type ApnsPayload, type ApnsSender } from "./apns";

export interface DemoApnsMessage { at: string; environment: ApnsEnvironment; payload: ApnsPayload }

export function createDemoApns() {
  const messages: DemoApnsMessage[] = [];
  let stopped = false;
  const sender: ApnsSender = {
    defaultEnvironment: "sandbox",
    async send(target, message, isCurrent = () => true) {
      if (stopped || !isCurrent()) return { status: "error", reason: "Closed" };
      messages.push({ at: new Date().toISOString(), environment: target.environment, payload: apnsPayload(message) });
      if (messages.length > 100) messages.shift();
      return { status: "ok", code: 200 };
    },
    close() { stopped = true; messages.length = 0; },
  };
  return { sender, list: () => structuredClone(messages) };
}

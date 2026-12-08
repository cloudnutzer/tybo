/** Anmeldung per Geräte-Bearer, Verwaltung per Browser, Versand ohne geheime Log-Werte. */
import { isApnsEnvironment, isApnsToken, type ApnsMessage, type ApnsSender } from "./apns";
import { ApnsStore, validAppVersion, type ApnsDevice } from "./apns-store";
import { normalizeAppName } from "./devices";
import { deliveryText, PUSH_TEXT, type DeliveryResult } from "./push-api";
import { isPushDeviceId, parseSettingsPatch, toApiDevice } from "./push-store";
import { parseObject } from "./route-http";

export const APNS_NOT_CONFIGURED = "Mitteilungen für die iPhone-App sind nicht eingerichtet";

export function createApnsApi(store: ApnsStore, sender: ApnsSender | undefined, log: (message: string) => void) {
  return {
    list: () => store.list().map(toApiDevice),
    has: (id: string) => !!store.get(id),
    async subscribe(id: string, body: string) {
      if (!sender) return { status: 503, body: { error: APNS_NOT_CONFIGURED } };
      const input = parseObject(body);
      const name = normalizeAppName(input?.name);
      const environment = input?.environment ?? sender.defaultEnvironment;
      if (!input || Object.keys(input).some(k => !["token", "environment", "name", "appVersion"].includes(k))
        || !name || !isApnsToken(input.token) || !isApnsEnvironment(environment) || !validAppVersion(input.appVersion)) {
        return { status: 400, body: { error: "Ungültige APNs-Anmeldung" } };
      }
      const created = !store.get(id);
      const device = await store.upsert({ id, token: input.token, environment, name, appVersion: input.appVersion });
      if (!device) return { status: 409, body: { error: "Gerät widerrufen oder Geräteliste voll" } };
      // Der frei gewählte Name könnte selbst eine Zustelladresse enthalten. Keine Eingaben protokollieren.
      log("APNs-Gerät angemeldet");
      return { status: created ? 201 : 200, body: { device: toApiDevice(device) } };
    },
    async remove(id: string) {
      if (!isPushDeviceId(id) || !await store.remove(id)) return { status: 404, body: { error: PUSH_TEXT.unknownDevice } };
      log("APNs-Anmeldung entfernt");
      return { status: 200, body: { removed: true } };
    },
    async update(id: string, body: string) {
      const input = parseObject(body);
      const name = input?.name === undefined ? undefined : normalizeAppName(input.name);
      const settings = input?.settings === undefined ? undefined : parseSettingsPatch(input.settings);
      if (!input || (!name && !settings) || name === null || settings === null
        || Object.keys(input).some(k => k !== "name" && k !== "settings")) return { status: 400, body: { error: PUSH_TEXT.badRequest } };
      const device = await store.update(id, { name, settings });
      return device ? { status: 200, body: { device: toApiDevice(device) } }
        : { status: 404, body: { error: PUSH_TEXT.unknownDevice } };
    },
    async send(device: ApnsDevice, message: ApnsMessage): Promise<DeliveryResult> {
      if (!sender || !store.isCurrent(device)) return { status: "error", reason: "Closed" };
      const result = await sender.send(device, message, () => store.isCurrent(device));
      let delivery: DeliveryResult;
      if (result.status === "gone") delivery = { status: "gone", code: result.code, removed: await store.remove(device.id, device) };
      else {
        delivery = result;
        if (result.status === "ok") await store.markOk(device.id, device);
      }
      log(`APNs (${message.category}): ${deliveryText(delivery)}${"reason" in result ? ` (${result.reason})` : ""}`);
      return delivery;
    },
  };
}

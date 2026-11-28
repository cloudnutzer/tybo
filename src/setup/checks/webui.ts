/** Öffentlicher Direktzugang: nur Adressen aus dem Kontext lesen, keinen Port prüfen. */
import { BRAND } from "../../brand";
import { publicNetwork } from "../network";
import type { SpecialCheck } from "./report";

const ACCESS_HINT = `WEB_HOST=127.0.0.1 wählen; Fernzugang über Tailscale Serve oder Cloudflare Tunnel mit Access (${BRAND.cli} setup zugang).`;

export const webuiNetworkCheck: SpecialCheck = {
  id: "webui-netz",
  section: "WebUI",
  async run({ ctx, env }) {
    if (env.WEB_ENABLED?.trim().toLowerCase() !== "true" || env.WEB_HOST?.trim() !== "0.0.0.0") return [];
    const network = publicNetwork(ctx);
    if (network === "local") return [];
    const risk = network === "public"
      ? "Öffentliche Adresse: WebUI kann aus dem Internet erreichbar sein, ohne HTTPS, nur mit Passwort."
      : "Netzadressen nicht prüfbar; öffentlicher Direktzugang nicht ausgeschlossen.";
    return [{ label: "Direktzugang", status: "warn", detail: `WEB_HOST=0.0.0.0. ${risk} ${ACCESS_HINT}` }];
  },
};

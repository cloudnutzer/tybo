/** Adressprüfung ohne Netzverkehr. Eine öffentliche Adresse belegt keine offene Firewall. */
import { BlockList, isIP } from "node:net";
import type { SetupContext } from "./context";

const ipv4 = new BlockList();
ipv4.addSubnet("0.0.0.0", 0);
const local = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16],
  ["192.0.2.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) local.addSubnet(address, prefix);

const globalV6 = new BlockList();
// Global Unicast nach IANA; ULA (auch Tailscale), Link-Local, Loopback,
// unspecified, Multicast und reservierte Bereiche liegen außerhalb.
globalV6.addSubnet("2000::", 3, "ipv6");
local.addSubnet("2001:db8::", 32, "ipv6");
local.addSubnet("2001:2::", 48, "ipv6");
local.addSubnet("3fff::", 20, "ipv6");

/** Reine Funktion. Ungültige Adressen sind kein Nachweis für ein privates Netz. */
export function isPublicAddress(address: string): boolean {
  const normalized = address.includes(":") ? address.split("%")[0] : address;
  const version = isIP(normalized);
  if (!version) throw new Error("Netzadresse nicht lesbar");
  const family = version === 4 ? "ipv4" : "ipv6";
  // BlockList ordnet auch IPv4-gemappte IPv6-Adressen den IPv4-Netzen zu.
  return (ipv4.check(normalized, family) || globalV6.check(normalized, family)) && !local.check(normalized, family);
}

export function hasPublicAddress(addresses: readonly string[]): boolean {
  return addresses.some(isPublicAddress);
}

export type PublicNetwork = "public" | "local" | "unknown";

/** Fehler bleiben ausdrücklich unbekannt, ohne Adressen oder Fehlerdetails auszugeben. */
export function publicNetwork(ctx: Pick<SetupContext, "networkAddresses">): PublicNetwork {
  try {
    return hasPublicAddress(ctx.networkAddresses()) ? "public" : "local";
  } catch {
    return "unknown";
  }
}

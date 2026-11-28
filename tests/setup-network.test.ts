import { describe, expect, test } from "bun:test";
import { createSetupContext } from "../src/setup/context";
import { hasPublicAddress, isPublicAddress, publicNetwork } from "../src/setup/network";

describe("öffentliche Schnittstellenadressen ohne echte Schnittstellen", () => {
  test.each([
    "0.0.0.0", "0.9.8.7", "10.0.0.0", "10.255.255.255", "127.0.0.1", "127.255.255.254",
    "172.16.0.0", "172.31.255.255", "192.168.0.0", "192.168.255.255",
    "100.64.0.0", "100.127.255.255", "169.254.0.1", "169.254.255.255",
    "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
    "192.0.2.1", "198.51.100.1", "203.0.113.1", "198.18.0.1", "198.19.255.255",
    "::", "::1", "0:0:0:0:0:0:0:1", "fe80::1%en0", "febf::1", "fc00::1", "fdff::1",
    "fd7a:115c:a1e0::1", "ff02::1", "ff0e::1", "2001:db8::1", "2001:2::1", "3fff::1",
    "::ffff:192.168.1.2", "::FFFF:7f00:1", "::ffff:100.64.0.1", "::ffff:ac1f:ffff",
    "::ffff:169.254.1.1", "::ffff:0.0.0.0", "::ffff:224.0.0.1",
  ])("nicht öffentlich: %s", address => expect(isPublicAddress(address)).toBe(false));

  test.each([
    "8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0",
    "192.167.255.255", "192.169.0.0", "2606:4700:4700::1111", "2a00:1450:4001:800::200e",
    "::ffff:8.8.8.8", "::FFFF:808:808", "0:0:0:0:0:ffff:101:101",
  ])("öffentlich: %s", address => expect(isPublicAddress(address)).toBe(true));

  test("leere und gemischte Listen", () => {
    expect(hasPublicAddress([])).toBe(false);
    expect(hasPublicAddress(["127.0.0.1", "192.168.1.2", "fd7a:115c:a1e0::1"])).toBe(false);
    expect(hasPublicAddress(["192.168.1.2", "2606:4700::1111"])).toBe(true);
    expect(hasPublicAddress(["::1", "8.8.8.8", "10.0.0.1"])).toBe(true);
  });

  test("Kontext lässt die Abfrage ersetzen; Fehler gelten als unbekannt", () => {
    let calls = 0;
    const ctx = createSetupContext({ networkAddresses: () => { calls++; return ["8.8.8.8"]; } });
    expect(calls).toBe(0);
    expect(publicNetwork(ctx)).toBe("public");
    expect(calls).toBe(1);
    expect(publicNetwork({ networkAddresses: () => [] })).toBe("local");
    expect(publicNetwork({ networkAddresses: () => { throw new Error("Lesefehler"); } })).toBe("unknown");
    expect(publicNetwork({ networkAddresses: () => ["keine Adresse"] })).toBe("unknown");
  });
});

/** Bedient den echten Reiter „Gerät“ in den DOM-Attrappen der App-Tests. */
type SettingsNode = { [key: string]: any };

export function settingsNode(elements: Record<string, SettingsNode>, key: string): SettingsNode {
  const all = (node: SettingsNode): SettingsNode[] => [node, ...node.children.flatMap(all)];
  const found = all(elements["settings-panel"]).find(node => node.getAttribute("data-focus-key") === key);
  if (!found) throw new Error("Einstellungsfeld fehlt: " + key);
  return found;
}

export function openDeviceSettings(elements: Record<string, SettingsNode>) {
  elements["open-settings"].dispatch("click");
  const tab = elements["settings-tabs"].children.find((node: SettingsNode) => node.getAttribute("id") === "settings-tab-geraet");
  if (!tab) throw new Error("Reiter Gerät fehlt");
  tab.dispatch("click");
}

export function clickDeviceLogout(elements: Record<string, SettingsNode>) {
  openDeviceSettings(elements);
  settingsNode(elements, "device-logout").dispatch("click");
}

// @ts-check
// Vertrag mit der nativen iPhone-App (Issue #642). Vor allen Seitenskripten
// geladen; das Attribut bei jedem Aufruf neu lesen, nie den User-Agent raten.
"use strict";

/** Native iPhone-Hülle; fehlendes Dokument und gesperrte Zugriffe sind erlaubt.
 * @param {Window | null | undefined} win
 */
function isIosShell(win) {
  try {
    return win?.document?.documentElement?.getAttribute("data-tybo-shell") === "ios";
  } catch {
    return false;
  }
}

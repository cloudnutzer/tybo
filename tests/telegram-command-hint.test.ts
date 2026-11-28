import { describe, expect, test } from "bun:test";
import { telegramCommandHint } from "../src/channels/telegram/command-hint";
import { commandRegistry } from "../src/lib/commands/builtin";
import type { CommandInfo } from "../src/lib/commands/types";

const hint = (text: string) => telegramCommandHint(text, commandRegistry.list("telegram"));

describe("Telegram-Hinweis nach einem Befehls-Fehltreffer", () => {
  test("genau eine Änderung: fehlender, zusätzlicher, ersetzter oder vertauschter Buchstabe", () => {
    for (const text of ["/hep", "/hellp", "/helx", "/hlep", "/HELPX", "/xhelp", "/elp", "/hel"]) {
      expect(hint(text)).toBe("Meintest du /help?");
    }
    expect(hint("/stopp")).toBe("Meintest du /stop?");
    expect(hint("/hlfe")).toBe("Meintest du /help?");
  });

  test("Pfade, Argumente, andere Wörter und größere Abstände bekommen keinen Vorschlag", () => {
    for (const text of ["/usr/bin", "/etc", "/newspaper", "/k3 x", "/new foo", "/hlep bitte", "/hlep\nbitte", "hlep", " /help ", "/hilfe", "/xyz", "/help?", "/", "", "/hexx"]) {
      expect(hint(text)).toBeUndefined();
    }
  });

  test("Pflicht-Argument: Hinweis aus argsHint, niemals falsche Korrektur eines bekannten Befehls", () => {
    expect(hint("/critic")).toBe("Nutzung: /critic <idee>");
    expect(hint("/VOICE")).toBe("Nutzung: /voice <text>");
    expect(hint("/critic eine Idee")).toBeUndefined();
    expect(hint("/goal")).toBeUndefined();
    expect(hint("/goals")).toBeUndefined();
  });

  test("mehrdeutige Tippfehler werden nicht geraten; mehrere Aliasse desselben Befehls zählen einmal", () => {
    const commands: CommandInfo[] = [
      { name: "cat", aliases: ["cot"], description: "Test", args: "none" },
      { name: "cut", aliases: [], description: "Test", args: "none" },
    ];
    expect(telegramCommandHint("/cit", commands)).toBeUndefined();
    expect(telegramCommandHint("/ct", commands.slice(0, 1))).toBe("Meintest du /cat?");
    expect(telegramCommandHint("/cit", [])).toBeUndefined();
  });
});

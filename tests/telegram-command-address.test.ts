import { describe, expect, test } from "bun:test";
import { telegramCommandText } from "../src/channels/telegram/command-address";

const own = ["tybo_bot", "Research_Bot"];

describe("Telegram-Befehlsadresse", () => {
  test("eigene Namen ohne Rücksicht auf Schreibweise, Argumente unverändert", () => {
    expect(telegramCommandText("/stop@tybo_bot", own)).toBe("/stop");
    expect(telegramCommandText("/STOP@TYBO_BOT", own)).toBe("/STOP");
    expect(telegramCommandText("/goal@research_bot pause", own)).toBe("/goal pause");
    expect(telegramCommandText("/critic@Research_Bot\nPlan @someone", own)).toBe("/critic\nPlan @someone");
  });

  test("fremde Namen einschließlich längerer Namenspräfixe werden verworfen", () => {
    for (const text of ["/stop@anderer_bot", "/goal@ANDERER_BOT pause", "/stop@tybo_bot_extra", "/unknown@anderer_bot"]) {
      expect(telegramCommandText(text, own)).toBeNull();
    }
    expect(telegramCommandText("/stop@tybo_bot", [])).toBeNull();
  });

  test("nur ein vollständiger Name am Nachrichtenanfang, gewöhnliche Erwähnungen bleiben", () => {
    for (const text of ["/stop", "/goal pause", "bitte /stop@tybo_bot", " /stop@tybo_bot", "@research_bot hallo", "/usr/bin", "/stop@tybo_bot.example", "/stop@tybo_bot/mehr", "/goal Frage @research_bot"]) {
      expect(telegramCommandText(text, own)).toBe(text);
    }
  });
});

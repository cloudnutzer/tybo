import { expect, test } from "bun:test";
import { createConversationDeleteGuard } from "../src/web/bot-conversation-delete";
import { createGoalOutput } from "../src/app/bot-goal-output";

test("Löschsperre hält bis nach dem Entfernen, Fehler geben sie frei", async () => {
  for (const failure of ["none", "clear", "busy"]) {
    const steps: string[] = [];
    const prepare = createConversationDeleteGuard({
      block: key => { steps.push(`block ${key}`); return () => void steps.push("release"); },
      clearGoal: async () => { steps.push("clear"); if (failure === "clear") throw new Error("Speicherfehler"); return true; },
      abort: () => { steps.push("abort"); return 1; },
      waitIdle: async () => { steps.push("idle"); return failure !== "busy"; },
    });
    if (failure === "none") {
      const release = await prepare("web:id");
      expect(steps).toEqual(["block web:id", "clear", "abort", "idle"]);
      release();
    } else {
      await expect(prepare("web:id")).rejects.toThrow();
    }
    expect(steps.at(-1)).toBe("release");
  }
});

test("Ziel-Ausgabe: Topic an Telegram, Web-Direktchat schon im gemeinsamen Verlauf", async () => {
  const telegram: unknown[] = [];
  const web: unknown[] = [];
  const send = createGoalOutput({
    web: () => ({ postToConversation: async (...args) => (web.push(args), true) }),
    sendTelegram: async (...args) => void telegram.push(args),
  });
  const goal = { sessionKey: "topic:-100:7", chatId: "-100", topicId: 7, agentName: "research", goal: "Recherche", createdAt: 1 };
  await send(goal, "Ergebnis");
  await send({ ...goal, sessionKey: "dm:web", chatId: "web", topicId: undefined }, "Web-Ergebnis");
  expect(telegram).toEqual([["research", "-100", "Ergebnis", 7]]);
  expect(web).toEqual([]);
});

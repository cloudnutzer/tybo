// Die Edge-Tests geben EnvReader-Attrappen mit. Nur das importierte Auth-Modul
// braucht den Typ seines Deno-Standards; die echten Functions prüft deno check.
declare const Deno: { env: { get(name: string): string | undefined } };

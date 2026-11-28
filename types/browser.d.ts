// Klassische Browser-Skripte: nur öffentliche Daten und Browser-Abhängigkeiten.
type ThemeChoice = "system" | "light" | "dark";
interface BrowserView { load(): Promise<void>; isOpen(): boolean; show(): void; hide(): void; visibility(): void }
interface BrowserChoiceUi {
  pending: Set<string>; errors: Map<string, string>; notices: Map<string, string>;
  pick(id: string, option: string): void; open(id: string): void;
}
interface BrowserJob {
  id: string; title: string; phase: "starting" | "running" | "waiting" | "ended";
  status: string; duration: string; run: number;
  conversation: { id: string | null; name: string };
  question: { number: number; text: string; context: string; answers: string[]; conversationId: string | null; choice: unknown } | null;
  actions: ("stop" | "resume" | "log" | "report")[];
}
interface BrowserJobsData { jobs: BrowserJob[]; waiting: number; running: number }
interface BrowserJobFile {
  id: string; run: number; kind: "log" | "report"; loading: boolean;
  error?: string; text?: string; html?: string;
}
type BrowserPipeline = Omit<import("../src/web/pipeline-status").PipelineStatus, "ghRepo" | "issue" | "conversation"> & {
  issue: { number: number; title: string; url: string | null } | null;
  conversation: { id: string; name: string } | null;
};
interface BrowserPipelinesData {
  pipelines: BrowserPipeline[]; waiting: number; running: number; generatedAt: string | null; stale: boolean;
  supervisors?: Record<string, boolean>;
}
// Die gemeinsame api-Funktion liefert je Route einen Teil dieser Felder.
interface BrowserApiData extends Partial<BrowserJobsData>, Partial<BrowserPipelinesData> {
  error?: string; text?: string; html?: string; message?: string; choice?: unknown;
}
interface BrowserApiResponse { ok: boolean; data: BrowserApiData | null }
interface BrowserViewDeps {
  api(method: string, path: string, body?: unknown): Promise<BrowserApiResponse>;
  openConversation(id: string): void;
}
interface BrowserJobsDeps extends BrowserViewDeps {
  requestId(): string;
  choicePending: Set<string>; choiceErrors: Map<string, string>; choiceNotices: Map<string, string>;
  settledChoice(choice: unknown): unknown;
  choiceElement(choice: unknown, ui: BrowserChoiceUi): HTMLElement;
}
interface BrowserPipelinesDeps extends BrowserViewDeps { now?: () => number }
interface Window {
  TYBO_BRAND: typeof import("../src/brand").BRAND;
  WebTheme: {
    CHOICES: string[]; STORAGE_KEY: string;
    normalize(value: unknown): ThemeChoice; read(): ThemeChoice; save(choice: unknown): boolean;
    apply(choice: unknown): ThemeChoice; current(): ThemeChoice; choose(choice: unknown): ThemeChoice;
  };
  TyboJobs: { create(deps: BrowserJobsDeps): BrowserView | null };
  TyboPipelines: { create(deps: BrowserPipelinesDeps): (BrowserView & { stop(): void }) | null; age(since: string | null, now: number): string };
}

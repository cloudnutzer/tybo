// Klassische Browser-Skripte: nur öffentliche Daten und Browser-Abhängigkeiten.
type ThemeChoice = "system" | "light" | "dark";
declare function isIosShell(win: Window | null | undefined): boolean;
interface BrowserView { load(): Promise<void>; isOpen(): boolean; show(): void; hide(): void; visibility(): void }
interface BrowserChoiceUi {
  pending: Set<string>; errors: Map<string, string>; notices: Map<string, string>;
  pick(id: string, option: string): void; open(id: string): void;
}
interface BrowserJob {
  queuePosition: number | null; slot: "simulator" | null; immediate: boolean;
  id: string; title: string; phase: "queued" | "starting" | "running" | "waiting" | "ended";
  status: string; duration: string; run: number;
  conversation: { id: string | null; name: string };
  question: { number: number; text: string; context: string; answers: string[]; conversationId: string | null; choice: unknown } | null;
  actions: ("stop" | "resume" | "log" | "report")[];
}
interface BrowserJobsData { jobs: BrowserJob[]; waiting: number; running: number; queued: number }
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
type PaletteValues = Record<string, string>;
interface WebPalettes {
  AUTO: string; STANDARD: string; STORAGE_KEY: string; VARS: string[];
  season: { palette: string; until: number; active(now: number): boolean };
  list(): { id: string; name: string; swatches: string[]; favicon: string }[];
  values(id: string): { light: PaletteValues; dark: PaletteValues };
  derive(palette: unknown): { light: PaletteValues; dark: PaletteValues };
  normalize(value: unknown): string;
  effective(choice: unknown, now?: number): string;
  choice(): string; current(): string;
  choose(choice: unknown, origin?: "local" | "remote"): string;
  apply(now?: number): string;
  localChanges(): number; hold(): () => void; held(): boolean;
  onRemoteChange(fn: () => void): () => void;
  sync?: () => Promise<void>;
  color: { mix(a: string, b: string, t: number): string; contrast(a: string, b: string): number; luminance(hex: string): number;
    ensure(fg: string, backgrounds: string[], ratio: number, target: string): string };
  ids(): string[];
}
interface Window {
  TyboConversationFiles: { create(deps: BrowserConversationFilesDeps): BrowserConversationFiles; shortDate(iso: string, now?: Date): string };
  TYBO_BRAND: typeof import("../src/brand").BRAND;
  WebTheme: {
    CHOICES: string[]; STORAGE_KEY: string;
    normalize(value: unknown): ThemeChoice; read(): ThemeChoice; save(choice: unknown): boolean;
    apply(choice: unknown): ThemeChoice; current(): ThemeChoice; choose(choice: unknown): ThemeChoice;
    /** Farbpaletten (Issue #1055) mit Saisonpalette „Wald und Rot“ (Issue #1052) */
    palettes: WebPalettes;
  };
  TyboJobs: { create(deps: BrowserJobsDeps): BrowserView | null };
  TyboPipelines: { create(deps: BrowserPipelinesDeps): (BrowserView & { stop(): void }) | null; age(since: string | null, now: number): string };
}

interface BrowserConversationFile {
  key: string; rowId: string; messageId: string; createdAt: string;
  kind: "document" | "image" | "audio" | "video" | "other"; uploaded: boolean; source?: string;
  file: { id: string; name: string; size: number; mime: string; url: string; previewUrl?: string; expired?: boolean };
}
interface BrowserFileData { total?: number; matched?: number; keys?: string[]; files?: BrowserConversationFile[]; nextCursor?: string | null; error?: string }
interface BrowserConversationFilesDeps {
  api(method: string, path: string): Promise<{ ok: boolean; data: BrowserFileData | null }>;
  fileCard(file: BrowserConversationFile["file"]): HTMLElement | null;
  attachmentCard(file: BrowserConversationFile["file"]): HTMLElement | null;
  sourceLabel(source?: string): string;
  showMessage(entry: BrowserConversationFile): Promise<boolean>;
}
interface BrowserConversationFiles {
  select(id: string | null): void;
  live(messages: { kind?: string; role?: string; file?: { id: string }; attachments?: { id: string }[] }[]): void;
}

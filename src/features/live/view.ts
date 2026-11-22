import { PRINTER_STATES, type PrinterState } from "./adapters/types";
import { connectionIndicator, estimateRemainingSeconds, freshness, stateSchema, type Freshness } from "./telemetry";

export const STATE_LABEL: Record<PrinterState, string> = {
  offline: "Sem conexão", idle: "Parada", preparing: "Preparando", printing: "Imprimindo", paused: "Pausada",
  finished: "Concluída", failed: "Falhou", error: "Com erro", unknown: "Estado desconhecido",
};

export const ADAPTER_LABEL: Record<string, string> = { octoprint: "OctoPrint", moonraker: "Klipper (Moonraker)", bambu: "Bambu Lab" };

/** "1 h 05 min", "12 min", "45 s". Valor ausente => "—" (nunca 0 inventado). */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "—";
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

export function formatAgo(observedAt: string | null, nowMs: number): string {
  const t = observedAt ? Date.parse(observedAt) : NaN;
  if (!Number.isFinite(t)) return "sem leitura";
  return `há ${formatDuration(Math.max(0, (nowMs - t) / 1000))}`;
}

export type PrinterView = {
  state: PrinterState;
  stateLabel: string;
  freshness: Freshness;
  indicator: "conectada" | "instavel" | "sem_sinal";
  /** Dados antigos: a interface mostra "última leitura há …" em vez de fingir que são atuais. */
  stale: boolean;
  lastReading: string;
  jobName: string | null;
  progressPercent: number | null;
  elapsed: string;
  remaining: string;
  remainingIsEstimate: boolean;
  nozzle: string;
  bed: string;
  layer: string;
  filamentUsedMm: number | null;
};

const temp = (c: number | null, t: number | null) => (c === null ? "—" : `${Math.round(c)}°C${t !== null && t > 0 ? ` / ${Math.round(t)}°C` : ""}`);

/** Converte a linha de `live_state` (não confiável) no que a tela mostra. Sem linha ou JSON inválido => "sem dados". */
export function buildPrinterView(row: { state: unknown; observed_at: string } | null, nowMs: number): PrinterView {
  const parsed = row ? stateSchema.safeParse(row.state) : null;
  const s = parsed?.success ? parsed.data : null;
  const fresh = freshness(row?.observed_at, nowMs);
  const indicator = connectionIndicator(s ? s.connected : null, fresh);
  const state: PrinterState = s && (PRINTER_STATES as readonly string[]).includes(s.state) ? s.state : "unknown";
  const stale = fresh === "desatualizado" || fresh === "sem_dados";
  const reported = s?.remainingSeconds ?? null;
  const estimated = reported === null ? estimateRemainingSeconds(s?.elapsedSeconds ?? null, s?.progressPercent ?? null) : null;
  const remaining = reported ?? estimated;
  return {
    state: stale ? (s ? state : "unknown") : state,
    stateLabel: !s ? "Aguardando o conector" : STATE_LABEL[state],
    freshness: fresh, indicator, stale, lastReading: formatAgo(row?.observed_at ?? null, nowMs),
    jobName: s?.jobName ?? null, progressPercent: s?.progressPercent ?? null,
    elapsed: formatDuration(s?.elapsedSeconds), remaining: formatDuration(remaining), remainingIsEstimate: reported === null && estimated !== null,
    nozzle: temp(s?.nozzleC ?? null, s?.nozzleTargetC ?? null), bed: temp(s?.bedC ?? null, s?.bedTargetC ?? null),
    layer: s?.layer ? `${s.layer.current}${s.layer.total ? ` / ${s.layer.total}` : ""}` : "—",
    filamentUsedMm: s?.filamentUsedMm ?? null,
  };
}

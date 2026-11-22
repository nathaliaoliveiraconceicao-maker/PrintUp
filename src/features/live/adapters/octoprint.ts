import { getJson, isObj, normalizeHost, num, str, clamp } from "./http";
import { AdapterError, type AdapterContext, type NormalizedState, type PrinterState } from "./types";

/**
 * OctoPrint (docs.octoprint.org): GET /api/printer (estado e temperaturas) e GET /api/job (arquivo, progresso, tempos),
 * com a chave no cabeçalho X-Api-Key. Camada e filamento consumido NÃO fazem parte da API básica: ficam null.
 * Nível de suporte: "documentado" (nunca testado em equipamento real).
 */
export async function readOctoPrint(ctx: AdapterContext, nowMs: number = Date.now()): Promise<NormalizedState> {
  const base = normalizeHost(ctx.config.host);
  const key = ctx.config.apiKey?.trim();
  if (!key) throw new AdapterError("Informe a chave de API do OctoPrint.", "credencial");
  const headers = { "X-Api-Key": key };

  const printer = await getJson(ctx, `${base}/api/printer`, headers);
  // Impressora não conectada ao OctoPrint: o servidor responde, mas não há impressora operacional.
  if (printer.status === 409) return { ...emptyState(nowMs), connected: false, state: "offline" };
  if (printer.status >= 400 || !isObj(printer.body)) throw new AdapterError("OctoPrint indisponível.", "indisponivel", true);
  const job = await getJson(ctx, `${base}/api/job`, headers);
  return parseOctoPrint(printer.body, isObj(job.body) ? job.body : {}, nowMs);
}

export function emptyState(nowMs: number): NormalizedState {
  return { connected: true, state: "unknown", jobName: null, progressPercent: null, elapsedSeconds: null, remainingSeconds: null, nozzleC: null, nozzleTargetC: null, bedC: null, bedTargetC: null, layer: null, filamentUsedMm: null, observedAt: new Date(nowMs).toISOString() };
}

export function parseOctoPrint(printer: Record<string, unknown>, job: Record<string, unknown>, nowMs: number): NormalizedState {
  const st = isObj(printer.state) ? printer.state : {};
  const flags = isObj(st.flags) ? st.flags : {};
  const f = (k: string) => flags[k] === true;

  let state: PrinterState = "unknown";
  let connected = true;
  if (f("closedOrError")) { state = "offline"; connected = false; }
  else if (f("error")) state = "error";
  else if (f("printing") || f("cancelling")) state = "printing";
  else if (f("paused") || f("pausing")) state = "paused";
  else if (f("operational") || f("ready")) state = "idle";

  const temp = isObj(printer.temperature) ? printer.temperature : {};
  const tool0 = isObj(temp.tool0) ? temp.tool0 : {};
  const bed = isObj(temp.bed) ? temp.bed : {};

  const active = state === "printing" || state === "paused";
  const progress = isObj(job.progress) ? job.progress : {};
  const file = isObj(job.job) && isObj(job.job.file) ? job.job.file : {};
  // Porcentagem: posição no arquivo ÷ tamanho (sem ambiguidade). A documentação mostra `completion` como fração em um exemplo
  // e como porcentagem na descrição; por isso só o usamos (como porcentagem) se não houver posição/tamanho.
  const filepos = num(progress.filepos);
  const size = num(file.size);
  let progressPercent: number | null = null;
  if (active) {
    if (filepos !== null && size !== null && size > 0) progressPercent = clamp((filepos / size) * 100, 0, 100);
    else if (num(progress.completion) !== null) progressPercent = clamp(num(progress.completion)!, 0, 100);
  }
  const secs = (v: unknown) => { const n = num(v); return n !== null && n >= 0 ? Math.round(n) : null; };

  return {
    connected, state,
    jobName: active ? str(file.display) ?? str(file.name) : null,
    progressPercent: progressPercent === null ? null : Math.round(progressPercent * 10) / 10,
    elapsedSeconds: active ? secs(progress.printTime) : null,
    remainingSeconds: active ? secs(progress.printTimeLeft) : null,
    nozzleC: num(tool0.actual), nozzleTargetC: num(tool0.target), bedC: num(bed.actual), bedTargetC: num(bed.target),
    layer: null, filamentUsedMm: null, observedAt: new Date(nowMs).toISOString(),
  };
}

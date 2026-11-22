import { getJson, isObj, normalizeHost, num, str, clamp } from "./http";
import { AdapterError, type AdapterContext, type NormalizedState, type PrinterState } from "./types";
import { emptyState } from "./octoprint";

/**
 * Moonraker/Klipper (moonraker.readthedocs.io): GET /printer/objects/query com os objetos print_stats, virtual_sdcard,
 * extruder e heater_bed (objetos ausentes são simplesmente omitidos pela API). Chave opcional em X-Api-Key (instalações com
 * "clientes confiáveis" não precisam). Moonraker não informa tempo restante: fica null (a interface pode estimar e rotular).
 * Nível de suporte: "a_confirmar" (nunca testado em equipamento real).
 */
export async function readMoonraker(ctx: AdapterContext, nowMs: number = Date.now()): Promise<NormalizedState> {
  const base = normalizeHost(ctx.config.host);
  const key = ctx.config.apiKey?.trim();
  const res = await getJson(ctx, `${base}/printer/objects/query?print_stats&virtual_sdcard&extruder&heater_bed`, key ? { "X-Api-Key": key } : {});
  if (res.status >= 400 || !isObj(res.body)) throw new AdapterError("Moonraker indisponível.", "indisponivel", true);
  return parseMoonraker(res.body, nowMs);
}

export function parseMoonraker(body: Record<string, unknown>, nowMs: number): NormalizedState {
  const status = isObj(body.result) && isObj(body.result.status) ? body.result.status : null;
  if (!status) throw new AdapterError("Resposta inesperada do Moonraker.", "formato");
  const ps = isObj(status.print_stats) ? status.print_stats : {};
  const sd = isObj(status.virtual_sdcard) ? status.virtual_sdcard : {};
  const ex = isObj(status.extruder) ? status.extruder : {};
  const bed = isObj(status.heater_bed) ? status.heater_bed : {};
  const info = isObj(ps.info) ? ps.info : {};

  const map: Record<string, PrinterState> = { standby: "idle", printing: "printing", paused: "paused", complete: "finished", cancelled: "idle", error: "error" };
  const raw = str(ps.state);
  const state: PrinterState = raw ? map[raw] ?? "unknown" : "unknown";
  const active = state === "printing" || state === "paused";

  const sdProgress = num(sd.progress);
  const cur = num(info.current_layer);
  const total = num(info.total_layer);
  const secs = num(ps.print_duration);

  return {
    ...emptyState(nowMs), connected: true, state,
    jobName: active || state === "finished" ? str(ps.filename) : null,
    progressPercent: active && sdProgress !== null ? Math.round(clamp(sdProgress * 100, 0, 100) * 10) / 10 : null,
    elapsedSeconds: active && secs !== null && secs >= 0 ? Math.round(secs) : null,
    remainingSeconds: null,
    nozzleC: num(ex.temperature), nozzleTargetC: num(ex.target), bedC: num(bed.temperature), bedTargetC: num(bed.target),
    layer: active && cur !== null && cur >= 0 ? { current: Math.round(cur), total: total !== null && total >= 1 ? Math.round(total) : null } : null,
    filamentUsedMm: active || state === "finished" ? num(ps.filament_used) : null,
  };
}

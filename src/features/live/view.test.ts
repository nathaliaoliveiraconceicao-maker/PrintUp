import { describe, expect, it } from "vitest";
import { buildPrinterView, formatAgo, formatDuration } from "./view";

const NOW = Date.parse("2026-11-22T12:00:00.000Z");
const iso = (agoSec: number) => new Date(NOW - agoSec * 1000).toISOString();
const state = (patch: object = {}) => ({ connected: true, state: "printing", jobName: "peca.gcode", progressPercent: 40, elapsedSeconds: 600, remainingSeconds: null, nozzleC: 209.6, nozzleTargetC: 210, bedC: 60, bedTargetC: 60, layer: { current: 5, total: 50 }, filamentUsedMm: 800, observedAt: iso(2), ...patch });

describe("formatDuration", () => {
  it("formata e nunca inventa zero", () => {
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(720)).toBe("12 min");
    expect(formatDuration(3900)).toBe("1 h 05 min");
    for (const v of [null, undefined, -1, Number.NaN]) expect(formatDuration(v as number)).toBe("—");
  });
  it("tempo desde a última leitura", () => {
    expect(formatAgo(iso(120), NOW)).toBe("há 2 min");
    expect(formatAgo(null, NOW)).toBe("sem leitura");
  });
});

describe("buildPrinterView", () => {
  it("sem linha: aguardando o conector, sem sinal", () => {
    const v = buildPrinterView(null, NOW);
    expect(v).toMatchObject({ stateLabel: "Aguardando o conector", indicator: "sem_sinal", stale: true, progressPercent: null, elapsed: "—", nozzle: "—", layer: "—" });
  });

  it("estado recente: conectada, valores formatados", () => {
    const v = buildPrinterView({ state: state(), observed_at: iso(2) }, NOW);
    expect(v).toMatchObject({ stateLabel: "Imprimindo", indicator: "conectada", stale: false, progressPercent: 40, elapsed: "10 min", nozzle: "210°C / 210°C", bed: "60°C / 60°C", layer: "5 / 50" });
  });

  it("tempo restante: usa o informado; se não houver, estima e marca como estimativa", () => {
    expect(buildPrinterView({ state: state({ remainingSeconds: 900 }), observed_at: iso(2) }, NOW)).toMatchObject({ remaining: "15 min", remainingIsEstimate: false });
    expect(buildPrinterView({ state: state(), observed_at: iso(2) }, NOW)).toMatchObject({ remaining: "15 min", remainingIsEstimate: true });
    expect(buildPrinterView({ state: state({ progressPercent: 1 }), observed_at: iso(2) }, NOW)).toMatchObject({ remaining: "—", remainingIsEstimate: false });
  });

  it("dado velho nunca aparece como conectado", () => {
    const v = buildPrinterView({ state: state({ observedAt: iso(600) }), observed_at: iso(600) }, NOW);
    expect(v).toMatchObject({ indicator: "sem_sinal", stale: true, lastReading: "há 10 min" });
  });

  it("atrasado: conexão instável", () => {
    expect(buildPrinterView({ state: state(), observed_at: iso(45) }, NOW).indicator).toBe("instavel");
  });

  it("JSON inválido no banco não quebra a tela", () => {
    const v = buildPrinterView({ state: { lixo: true }, observed_at: iso(2) }, NOW);
    expect(v.stateLabel).toBe("Aguardando o conector");
    expect(v.indicator).toBe("sem_sinal");
  });

  it("offline informado pelo conector", () => {
    const v = buildPrinterView({ state: state({ connected: false, state: "offline", progressPercent: null, jobName: null, nozzleC: null, bedC: null, layer: null, elapsedSeconds: null }), observed_at: iso(2) }, NOW);
    expect(v).toMatchObject({ stateLabel: "Sem conexão", indicator: "sem_sinal", nozzle: "—" });
  });
});

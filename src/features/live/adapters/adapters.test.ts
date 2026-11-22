import { describe, expect, it } from "vitest";
import { normalizeHost } from "./http";
import { parseMoonraker, readMoonraker } from "./moonraker";
import { parseOctoPrint, readOctoPrint } from "./octoprint";
import { AdapterError } from "./types";
import { hasReader, readerFor } from "./registry";
import { stateSchema } from "../telemetry";

// ATENÇÃO: as respostas abaixo seguem a DOCUMENTAÇÃO (OctoPrint e Moonraker/Klipper) e foram escritas à mão.
// Não são capturas de equipamento real: provam o tratamento dos campos documentados, não a compatibilidade com modelos.
const NOW = Date.parse("2026-11-22T12:00:00.000Z");

const octoPrinting = { state: { text: "Printing", flags: { operational: true, printing: true, paused: false, error: false, closedOrError: false } }, temperature: { tool0: { actual: 209.6, target: 210 }, bed: { actual: 59.8, target: 60 } } };
const octoJob = { job: { file: { name: "chaveiro_v2.gcode", display: "chaveiro v2.gcode", size: 2000 } }, progress: { completion: 0.25, filepos: 500, printTime: 276, printTimeLeft: 912 }, state: "Printing" };

describe("OctoPrint (parse)", () => {
  it("lê impressão em andamento e produz um estado válido", () => {
    const s = parseOctoPrint(octoPrinting, octoJob, NOW);
    expect(s).toMatchObject({ connected: true, state: "printing", jobName: "chaveiro v2.gcode", progressPercent: 25, elapsedSeconds: 276, remainingSeconds: 912, nozzleC: 209.6, nozzleTargetC: 210, bedC: 59.8, bedTargetC: 60, layer: null, filamentUsedMm: null });
    expect(stateSchema.safeParse(s).success).toBe(true);
  });

  it("usa a posição no arquivo (não o campo ambíguo `completion`) quando disponível", () => {
    const s = parseOctoPrint(octoPrinting, { ...octoJob, progress: { completion: 0.25, filepos: 1000, printTime: 1, printTimeLeft: 1 } }, NOW);
    expect(s.progressPercent).toBe(50);
  });

  it("sem posição/tamanho, trata `completion` como porcentagem e limita a 0–100", () => {
    const s = parseOctoPrint(octoPrinting, { job: { file: { name: "a.gcode" } }, progress: { completion: 150 } }, NOW);
    expect(s.progressPercent).toBe(100);
  });

  it("parada: nada de arquivo/progresso, só temperaturas", () => {
    const s = parseOctoPrint({ ...octoPrinting, state: { text: "Operational", flags: { operational: true, ready: true } } }, octoJob, NOW);
    expect(s).toMatchObject({ state: "idle", jobName: null, progressPercent: null, elapsedSeconds: null, remainingSeconds: null, nozzleC: 209.6 });
  });

  it.each([
    ["pausada", { paused: true, operational: true }, "paused", true],
    ["erro", { error: true }, "error", true],
    ["desconectada", { closedOrError: true }, "offline", false],
    ["sem flags", {}, "unknown", true],
  ])("estado %s", (_n, flags, state, connected) => {
    const s = parseOctoPrint({ state: { flags }, temperature: {} }, {}, NOW);
    expect(s.state).toBe(state);
    expect(s.connected).toBe(connected);
  });

  it("ignora lixo e mantém desconhecido como null", () => {
    const s = parseOctoPrint({ state: { flags: { printing: true } }, temperature: { tool0: { actual: "quente", target: null } } }, { progress: { printTime: -5, printTimeLeft: "x" } }, NOW);
    expect(s).toMatchObject({ nozzleC: null, nozzleTargetC: null, bedC: null, elapsedSeconds: null, remainingSeconds: null, progressPercent: null });
  });
});

describe("OctoPrint (leitura via rede)", () => {
  const fake = (routes: Record<string, { status?: number; body?: unknown }>, seen: { url: string; key: string | null }[] = []) =>
    (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      seen.push({ url, key: new Headers(init?.headers).get("x-api-key") });
      const r = routes[path] ?? { status: 404 };
      return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status ?? 200 });
    }) as unknown as typeof fetch;

  it("envia a chave no cabeçalho e lê impressora + job", async () => {
    const seen: { url: string; key: string | null }[] = [];
    const s = await readOctoPrint({ config: { host: "192.168.0.50:5000", apiKey: "SEGREDO" }, fetch: fake({ "/api/printer": { body: octoPrinting }, "/api/job": { body: octoJob } }, seen) }, NOW);
    expect(s.state).toBe("printing");
    expect(seen.map((x) => x.url)).toEqual(["http://192.168.0.50:5000/api/printer", "http://192.168.0.50:5000/api/job"]);
    expect(seen.every((x) => x.key === "SEGREDO")).toBe(true);
  });

  it("409 vira impressora desconectada (sem erro)", async () => {
    const s = await readOctoPrint({ config: { host: "x.local", apiKey: "k" }, fetch: fake({ "/api/printer": { status: 409 } }) }, NOW);
    expect(s).toMatchObject({ connected: false, state: "offline" });
  });

  it("chave recusada vira erro de credencial; sem chave nem consulta", async () => {
    await expect(readOctoPrint({ config: { host: "x.local", apiKey: "k" }, fetch: fake({ "/api/printer": { status: 403 } }) })).rejects.toMatchObject({ kind: "credencial" });
    await expect(readOctoPrint({ config: { host: "x.local" }, fetch: fake({}) })).rejects.toMatchObject({ kind: "credencial" });
  });

  it("falha de rede vira erro retentável", async () => {
    const boom = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    await expect(readOctoPrint({ config: { host: "x.local", apiKey: "k" }, fetch: boom })).rejects.toMatchObject({ kind: "rede", retryable: true });
  });
});

const moonPrinting = { result: { eventtime: 1, status: { print_stats: { state: "printing", filename: "suporte.gcode", print_duration: 600.4, filament_used: 1234.5, info: { current_layer: 12, total_layer: 80 } }, virtual_sdcard: { progress: 0.375 }, extruder: { temperature: 215.2, target: 215 }, heater_bed: { temperature: 60.1, target: 60 } } } };

describe("Moonraker (parse e leitura)", () => {
  it("lê impressão em andamento", () => {
    const s = parseMoonraker(moonPrinting, NOW);
    expect(s).toMatchObject({ connected: true, state: "printing", jobName: "suporte.gcode", progressPercent: 37.5, elapsedSeconds: 600, remainingSeconds: null, nozzleC: 215.2, bedTargetC: 60, layer: { current: 12, total: 80 }, filamentUsedMm: 1234.5 });
    expect(stateSchema.safeParse(s).success).toBe(true);
  });

  it("camada sem total e objetos ausentes ficam null", () => {
    const s = parseMoonraker({ result: { status: { print_stats: { state: "printing", filename: "", info: { current_layer: 3, total_layer: null } } } } }, NOW);
    expect(s).toMatchObject({ layer: { current: 3, total: null }, jobName: null, progressPercent: null, nozzleC: null, bedC: null });
  });

  it.each([["standby", "idle"], ["paused", "paused"], ["complete", "finished"], ["cancelled", "idle"], ["error", "error"], ["inventado", "unknown"]])("estado %s", (raw, expected) => {
    expect(parseMoonraker({ result: { status: { print_stats: { state: raw } } } }, NOW).state).toBe(expected);
  });

  it("resposta sem result.status é erro de formato", () => {
    expect(() => parseMoonraker({ erro: "x" }, NOW)).toThrow(AdapterError);
  });

  it("consulta os objetos certos e envia a chave só se houver", async () => {
    const seen: { url: string; key: string | null }[] = [];
    const f = (async (url: string, init?: RequestInit) => { seen.push({ url, key: new Headers(init?.headers).get("x-api-key") }); return new Response(JSON.stringify(moonPrinting)); }) as unknown as typeof fetch;
    await readMoonraker({ config: { host: "klipper.local:7125" }, fetch: f }, NOW);
    await readMoonraker({ config: { host: "klipper.local:7125", apiKey: "K" }, fetch: f }, NOW);
    expect(seen[0].url).toBe("http://klipper.local:7125/printer/objects/query?print_stats&virtual_sdcard&extruder&heater_bed");
    expect(seen.map((x) => x.key)).toEqual([null, "K"]);
  });
});

describe("normalizeHost e registro", () => {
  it("aceita endereços comuns", () => {
    expect(normalizeHost("192.168.0.50")).toBe("http://192.168.0.50");
    expect(normalizeHost(" octopi.local:5000/ ")).toBe("http://octopi.local:5000");
    expect(normalizeHost("https://meu.host/octoprint/")).toBe("https://meu.host/octoprint");
  });
  it("recusa vazio, outros protocolos e credenciais embutidas", () => {
    for (const bad of ["", "   ", "ftp://x", "javascript:alert(1)", "http://user:pass@x", "http://"]) expect(() => normalizeHost(bad)).toThrow(AdapterError);
  });
  it("Bambu ainda não tem leitor: não finge existir", () => {
    expect(hasReader("octoprint")).toBe(true);
    expect(hasReader("moonraker")).toBe(true);
    expect(hasReader("bambu")).toBe(false);
    expect(() => readerFor("bambu")).toThrow(AdapterError);
  });
});

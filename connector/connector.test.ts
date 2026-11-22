import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { telemetryEnvelopeSchema, type TelemetryEnvelope } from "@/features/live/telemetry";
import { generateConnectorToken } from "@/features/live/token";
import { configPath, loadSettings, saveSettings, settingsSchema } from "./config";
import { Connector } from "./core";

// Teste de integração com servidores HTTP REAIS (locais): uma impressora OctoPrint FALSA (respostas escritas conforme a
// documentação) e um PrintUp FALSO que valida o protocolo. Prova o caminho de rede do conector, não a compatibilidade com
// uma impressora de verdade.

const PRINTER_ID = "5b0f6c0e-7a53-4a9c-9a37-3b1c1d3f6a10";
const OCTO_KEY = "CHAVE-SECRETA-DA-IMPRESSORA";
const { token } = generateConnectorToken();

let octo: Server, cloud: Server;
let octoMode: "printing" | "idle" | "down" = "printing";
let octoFilepos = 500;
let cloudMode: "ok" | "revoked" | "erro" = "ok";
let cloudPrinters: { printerId: string; adapter: string; name: string }[] = [];
let received: { envelope: TelemetryEnvelope; auth: string | undefined; raw: string }[] = [];
let lastSeq = -1;
let octoUrl = "";
let cloudUrl = "";

const readBody = (req: IncomingMessage) => new Promise<string>((res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => res(b)); });
const listen = (s: Server) => new Promise<number>((res) => s.listen(0, "127.0.0.1", () => res((s.address() as AddressInfo).port)));

beforeEach(async () => {
  octoMode = "printing"; octoFilepos = 500; cloudMode = "ok"; received = []; lastSeq = -1;
  cloudPrinters = [{ printerId: PRINTER_ID, adapter: "octoprint", name: "Ender da oficina" }];
  octo = createServer((req, res) => {
    if (octoMode === "down") { res.statusCode = 503; return res.end(); }
    if (req.headers["x-api-key"] !== OCTO_KEY) { res.statusCode = 403; return res.end(); }
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/printer") {
      const printing = octoMode === "printing";
      return res.end(JSON.stringify({ state: { flags: printing ? { operational: true, printing: true } : { operational: true, ready: true } }, temperature: { tool0: { actual: 210, target: 210 }, bed: { actual: 60, target: 60 } } }));
    }
    if (req.url === "/api/job") return res.end(JSON.stringify({ job: { file: { name: "peca.gcode", size: 2000 } }, progress: { filepos: octoFilepos, printTime: 100, printTimeLeft: 300 } }));
    res.statusCode = 404; res.end();
  });
  cloud = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const bearer = req.headers.authorization;
    if (cloudMode === "revoked" || bearer !== `Bearer ${token}`) { res.statusCode = 401; return res.end("{}"); }
    if (req.url === "/api/live/config") return res.end(JSON.stringify({ v: 1, printers: cloudPrinters }));
    if (req.url === "/api/live/ingest" && req.method === "POST") {
      const raw = await readBody(req);
      if (cloudMode === "erro") { res.statusCode = 500; return res.end("{}"); }
      const parsed = telemetryEnvelopeSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) { res.statusCode = 400; return res.end("{}"); }
      received.push({ envelope: parsed.data, auth: bearer, raw });
      const accepted = parsed.data.seq > lastSeq; // mesma regra do banco: só seq maior
      if (accepted) lastSeq = parsed.data.seq;
      return res.end(JSON.stringify({ aceito: accepted }));
    }
    res.statusCode = 404; res.end();
  });
  octoUrl = `http://127.0.0.1:${await listen(octo)}`;
  cloudUrl = `http://127.0.0.1:${await listen(cloud)}`;
});
afterEach(async () => { await Promise.all([octo, cloud].map((s) => new Promise((r) => s.close(r)))); });

function setup(printers: Record<string, { host: string; apiKey: string }> = { [PRINTER_ID]: { host: "", apiKey: OCTO_KEY } }) {
  const logs: string[] = [];
  let now = Date.parse("2026-11-22T12:00:00.000Z");
  const p = Object.fromEntries(Object.entries(printers).map(([k, v]) => [k, { ...v, host: v.host || octoUrl }]));
  const c = new Connector({ serverUrl: cloudUrl, token, printers: p }, { fetch, now: () => now, log: (m) => logs.push(m) });
  return { c, logs, advance: (s: number) => { now += s * 1000; } };
}

describe("conector ↔ PrintUp (HTTP real)", () => {
  it("lê a impressora e envia o estado no formato do protocolo", async () => {
    const { c } = setup();
    await c.tick();
    expect(received).toHaveLength(1);
    expect(received[0].envelope.printerId).toBe(PRINTER_ID);
    expect(received[0].envelope.state).toMatchObject({ connected: true, state: "printing", jobName: "peca.gcode", progressPercent: 25, nozzleC: 210, bedC: 60 });
  });

  it("não reenvia sem mudança, envia quando muda e dá batimento a cada 30 s", async () => {
    const { c, advance } = setup();
    await c.tick(); // 1º envio
    advance(3); await c.tick(); // sem mudança
    expect(received).toHaveLength(1);
    octoFilepos = 1000; advance(3); await c.tick(); // progresso mudou
    expect(received).toHaveLength(2);
    advance(3); await c.tick();
    advance(3); await c.tick();
    expect(received).toHaveLength(2);
    advance(30); await c.tick(); // batimento
    expect(received).toHaveLength(3);
    const seqs = received.map((r) => r.envelope.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it("impressora fora do ar vira 'offline' (sem inventar dados) e a volta é registrada", async () => {
    const { c, logs, advance } = setup();
    await c.tick();
    octoMode = "down"; advance(10); await c.tick();
    expect(received.at(-1)!.envelope.state).toMatchObject({ connected: false, state: "offline", progressPercent: null, nozzleC: null, jobName: null });
    advance(10); await c.tick();
    expect(logs.filter((l) => l.includes("indisponível"))).toHaveLength(1); // registra o problema uma vez só
    octoMode = "printing"; advance(10); await c.tick();
    expect(logs.some((l) => l.includes("restabelecida"))).toBe(true);
    expect(received.at(-1)!.envelope.state.state).toBe("printing");
  });

  it("chave da impressora errada: offline e aviso claro", async () => {
    const { c, logs } = setup({ [PRINTER_ID]: { host: "", apiKey: "errada" } });
    await c.tick();
    expect(received.at(-1)!.envelope.state.state).toBe("offline");
    expect(logs.some((l) => l.includes("Chave de acesso recusada"))).toBe(true);
  });

  it("token revogado: o conector para", async () => {
    const { c, logs } = setup();
    await c.tick();
    cloudMode = "revoked";
    const s2 = setup(); // novo conector com o mesmo token (revogado)
    await s2.c.tick();
    expect(s2.c.stopped).toBe(true);
    expect(s2.logs.some((l) => l.includes("Token recusado"))).toBe(true);
    expect(c.stopped).toBe(false);
    expect(logs.length).toBe(0);
  });

  it("falha ao enviar: tenta de novo no próximo ciclo sem perder a mudança", async () => {
    const { c, advance } = setup();
    cloudMode = "erro"; await c.tick();
    expect(received).toHaveLength(0);
    cloudMode = "ok"; advance(10); await c.tick();
    expect(received).toHaveLength(1);
  });

  it("impressora vinculada no PrintUp mas sem endereço local: avisa e não consulta nada", async () => {
    const { c, logs } = setup({});
    await c.tick();
    expect(received).toHaveLength(0);
    expect(logs.some((l) => l.includes("falta o endereço"))).toBe(true);
  });

  it("impressoras novas entram e as removidas saem após atualizar a lista", async () => {
    const { c, advance } = setup();
    await c.tick();
    cloudPrinters = [];
    advance(61); await c.tick();
    const before = received.length;
    advance(20); await c.tick();
    expect(received.length).toBe(before);
  });

  it("segredos NUNCA saem do computador: nem chave da impressora nem endereço local vão ao PrintUp", async () => {
    const { c, advance } = setup();
    await c.tick(); octoFilepos = 1500; advance(5); await c.tick();
    expect(received.length).toBeGreaterThan(0);
    for (const r of received) {
      expect(r.raw).not.toContain(OCTO_KEY);
      expect(r.raw).not.toContain(octoUrl);
      expect(r.raw).not.toContain("127.0.0.1");
      expect(r.auth).toBe(`Bearer ${token}`);
    }
  });
});

describe("configuração local", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "printup-conector-"));

  it("grava e lê de volta; no Unix só o dono acessa o arquivo", () => {
    const path = join(dir(), "sub", "config.json");
    saveSettings(path, { serverUrl: "https://exemplo.com", token, printers: { [PRINTER_ID]: { host: "192.168.0.5", apiKey: "k" } } });
    expect(loadSettings(path)).toMatchObject({ serverUrl: "https://exemplo.com", token });
    if (process.platform !== "win32") expect(statSync(path).mode & 0o077).toBe(0);
    expect(readFileSync(path, "utf8")).toContain("192.168.0.5");
  });

  it("arquivo inexistente é null; arquivo inválido é erro claro", () => {
    const d = dir();
    expect(loadSettings(join(d, "nao-existe.json"))).toBeNull();
    const bad = join(d, "bad.json");
    saveSettings(bad, { serverUrl: "https://x.com", token, printers: {} });
    // corrompe o token
    writeFileSync(bad, JSON.stringify({ serverUrl: "https://x.com", token: "pul_curto", printers: {} }));
    expect(() => loadSettings(bad)).toThrow(/Configuração inválida/);
  });

  it("só aceita https (http apenas para localhost)", () => {
    const base = { token, printers: {} };
    expect(settingsSchema.safeParse({ ...base, serverUrl: "https://print-up-six.vercel.app" }).success).toBe(true);
    expect(settingsSchema.safeParse({ ...base, serverUrl: "http://localhost:3000" }).success).toBe(true);
    expect(settingsSchema.safeParse({ ...base, serverUrl: "http://exemplo.com" }).success).toBe(false);
    expect(settingsSchema.safeParse({ ...base, serverUrl: "ftp://x" }).success).toBe(false);
  });

  it("caminho padrão por sistema", () => {
    expect(configPath({ APPDATA: "C:\\Users\\Ana\\AppData\\Roaming" }, "win32")).toContain("PrintUpConector");
    expect(configPath({ XDG_CONFIG_HOME: "/x" }, "linux")).toBe("/x/printup-conector/config.json");
    expect(configPath({ PRINTUP_CONNECTOR_CONFIG: "/tmp/c.json" }, "linux")).toBe("/tmp/c.json");
  });
});

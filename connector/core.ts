import { readerFor } from "@/features/live/adapters/registry";
import { AdapterError } from "@/features/live/adapters/types";
import { offlineState, shouldWrite, significantKey, type TelemetryEnvelope } from "@/features/live/telemetry";
import { CONNECTOR_VERSION } from "./version";
import type { Settings } from "./config";

export type CloudPrinter = { printerId: string; adapter: string; name: string };
export type Deps = { fetch: typeof fetch; now: () => number; log: (message: string) => void };

type ConfigResult = { ok: true; printers: CloudPrinter[] } | { ok: false; fatal: boolean; reason: string };
type SendResult = "ok" | "retry" | "fatal";

const headers = (token: string) => ({ Authorization: `Bearer ${token}`, "User-Agent": `printup-conector/${CONNECTOR_VERSION}` });

/** Conversa com o PrintUp. Só conexões de SAÍDA (HTTPS). */
export class Cloud {
  constructor(private s: Pick<Settings, "serverUrl" | "token">, private d: Deps) {}

  async config(): Promise<ConfigResult> {
    try {
      const res = await this.d.fetch(`${this.s.serverUrl.replace(/\/$/, "")}/api/live/config`, { headers: headers(this.s.token), signal: AbortSignal.timeout(15_000) });
      if (res.status === 401) return { ok: false, fatal: true, reason: "Token recusado: o conector foi revogado ou o token está errado. Crie um novo em PrintUp → Live." };
      if (res.status === 403) return { ok: false, fatal: false, reason: "Seu plano não inclui o PrintUp Live (ou a assinatura está inativa)." };
      if (!res.ok) return { ok: false, fatal: false, reason: `O PrintUp respondeu com erro (${res.status}).` };
      const body = (await res.json()) as { printers?: CloudPrinter[] };
      return { ok: true, printers: Array.isArray(body.printers) ? body.printers : [] };
    } catch {
      return { ok: false, fatal: false, reason: "Sem conexão com o PrintUp (internet?)." };
    }
  }

  async send(envelope: TelemetryEnvelope): Promise<SendResult> {
    try {
      const res = await this.d.fetch(`${this.s.serverUrl.replace(/\/$/, "")}/api/live/ingest`, {
        method: "POST", headers: { ...headers(this.s.token), "Content-Type": "application/json" }, body: JSON.stringify(envelope), signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 401) return "fatal";
      if (res.ok) return "ok";
      return "retry";
    } catch {
      return "retry";
    }
  }
}

/** Lê uma impressora na rede local e envia só o que mudou (ou o batimento periódico). */
export class PrinterPoller {
  private lastKey: string | null = null;
  private lastWrite: number | null = null;
  private seq = 0;
  private lastProblem: string | null = null;
  dueAt = 0;

  constructor(readonly printer: CloudPrinter, private local: { host: string; apiKey?: string }, private cloud: Cloud, private d: Deps) {}

  /** Retorna "parar" se o PrintUp recusou o token (não adianta continuar). */
  async pollOnce(): Promise<"enviado" | "sem_mudanca" | "falha_envio" | "parar"> {
    const now = this.d.now();
    let state;
    try {
      state = await readerFor(this.printer.adapter)({ config: { host: this.local.host, apiKey: this.local.apiKey ?? "" }, fetch: this.d.fetch }, now);
      this.problem(null);
    } catch (e) {
      this.problem(e instanceof AdapterError ? `${this.printer.name}: ${e.message}` : `${this.printer.name}: falha ao ler a impressora.`);
      state = offlineState(now);
    }
    this.dueAt = now + (state.state === "printing" || state.state === "paused" ? 3_000 : 10_000);

    const key = significantKey(state);
    if (!shouldWrite({ changed: key !== this.lastKey, lastWriteMs: this.lastWrite, nowMs: now })) return "sem_mudanca";
    // seq cresce sempre, inclusive entre reinícios do programa (relógio em ms): o servidor ignora o que for repetido/antigo.
    this.seq = Math.max(this.seq + 1, now);
    const r = await this.cloud.send({ v: 1, printerId: this.printer.printerId, seq: this.seq, state });
    if (r === "fatal") return "parar";
    if (r === "retry") { this.problem(`${this.printer.name}: não consegui enviar ao PrintUp; tentando de novo.`); return "falha_envio"; }
    this.lastKey = key;
    this.lastWrite = now;
    return "enviado";
  }

  private problem(msg: string | null) {
    if (msg !== this.lastProblem) {
      if (msg) this.d.log(msg); else if (this.lastProblem) this.d.log(`${this.printer.name}: comunicação restabelecida.`);
      this.lastProblem = msg;
    }
  }
}

/** Orquestra: atualiza a lista de impressoras do PrintUp e dispara as leituras no tempo certo. */
export class Connector {
  private pollers = new Map<string, PrinterPoller>();
  private cloud: Cloud;
  private nextConfigAt = 0;
  private notConfigured = new Set<string>();
  private lastConfigProblem: string | null = null;
  stopped = false;

  constructor(private s: Settings, private d: Deps) { this.cloud = new Cloud(s, d); }

  async tick(): Promise<void> {
    const now = this.d.now();
    if (now >= this.nextConfigAt) await this.refreshConfig(now);
    const due = [...this.pollers.values()].filter((p) => p.dueAt <= now);
    // `dueAt` avança já aqui para que uma leitura lenta não seja disparada duas vezes.
    due.forEach((p) => { p.dueAt = now + 60_000; });
    const results = await Promise.all(due.map((p) => p.pollOnce()));
    if (results.includes("parar")) { this.stopped = true; this.d.log("O PrintUp recusou o token do conector. Crie um novo em PrintUp → Live e rode \"setup\" de novo."); }
  }

  private async refreshConfig(now: number) {
    const cfg = await this.cloud.config();
    if (!cfg.ok) {
      this.nextConfigAt = now + 60_000;
      if (cfg.reason !== this.lastConfigProblem) this.d.log(cfg.reason);
      this.lastConfigProblem = cfg.reason;
      if (cfg.fatal) this.stopped = true;
      return;
    }
    if (this.lastConfigProblem) this.d.log("Conexão com o PrintUp restabelecida.");
    this.lastConfigProblem = null;
    this.nextConfigAt = now + 60_000;
    const wanted = new Set(cfg.printers.map((p) => p.printerId));
    for (const id of [...this.pollers.keys()]) if (!wanted.has(id)) { this.pollers.delete(id); this.d.log("Uma impressora deixou de ser monitorada."); }
    for (const p of cfg.printers) {
      const local = this.s.printers[p.printerId];
      if (!local) {
        if (!this.notConfigured.has(p.printerId)) { this.notConfigured.add(p.printerId); this.d.log(`"${p.name}" está vinculada no PrintUp, mas falta o endereço dela aqui. Rode "setup" para configurar.`); }
        continue;
      }
      this.notConfigured.delete(p.printerId);
      const existing = this.pollers.get(p.printerId);
      if (!existing || existing.printer.adapter !== p.adapter) this.pollers.set(p.printerId, new PrinterPoller(p, local, this.cloud, this.d));
    }
  }
}

import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateConnectorToken, hashToken } from "@/features/live/token";

const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

import { GET as getConfig } from "./config/route";
import { POST as postIngest } from "./ingest/route";

const PID = "5b0f6c0e-7a53-4a9c-9a37-3b1c1d3f6a10";
const { token } = generateConnectorToken();
const state = { connected: true, state: "printing", jobName: "a.gcode", progressPercent: 10, elapsedSeconds: 5, remainingSeconds: null, nozzleC: 200, nozzleTargetC: 210, bedC: 60, bedTargetC: 60, layer: null, filamentUsedMm: null, observedAt: new Date().toISOString() };
const body = (o: unknown) => JSON.stringify(o);
const req = (b: string, auth: string | null = `Bearer ${token}`) => new Request("http://x/api/live/ingest", { method: "POST", body: b, headers: auth ? { authorization: auth } : {} });

beforeEach(() => { rpc.mockReset(); });

describe("POST /api/live/ingest", () => {
  it("sem token ou com token mal formado: 401 e nem toca no banco", async () => {
    for (const auth of [null, "Bearer abc", `Basic ${token}`, token]) {
      const res = await postIngest(req(body({ v: 1, printerId: PID, seq: 1, state }), auth));
      expect(res.status).toBe(401);
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("corpo inválido: 400; grande demais: 413; JSON quebrado: 400", async () => {
    expect((await postIngest(req(body({ v: 1, printerId: PID, seq: 1, state: { ...state, progressPercent: 999 } })))).status).toBe(400);
    expect((await postIngest(req("{nao json"))).status).toBe(400);
    expect((await postIngest(req(" ".repeat(9000)))).status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("envio válido: chama o banco com o HASH (nunca o token) e devolve aceito", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    const res = await postIngest(req(body({ v: 1, printerId: PID, seq: 42, state })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aceito: true });
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe("live_ingest");
    expect(args).toMatchObject({ p_token_hash: hashToken(token), p_printer: PID, p_seq: 42 });
    expect(JSON.stringify(args)).not.toContain(token);
  });

  it("seq repetido: 200 com aceito=false", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    const res = await postIngest(req(body({ v: 1, printerId: PID, seq: 1, state })));
    expect(await res.json()).toEqual({ aceito: false });
  });

  it.each([["28000", 401], ["P0001", 403], ["42501", 403], ["22023", 400], ["XX000", 500]])("erro %s do banco vira HTTP %i sem vazar detalhes", async (code, status) => {
    rpc.mockResolvedValue({ data: null, error: { code, message: "detalhe interno secreto" } });
    const res = await postIngest(req(body({ v: 1, printerId: PID, seq: 1, state })));
    expect(res.status).toBe(status);
    expect(await res.text()).not.toContain("secreto");
  });

  it("sem configuração do servidor: 503", async () => {
    rpc.mockRejectedValue(new Error("Chave de servidor do Supabase não configurada."));
    expect((await postIngest(req(body({ v: 1, printerId: PID, seq: 1, state })))).status).toBe(503);
  });
});

describe("GET /api/live/config", () => {
  const get = (auth: string | null = `Bearer ${token}`) => new Request("http://x/api/live/config", { headers: auth ? { authorization: auth } : {} });

  it("sem token: 401", async () => {
    expect((await getConfig(get(null))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("lista só id, tipo e nome (nenhum endereço ou chave)", async () => {
    rpc.mockResolvedValue({ data: [{ printer_id: PID, adapter: "octoprint", name: "Ender" }], error: null });
    const res = await getConfig(get());
    expect(await res.json()).toEqual({ v: 1, printers: [{ printerId: PID, adapter: "octoprint", name: "Ender" }] });
    expect(rpc.mock.calls[0][1]).toEqual({ p_token_hash: hashToken(token) });
  });

  it("token revogado: 401", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "28000", message: "x" } });
    expect((await getConfig(get())).status).toBe(401);
  });
});

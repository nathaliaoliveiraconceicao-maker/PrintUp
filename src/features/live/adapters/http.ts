import { AdapterError, type AdapterContext } from "./types";

/** Endereço digitado pelo usuário ("192.168.0.50", "octopi.local:5000", "http://…"). Só http/https; sem credenciais embutidas. */
export function normalizeHost(input: string | undefined): string {
  const raw = (input ?? "").trim();
  if (!raw) throw new AdapterError("Informe o endereço da impressora.", "formato");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw)) throw new AdapterError("Use um endereço http:// ou https://.", "formato");
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  let u: URL;
  try { u = new URL(withScheme); } catch { throw new AdapterError("Endereço da impressora inválido.", "formato"); }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) throw new AdapterError("Endereço da impressora inválido.", "formato");
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 8_000;

/** GET com tempo limite e tamanho máximo. Erros viram `AdapterError` (credencial, rede, indisponível, formato). */
export async function getJson(ctx: AdapterContext, url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown }> {
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
  let res: Response;
  try {
    res = await ctx.fetch(url, { headers: { Accept: "application/json", ...headers }, signal, redirect: "error" });
  } catch {
    throw new AdapterError("Sem resposta da impressora.", "rede", true);
  }
  if (res.status === 401 || res.status === 403) throw new AdapterError("Chave de acesso recusada pela impressora.", "credencial");
  if (!res.ok) return { status: res.status, body: null };
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new AdapterError("Resposta grande demais.", "formato");
  try { return { status: res.status, body: JSON.parse(text) as unknown }; } catch { throw new AdapterError("Resposta inesperada da impressora.", "formato"); }
}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

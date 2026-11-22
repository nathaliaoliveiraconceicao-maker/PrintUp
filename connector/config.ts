import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { TOKEN_RE } from "@/features/live/token";

/**
 * Configuração local do conector. Fica SÓ neste computador (token do conector, endereços e chaves das impressoras):
 * nada disso é enviado ao PrintUp além do token, usado para identificar o conector.
 */
export const settingsSchema = z.object({
  serverUrl: z.string().refine((u) => {
    try { const x = new URL(u); return x.protocol === "https:" || (x.protocol === "http:" && ["localhost", "127.0.0.1"].includes(x.hostname)); } catch { return false; }
  }, "O endereço do PrintUp deve começar com https://"),
  token: z.string().regex(TOKEN_RE, "Token inválido."),
  printers: z.record(z.uuid(), z.object({ host: z.string().min(1).max(200), apiKey: z.string().max(200).optional() })).default({}),
});
export type Settings = z.infer<typeof settingsSchema>;

export function configPath(env: Record<string, string | undefined> = process.env, platform: string = process.platform): string {
  if (env.PRINTUP_CONNECTOR_CONFIG) return env.PRINTUP_CONNECTOR_CONFIG;
  if (platform === "win32") return join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "PrintUpConector", "config.json");
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "printup-conector", "config.json");
}

export function loadSettings(path: string): Settings | null {
  let raw: string;
  try { raw = readFileSync(path, "utf8"); } catch { return null; }
  const parsed = settingsSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`Configuração inválida em ${path}: ${parsed.error.issues[0]?.message ?? "formato"}. Rode "setup" de novo.`);
  return parsed.data;
}

export function saveSettings(path: string, s: Settings): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(s, null, 2), { encoding: "utf8", mode: 0o600 });
}

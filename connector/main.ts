import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { hasReader, readerFor } from "@/features/live/adapters/registry";
import { AdapterError } from "@/features/live/adapters/types";
import { TOKEN_RE } from "@/features/live/token";
import { Cloud, Connector, type Deps } from "./core";
import { configPath, loadSettings, saveSettings, settingsSchema, type Settings } from "./config";
import { CONNECTOR_VERSION } from "./version";

const DEFAULT_SERVER = "https://print-up-six.vercel.app";
const stamp = () => new Date().toLocaleTimeString("pt-BR");
const deps: Deps = { fetch, now: () => Date.now(), log: (m) => console.log(`[${stamp()}] ${m}`) };

const HELP = `PrintUp Conector ${CONNECTOR_VERSION}

Uso:
  setup     configura o conector (token e endereço de cada impressora)
  run       monitora as impressoras e envia o estado ao PrintUp (padrão)
  status    mostra a configuração (sem exibir chaves)

Este programa só faz conexões de SAÍDA para o PrintUp. Nenhuma porta é aberta e as chaves das
impressoras ficam somente neste computador.`;

async function setup(path: string) {
  const rl = createInterface({ input: stdin, output: stdout });
  const ask = async (q: string, def = "") => ((await rl.question(def ? `${q} [${def}]: ` : `${q}: `)).trim() || def);
  try {
    const existing = loadSettings(path);
    console.log("\n== Configuração do PrintUp Conector ==\n");
    const serverUrl = await ask("Endereço do PrintUp", existing?.serverUrl ?? DEFAULT_SERVER);
    console.log("O token foi mostrado uma única vez ao criar o conector em PrintUp → Live. Ele começa com pul_.");
    let token = await ask("Token do conector", existing?.token ?? "");
    while (!TOKEN_RE.test(token)) token = await ask("Token inválido, cole novamente");

    const base: Settings = settingsSchema.parse({ serverUrl, token, printers: existing?.printers ?? {} });
    const cfg = await new Cloud(base, deps).config();
    if (!cfg.ok) { console.log(`\nNão deu certo: ${cfg.reason}`); return; }
    console.log(`\nConectado. ${cfg.printers.length} impressora(s) vinculada(s) a este conector.`);
    if (cfg.printers.length === 0) console.log("Vincule uma impressora em PrintUp → Live e rode o setup de novo.");

    const printers = { ...base.printers };
    for (const p of cfg.printers) {
      if (!hasReader(p.adapter)) { console.log(`\n"${p.name}" (${p.adapter}): este tipo ainda não é suportado pelo conector. Ignorada.`); continue; }
      console.log(`\n-- ${p.name} (${p.adapter === "octoprint" ? "OctoPrint" : "Klipper/Moonraker"}) --`);
      const cur = printers[p.printerId];
      const host = await ask("Endereço dela na sua rede (ex.: 192.168.0.50 ou octopi.local)", cur?.host ?? "");
      const apiKey = await ask(p.adapter === "octoprint" ? "Chave de API do OctoPrint" : "Chave de API (deixe vazio se não usa)", cur?.apiKey ?? "");
      try {
        const s = await readerFor(p.adapter)({ config: { host, apiKey }, fetch });
        console.log(`Leitura OK: estado "${s.state}"${s.progressPercent !== null ? `, ${s.progressPercent}%` : ""}.`);
      } catch (e) {
        console.log(`Não consegui ler agora: ${e instanceof AdapterError ? e.message : "erro desconhecido"}. Salvando mesmo assim; confira o endereço/chave.`);
      }
      printers[p.printerId] = apiKey ? { host, apiKey } : { host };
    }
    saveSettings(path, { ...base, printers });
    console.log(`\nConfiguração salva em ${path}\nPronto! Agora rode o programa normalmente (comando "run").`);
  } finally {
    rl.close();
  }
}

async function run(path: string) {
  const s = loadSettings(path);
  if (!s) { console.log("Ainda não configurado. Vamos configurar agora.\n"); await setup(path); return run2(path); }
  return runLoop(s);
}
async function run2(path: string) { const s = loadSettings(path); if (s) await runLoop(s); }

async function runLoop(s: Settings) {
  deps.log(`PrintUp Conector ${CONNECTOR_VERSION} iniciado. Monitorando para ${s.serverUrl}. Ctrl+C para sair.`);
  const c = new Connector(s, deps);
  let quit = false;
  process.on("SIGINT", () => { quit = true; });
  process.on("SIGTERM", () => { quit = true; });
  while (!quit && !c.stopped) {
    await c.tick();
    await new Promise((r) => setTimeout(r, 1000));
  }
  deps.log("Conector encerrado.");
  if (c.stopped) process.exitCode = 2;
}

function status(path: string) {
  const s = loadSettings(path);
  if (!s) return console.log(`Sem configuração em ${path}.`);
  console.log(`Servidor: ${s.serverUrl}\nToken: ${s.token.slice(0, 8)}…\nImpressoras configuradas: ${Object.keys(s.printers).length}\nArquivo: ${path}`);
}

async function main() {
  if (Number(process.versions.node.split(".")[0]) < 20) { console.log(`Este programa precisa do Node.js 20 ou mais novo (você tem ${process.versions.node}). Instale o LTS em https://nodejs.org`); process.exitCode = 1; return; }
  const cmd = process.argv[2] ?? "run";
  const path = configPath();
  if (cmd === "--help" || cmd === "-h" || cmd === "help") return console.log(HELP);
  if (cmd === "--version") return console.log(CONNECTOR_VERSION);
  if (cmd === "setup") return setup(path);
  if (cmd === "status") return status(path);
  if (cmd === "run") return run(path);
  console.log(HELP);
  process.exitCode = 1;
}

main().catch((e: unknown) => { console.error(`Erro: ${e instanceof Error ? e.message : "desconhecido"}`); process.exitCode = 1; });

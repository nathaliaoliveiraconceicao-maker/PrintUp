import Link from "next/link";
import { Download, Radio } from "lucide-react";
import { Meter } from "@/components/ui/meter";
import { Button } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { loadEntitlements } from "@/features/billing/server";
import { AutoRefresh, ConnectorForm, LinkForm, RefreshNote, RevokeButton, UnlinkButton } from "@/features/live/live-forms";
import type { ConnectorRow, LivePrinterRow, LiveStateRow } from "@/features/live/schema";
import { ADAPTER_LABEL, buildPrinterView } from "@/features/live/view";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";

export const metadata = { title: "PrintUp Live" };
export const dynamic = "force-dynamic";

// Relógio lido fora da renderização para manter o componente puro.
async function serverNow() { return Date.now(); }

const DOT = { conectada: "bg-ok", instavel: "bg-accent", sem_sinal: "bg-danger" } as const;
const DOT_LABEL = { conectada: "Conectada", instavel: "Conexão instável", sem_sinal: "Sem sinal" } as const;

export default async function LivePage() {
  const nowMs = await serverNow();
  const supabase = await createClient();
  const ent = await loadEntitlements(supabase);
  const allowed = ent?.active === true && ent.features?.live === true;
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://print-up-six.vercel.app").replace(/\/$/, "");

  if (!allowed) {
    return (
      <>
        <PageHeader title="PrintUp Live" description="Acompanhe suas impressões pelo celular ou computador." />
        <Card data-testid="live-bloqueado"><p className="text-sm">O PrintUp Live não está incluído no seu plano atual.</p><Button asChild className="mt-3"><Link href="/assinatura">Ver planos</Link></Button></Card>
      </>
    );
  }

  const [{ data: cs }, { data: ls }, { data: st }, { data: ps }] = await Promise.all([
    supabase.from("live_connectors").select("id, name, token_prefix, last_seen_at, revoked_at, created_at").order("created_at"),
    supabase.from("live_printers").select("printer_id, connector_id, adapter"),
    supabase.from("live_state").select("printer_id, state, observed_at"),
    supabase.from("printers").select("id, name").order("name"),
  ]);
  const connectors = ((cs ?? []) as ConnectorRow[]);
  const active = connectors.filter((c) => !c.revoked_at);
  const links = (ls ?? []) as LivePrinterRow[];
  const states = new Map(((st ?? []) as LiveStateRow[]).map((s) => [s.printer_id, s]));
  const printers = (ps ?? []) as { id: string; name: string }[];
  const nameOf = new Map(printers.map((p) => [p.id, p.name]));
  const unlinked = printers.filter((p) => !links.some((l) => l.printer_id === p.id));

  return (
    <>
      <AutoRefresh seconds={10} />
      <PageHeader title="PrintUp Live" description="Acompanhe suas impressões pelo celular ou computador." />

      <section className="mb-6" aria-label="Impressoras monitoradas">
        {links.length === 0 ? (
          <Card className="text-sm text-muted" data-testid="live-vazio">Nenhuma impressora monitorada ainda. Siga os 3 passos abaixo para começar.</Card>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2" data-testid="live-impressoras">
            {links.map((l) => {
              const v = buildPrinterView(states.get(l.printer_id) ?? null, nowMs);
              const name = nameOf.get(l.printer_id) ?? "Impressora";
              return (
                <li key={l.printer_id}>
                  <Card className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="truncate text-lg font-semibold">{name}</h2>
                        <p className="text-xs text-muted">{ADAPTER_LABEL[l.adapter] ?? l.adapter}</p>
                      </div>
                      <span className="flex items-center gap-2 text-sm" data-testid="live-conexao"><span className={cn("size-2.5 rounded-full", DOT[v.indicator])} aria-hidden />{DOT_LABEL[v.indicator]}</span>
                    </div>
                    <p className={cn("text-2xl font-bold", v.stale && "text-muted")} data-testid="live-estado">{v.stateLabel}</p>
                    {v.stale && v.lastReading !== "sem leitura" && <p className="text-xs text-muted">Dados antigos: última leitura {v.lastReading}.</p>}
                    {v.jobName && <p className="truncate text-sm">Projeto: <strong>{v.jobName}</strong></p>}
                    {v.progressPercent !== null && (
                      <div className="space-y-1">
                        <div className="flex justify-between text-sm"><span>Progresso</span><span className="num font-semibold">{v.progressPercent.toFixed(1).replace(".", ",")}%</span></div>
                        <Meter value={v.progressPercent} max={100} tone={v.stale ? "warn" : "ok"} label="Progresso da impressão" />
                      </div>
                    )}
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                      <div><dt className="text-xs text-muted">Decorrido</dt><dd className="num">{v.elapsed}</dd></div>
                      <div><dt className="text-xs text-muted">Restante{v.remainingIsEstimate ? " (estimativa PrintUp)" : ""}</dt><dd className="num">{v.remaining}</dd></div>
                      <div><dt className="text-xs text-muted">Bico</dt><dd className="num">{v.nozzle}</dd></div>
                      <div><dt className="text-xs text-muted">Mesa</dt><dd className="num">{v.bed}</dd></div>
                      <div><dt className="text-xs text-muted">Camada</dt><dd className="num">{v.layer}</dd></div>
                    </dl>
                    <div className="flex justify-end"><UnlinkButton printerId={l.printer_id} name={name} /></div>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
        <div className="mt-2"><RefreshNote /></div>
      </section>

      <div className="space-y-6">
        <Card className="space-y-3">
          <h2 className="flex items-center gap-2 font-semibold"><Radio size={18} className="text-accent-strong" />1. Instale o programa no computador que fica na mesma rede da impressora</h2>
          <p className="text-sm text-muted">O PrintUp Conector lê a impressora na sua rede e envia o estado ao PrintUp. Ele só faz conexões de saída: nenhuma porta é aberta e a chave da impressora fica só nesse computador. Funciona em qualquer computador e rede com internet.</p>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="secondary" size="sm"><a href="/conector/iniciar.bat" download><Download size={16} />iniciar.bat (Windows)</a></Button>
            <Button asChild variant="secondary" size="sm"><a href="/conector/printup-conector.mjs" download><Download size={16} />printup-conector.mjs</a></Button>
            <Button asChild variant="ghost" size="sm"><a href="/conector/LEIA-ME.txt" target="_blank" rel="noreferrer">Instruções</a></Button>
          </div>
          <p className="text-xs text-muted">Precisa do Node.js 22 ou mais novo instalado (nodejs.org). Salve os dois arquivos na mesma pasta e dê dois cliques em iniciar.bat.</p>
        </Card>

        <Card className="space-y-3" data-testid="live-conectores">
          <h2 className="font-semibold">2. Crie um conector (um por computador)</h2>
          <ConnectorForm serverUrl={siteUrl} />
          {connectors.length > 0 && (
            <ul className="divide-y divide-line">
              {connectors.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="min-w-0"><strong>{c.name}</strong> <span className="num text-xs text-muted">{c.token_prefix}…</span>
                    <span className="block text-xs text-muted">{c.revoked_at ? "Revogado" : c.last_seen_at ? `Último contato: ${new Date(c.last_seen_at).toLocaleString("pt-BR")}` : "Ainda não conectou"}</span></span>
                  {!c.revoked_at && <RevokeButton id={c.id} name={c.name} />}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="space-y-3">
          <h2 className="font-semibold">3. Vincule suas impressoras</h2>
          <p className="text-sm text-muted">Depois de vincular, rode o programa e use o comando <code className="num">setup</code> (o iniciar.bat faz isso na primeira vez) para informar o endereço de cada impressora na sua rede.</p>
          <LinkForm printers={unlinked.map((p) => ({ id: p.id, label: p.name }))} connectors={active.map((c) => ({ id: c.id, label: c.name }))} />
          <p className="text-xs text-muted">Compatibilidade: OctoPrint e Klipper (Moonraker) já têm leitura. Bambu Lab ainda não. Nenhuma marca foi testada em equipamento real; se algo não funcionar na sua impressora, avise para ajustarmos. Comandos remotos (pausar/cancelar) não estão disponíveis.</p>
        </Card>
      </div>
    </>
  );
}

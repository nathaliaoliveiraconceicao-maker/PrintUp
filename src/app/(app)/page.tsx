import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, Calculator, FilePlus2, FileUp, Layers, PackagePlus, Printer, RefreshCw } from "lucide-react";
import { Card, PageHeader } from "@/components/ui/card";
import { needsAttention, STATE_ACCESS, STATE_LABEL, type EntitlementRow } from "@/lib/billing/state";
import { quoteMetrics, type QuoteForMetrics } from "@/features/dashboard/metrics";
import { summarizeOrders } from "@/features/orders/financials";
import { loadOrders } from "@/features/orders/server";
import { isOrderOverdue } from "@/features/orders/status";
import { todayBR } from "@/features/quotes/status";
import { SPOOL_COLUMNS, type SpoolRow } from "@/features/stock/schema";
import { stockByFilament } from "@/features/stock/summary";
import type { FilamentRow } from "@/features/filaments/schema";
import { GettingStarted } from "@/features/onboarding/getting-started";
import { loadStaleness } from "@/features/products/queries";
import type { CatalogProduct } from "@/features/products/catalog-schema";
import type { PricingRow } from "@/features/products/schema";
import { settingsOrDefault, type SettingsRow } from "@/features/settings/schema";
import { createClient } from "@/lib/supabase/server";
import { daysUntil, formatBRL, formatDateTime, formatPercent } from "@/lib/utils";

export const metadata = { title: "Painel" };

type Entitlement = EntitlementRow;
type Latest = Pick<PricingRow, "product_id" | "unit_price" | "unit_profit" | "margin_percent">;
type Recent = Pick<PricingRow, "id" | "product_id" | "unit_price" | "margin_percent" | "created_at">;


export default async function DashboardPage() {
  const supabase = await createClient();
  const [printers, filaments, products, latestRes, recentRes, settingsRes, ent, sub, profile, quotesRes] = await Promise.all([
    supabase.from("printers").select("id", { count: "exact", head: true }),
    supabase.from("filaments").select("id", { count: "exact", head: true }),
    supabase.from("products").select("id, name, pricing_id, production_cost, sale_price, printer_id, filament_id, archived_at"),
    supabase.from("latest_pricings").select("product_id, unit_price, unit_profit, margin_percent"),
    supabase.from("pricings").select("id, product_id, unit_price, margin_percent, created_at").order("created_at", { ascending: false }).limit(5),
    supabase.from("cost_settings").select("*").maybeSingle(),
    supabase.rpc("current_entitlements"),
    supabase.from("subscriptions").select("status, trial_ends_at, plan:plans(name)").in("status", ["trialing", "active", "past_due"]).maybeSingle(),
    supabase.from("profiles").select("full_name, business_name, onboarding_done_at").maybeSingle(),
    supabase.from("quotes").select("status, total, internal_cost_total").limit(1000),
  ]);

  // Primeiro acesso: leva ao assistente de configuração (ele pode ser pulado e não volta a aparecer).
  if (profile.data && !profile.data.onboarding_done_at) redirect("/boas-vindas");

  const s = settingsOrDefault(settingsRes.data as Partial<SettingsRow> | null);
  const latest = (latestRes.data ?? []) as Latest[];
  const recent = (recentRes.data ?? []) as Recent[];
  const productRows = (products.data ?? []) as (Pick<CatalogProduct, "id" | "name" | "pricing_id" | "production_cost" | "sale_price" | "printer_id" | "filament_id" | "archived_at">)[];
  const activeProducts = productRows.filter((p) => !p.archived_at);
  const names = new Map(productRows.map((p) => [p.id, p.name]));
  const qm = quoteMetrics((quotesRes.data ?? []) as QuoteForMetrics[]);
  const staleCount = [...(await loadStaleness(supabase, activeProducts)).values()].filter((x) => x.stale).length;

  // Pedidos, produção e estoque: tudo vem do banco; nada é estimado "de enfeite".
  const [ordersData, movRes, spoolsRes, filRes] = await Promise.all([
    loadOrders(supabase),
    supabase.from("stock_movements").select("delta_remaining").in("kind", ["consumo", "falha"]).limit(10000),
    supabase.from("filament_spools").select(SPOOL_COLUMNS),
    supabase.from("filaments").select("*").eq("is_active", true),
  ]);
  const today = todayBR();
  const om = summarizeOrders(ordersData.orders.map((o) => ({ status: o.status, total: o.total, fin: ordersData.fin.get(o.id)! })));
  const ordersOpen = ordersData.orders.filter((o) => ["novo", "aguardando_pagamento", "em_producao", "pronto"].includes(o.status)).length;
  const ordersInProd = ordersData.orders.filter((o) => o.status === "em_producao").length;
  const ordersLate = ordersData.orders.filter((o) => isOrderOverdue(o.status, o.due_date, today)).length;
  const ordersDone = ordersData.orders.filter((o) => o.status === "entregue").length;
  const consumedG = ((movRes.data ?? []) as { delta_remaining: number }[]).reduce((a, m) => a - m.delta_remaining, 0);
  const lowStock = stockByFilament(
    ((filRes.data ?? []) as FilamentRow[]).map((f) => ({ id: f.id, name: f.name, material: f.material, color: f.color, min_stock_g: f.min_stock_g ?? 250 })),
    (spoolsRes.data ?? []) as SpoolRow[],
  ).filter((x) => x.spools > 0 && x.low);
  const belowTarget = latest.filter((l) => l.margin_percent < s.margin_percent - 1).length;

  const entitlement = (ent.data as Entitlement[] | null)?.[0];
  const trialEnds = sub.data?.status === "trialing" && sub.data.trial_ends_at ? new Date(sub.data.trial_ends_at) : null;
  const daysLeft = trialEnds ? daysUntil(trialEnds) : null;
  const firstName = profile.data?.full_name?.split(" ")[0];

  return (
    <>
      <PageHeader
        title={firstName ? `Olá, ${firstName}` : "Painel"}
        description={profile.data?.business_name ? `${profile.data.business_name} · resumo do seu negócio` : "Resumo do seu negócio"}
      />

      <GettingStarted
        printers={printers.count ?? 0}
        filaments={filaments.count ?? 0}
        hasSettings={Boolean(settingsRes.data)}
        pricings={latest.length}
      />

      <Link
        href="/calculadora"
        className="group relative mb-8 flex items-center justify-between overflow-hidden rounded-3xl bg-dark p-6 text-on-dark transition hover:-translate-y-0.5 hover:shadow-xl hover:shadow-black/20 sm:p-8"
      >
        <div>
          <p className="text-sm opacity-70">Comece por aqui</p>
          <p className="mt-1 text-2xl font-bold tracking-tight">Nova precificação</p>
          <p className="mt-1 text-sm opacity-70">Descubra o preço certo de uma peça em menos de um minuto.</p>
        </div>
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent">
          <Calculator />
        </span>
      </Link>

      <section aria-labelledby="h-orcado" className="mb-8" data-testid="indicadores">
        <SectionTitle id="h-orcado">Seu catálogo e seus orçamentos</SectionTitle>
        <p className="mb-3 text-sm text-muted">
          Valores <strong>orçados</strong>: o PrintUp ainda não registra vendas ou pagamentos, então aprovado não significa recebido.
        </p>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <Kpi label="Produtos cadastrados" value={String(activeProducts.length)} href="/produtos" />
          <Kpi label="Orçamentos criados" value={String(qm.created)} href="/orcamentos" detail={qm.created > 0 ? `${qm.awaiting} aguardando · ${qm.drafts} rascunho${qm.drafts === 1 ? "" : "s"}` : undefined} />
          <Kpi label="Orçamentos aprovados" value={String(qm.approved)} href="/orcamentos?status=aprovado" />
          <Kpi featured label="Valor aprovado (orçado)" value={formatBRL(qm.approvedTotal)} href="/orcamentos?status=aprovado" tone={qm.approved > 0 ? "ok" : undefined} />
          <Kpi
            featured
            label="Lucro estimado dos aprovados"
            value={qm.estimatedProfit === null ? "—" : formatBRL(qm.estimatedProfit)}
            tone={qm.estimatedProfit !== null ? "ok" : undefined}
            detail={
              qm.estimatedProfit === null
                ? qm.approved > 0 ? "Sem custo de produção nos aprovados" : "Aparece quando houver aprovados"
                : `Aprovado − custo de produção${qm.approvedWithoutCost > 0 ? ` · ${qm.approvedWithoutCost} sem custo ficou de fora` : ""}`
            }
          />
        </div>
        {qm.created === 0 && (
          <Card className="mt-3 text-sm text-muted">
            <p className="font-medium text-ink">Nenhum orçamento ainda.</p>
            <p className="mt-1">Salve um preço como produto e <Link href="/orcamentos/novo" className="font-medium text-accent-strong underline">crie seu primeiro orçamento</Link> em PDF.</p>
          </Card>
        )}
        {(belowTarget > 0 || staleCount > 0) && (
          <div className="mt-3 space-y-2">
            {belowTarget > 0 && (
              <p className="rounded-xl bg-accent-soft px-3 py-2 text-sm text-warn">
                {belowTarget} produto{belowTarget > 1 ? "s estão" : " está"} abaixo da sua margem padrão de {formatPercent(s.margin_percent)}.{" "}
                <Link href="/produtos" className="font-medium underline">Ver produtos</Link>
              </p>
            )}
            {staleCount > 0 && (
              <p className="flex flex-wrap items-center gap-2 rounded-xl bg-accent-soft px-3 py-2 text-sm text-warn">
                <RefreshCw size={14} aria-hidden="true" />
                {staleCount} produto{staleCount > 1 ? "s têm" : " tem"} custos diferentes dos de hoje.{" "}
                <Link href="/produtos/recalcular" className="font-medium underline">Revisar e recalcular</Link>
              </p>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="h-pedidos" className="mb-8" data-testid="indicadores-pedidos">
        <SectionTitle id="h-pedidos">Pedidos e produção</SectionTitle>
        <p className="mb-3 text-sm text-muted">
          <strong>Receita recebida</strong> vem dos pagamentos lançados nos pedidos; pedido não pago não conta. O lucro realizado só aparece quando a produção do pedido termina.
        </p>
        {ordersData.orders.length === 0 ? (
          <Card className="text-sm text-muted">
            <p className="font-medium text-ink">Nenhum pedido ainda.</p>
            <p className="mt-1">Aprove um orçamento e use <strong>Transformar em pedido</strong>, ou <Link href="/pedidos/novo" className="font-medium text-accent-strong underline">crie um pedido manual</Link>.</p>
          </Card>
        ) : (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Pedidos em aberto" value={String(ordersOpen)} href="/pedidos" />
            <Kpi label="Em produção" value={String(ordersInProd)} href="/pedidos?status=em_producao" />
            <Kpi label="Atrasados" value={String(ordersLate)} href="/pedidos?atrasados=1" tone={ordersLate > 0 ? "danger" : undefined} />
            <Kpi label="Concluídos (entregues)" value={String(ordersDone)} href="/pedidos?status=entregue" />
            <Kpi label="Valor de vendas (pedidos)" value={formatBRL(om.salesValue)} detail="Sem cancelados" />
            <Kpi label="A receber" value={formatBRL(om.toReceive)} href="/pedidos" />
            <Kpi featured label="Receita recebida" value={formatBRL(om.received)} tone="ok" />
            <Kpi label="Consumo de filamento" value={`${(Math.round(consumedG * 10) / 10).toLocaleString("pt-BR")} g`} href="/filamentos/estoque" detail="Consumo real + falhas" />
            <Kpi label="Lucro estimado" value={om.estimatedProfit === null ? "—" : formatBRL(om.estimatedProfit)} detail="Total − custo estimado" />
            <Kpi featured label="Lucro realizado" value={om.realizedProfit === null ? "—" : formatBRL(om.realizedProfit)} tone={om.realizedProfit !== null ? "ok" : undefined} detail={om.pendingRealized > 0 ? `${om.pendingRealized} pedido${om.pendingRealized > 1 ? "s" : ""} aguardando a produção terminar` : "Recebido − custo real"} />
          </div>
        )}
        {lowStock.length > 0 && (
          <p className="mt-3 rounded-xl bg-accent-soft px-3 py-2 text-sm text-warn" role="alert">
            Estoque baixo: {lowStock.map((l) => l.filament.name).join(", ")}. <Link href="/filamentos/estoque" className="font-medium underline">Ver estoque de filamento</Link>
          </p>
        )}
      </section>

      <section aria-labelledby="h-recentes" className="mb-8">
        <div className="mb-3"><SectionTitle id="h-recentes">Produtos precificados recentemente</SectionTitle></div>
        {recent.length === 0 ? (
          <Card className="text-sm text-muted">
            <p className="font-medium text-ink">Nada precificado ainda.</p>
            <p className="mt-1">Faça um cálculo e use <strong>Salvar como produto</strong>: ele aparece aqui, com preço e margem.</p>
          </Card>
        ) : (
          <Card className="p-0">
            <ul className="divide-y divide-line">
              {recent.map((r) => (
                <li key={r.id}>
                  <Link href={`/produtos/${r.product_id}`} className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-paper">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{names.get(r.product_id) ?? "Produto"}</span>
                      <span className="num block text-xs text-muted">{formatDateTime(r.created_at)}</span>
                    </span>
                    <span className="num shrink-0 text-right">{formatBRL(r.unit_price)}<span className="block text-xs text-muted">margem {formatPercent(r.margin_percent)}</span></span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>

      <section aria-labelledby="h-atalhos" className="mb-8">
        <div className="mb-3"><SectionTitle id="h-atalhos">Atalhos</SectionTitle></div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Shortcut href="/calculadora" icon={<Calculator size={20} />} title="Nova precificação" detail="Calcule custo e preço" />
          <Shortcut href="/importar" icon={<FileUp size={20} />} title="Importar modelo" detail="3MF, G-code ou manual" />
          <Shortcut href="/produtos/novo" icon={<PackagePlus size={20} />} title="Cadastrar produto" detail="Direto no catálogo" />
          <Shortcut href="/orcamentos/novo" icon={<FilePlus2 size={20} />} title="Criar orçamento" detail="Com PDF para o cliente" />
          <Shortcut href="/impressoras/nova" icon={<Printer size={20} />} title="Cadastrar impressora" detail={usage(printers.count, entitlement?.limits.max_printers)} />
          <Shortcut href="/filamentos/novo" icon={<Layers size={20} />} title="Cadastrar filamento" detail={usage(filaments.count, entitlement?.limits.max_filaments)} />
        </div>
      </section>

      <Card className="flex flex-wrap items-center justify-between gap-3" data-testid="cartao-plano">
        <div>
          <p className="text-sm text-muted">Seu plano</p>
          <p className="font-medium">
            {entitlement?.plan_code === "trial" ? "Teste grátis" : ((sub.data?.plan as { name?: string } | null)?.name ?? (entitlement?.plan_code === "gratuito" ? "Gratuito" : (entitlement?.plan_code ?? "Gratuito")))}
            <span className="ml-2 text-sm text-muted">· {entitlement ? STATE_LABEL[entitlement.state] : "Gratuito"}</span>
            {daysLeft != null && (entitlement?.state === "em_teste" || entitlement?.state === "cortesia") && <span className="ml-2 text-sm text-muted">· {daysLeft} dias de {entitlement.state === "cortesia" ? "cortesia" : "teste"} restantes</span>}
          </p>
        </div>
        <Link href="/assinatura" className="flex h-11 items-center rounded-xl border border-line px-4 text-sm font-medium hover:bg-paper">Minha assinatura</Link>
        {entitlement && needsAttention(entitlement.state) && (
          <p role="alert" className="w-full text-sm text-danger">{STATE_ACCESS[entitlement.state]}</p>
        )}
      </Card>
    </>
  );
}

function usage(count: number | null, limit: number | null | undefined) {
  return `${count ?? 0}${limit == null ? "" : ` de ${limit}`} cadastrado(s)`;
}

function Kpi({ label, value, tone, detail, href, featured }: { label: string; value: string; tone?: "ok" | "danger"; detail?: string; href?: string; featured?: boolean }) {
  const inner = featured ? (
    <div className="relative h-full overflow-hidden rounded-2xl bg-dark p-5 text-on-dark transition hover:-translate-y-0.5 hover:shadow-xl hover:shadow-black/20">
      <div className="absolute -right-8 -top-8 h-24 w-24 rounded-full bg-accent/25 blur-2xl" aria-hidden="true" />
      <p className="relative text-xs font-medium text-on-dark/65">{label}</p>
      <p className={`num relative mt-2 text-3xl font-semibold sm:text-4xl ${tone === "ok" ? "text-emerald-300" : tone === "danger" ? "text-red-300" : "text-white"}`}>{value}</p>
      {detail && <p className="relative mt-2 text-xs text-on-dark/65">{detail}</p>}
    </div>
  ) : (
    <Card className={`h-full border-l-4 p-4 ${tone === "ok" ? "border-l-ok" : tone === "danger" ? "border-l-danger" : "border-l-line"} ${href ? "transition hover:-translate-y-0.5 hover:border-accent hover:shadow-md" : ""}`}>
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className={`num mt-1 text-2xl font-semibold ${tone === "ok" ? "text-ok" : tone === "danger" ? "text-danger" : ""}`}>{value}</p>
      {detail && <p className="mt-1 text-xs text-muted">{detail}</p>}
    </Card>
  );
  return href ? <Link href={href} className={`block h-full ${featured ? "order-first" : ""}`}>{inner}</Link> : featured ? <div className="order-first">{inner}</div> : inner;
}

function SectionTitle({ id, children }: { id: string; children: React.ReactNode }) {
  return <h2 id={id} className="flex items-center gap-2.5 text-xl font-bold tracking-tight"><span className="h-6 w-1.5 rounded-full bg-accent" aria-hidden="true" />{children}</h2>;
}

function Shortcut({ href, icon, title, detail }: { href: string; icon: React.ReactNode; title: string; detail: string }) {
  return (
    <Link href={href} className="group flex items-center gap-3 rounded-2xl border border-line bg-surface p-4 transition hover:-translate-y-0.5 hover:border-accent hover:shadow-md">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-strong">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        <span className="block truncate text-sm text-muted">{detail}</span>
      </span>
      <ArrowRight size={16} className="text-muted transition group-hover:translate-x-0.5 group-hover:text-accent-strong" />
    </Link>
  );
}

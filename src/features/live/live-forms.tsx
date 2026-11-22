"use client";

import { Check, Copy, RefreshCw, Trash2, Unplug } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/forms";
import { useActionForm } from "@/lib/use-action-form";
import { createConnector, linkPrinter, revokeConnector, unlinkPrinter, type ConnectorFormState } from "./actions";
import { LINKABLE_ADAPTERS } from "./schema";

/** Atualiza a tela sozinha enquanto ela está visível (o estado novo vem do servidor; nada é consultado na impressora daqui). */
export function AutoRefresh({ seconds = 10 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);
  return null;
}

export function ConnectorForm({ serverUrl }: { serverUrl: string }) {
  const { state, onSubmit, pending } = useActionForm<ConnectorFormState>(createConnector, {});
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3">
      <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1"><Field label="Nome do computador" error={state.fieldErrors?.name} hint="Onde o programa vai rodar. Ex.: PC da oficina."><Input name="name" maxLength={60} placeholder="PC da oficina" required /></Field></div>
        <SubmitButton pending={pending}>Criar conector</SubmitButton>
      </form>
      {state.error && <FormMessage error={state.error} />}
      {state.token && (
        <div role="status" className="space-y-2 rounded-xl border border-accent bg-accent-soft p-4" data-testid="token-novo">
          <p className="text-sm font-semibold">Conector “{state.connectorName}” criado. Copie o token agora: ele não será mostrado de novo.</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="num break-all rounded-lg bg-surface px-2 py-1 text-sm" data-testid="token-valor">{state.token}</code>
            <Button type="button" variant="secondary" size="sm" onClick={async () => { try { await navigator.clipboard.writeText(state.token ?? ""); setCopied(true); } catch { /* sem permissão: o usuário copia à mão */ } }}>
              {copied ? <Check size={16} /> : <Copy size={16} />}{copied ? "Copiado" : "Copiar"}
            </Button>
          </div>
          <p className="text-xs text-muted">Endereço do PrintUp para o programa: <strong className="num text-ink">{serverUrl}</strong></p>
        </div>
      )}
    </div>
  );
}

export function RevokeButton({ id, name }: { id: string; name: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | undefined>();
  return (
    <span className="inline-flex flex-col items-end">
      <Button variant="ghost" size="sm" disabled={pending} onClick={() => { if (confirm(`Revogar o conector "${name}"? O programa nesse computador deixa de enviar dados.`)) start(async () => { setError((await revokeConnector(id)).error); }); }}>
        <Trash2 size={16} />Revogar
      </Button>
      {error && <span role="alert" className="text-xs text-danger">{error}</span>}
    </span>
  );
}

type Opt = { id: string; label: string };

export function LinkForm({ printers, connectors }: { printers: Opt[]; connectors: Opt[] }) {
  const { state, onSubmit, pending } = useActionForm<FormState>(linkPrinter, {});
  const e = state.fieldErrors ?? {};
  if (printers.length === 0) return <p className="text-sm text-muted">Cadastre uma impressora em “Impressoras” para poder monitorá-la.</p>;
  if (connectors.length === 0) return <p className="text-sm text-muted">Crie um conector acima antes de vincular uma impressora.</p>;
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Impressora" error={e.printerId}><Select name="printerId" required defaultValue="">{[<option key="" value="" disabled>Escolha…</option>, ...printers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)]}</Select></Field>
        <Field label="Tipo" error={e.adapter} hint="Como ela se comunica."><Select name="adapter" required defaultValue="">{[<option key="" value="" disabled>Escolha…</option>, ...LINKABLE_ADAPTERS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)]}</Select></Field>
        <Field label="Conector" error={e.connectorId}><Select name="connectorId" required defaultValue={connectors.length === 1 ? connectors[0].id : ""}>{[<option key="" value="" disabled>Escolha…</option>, ...connectors.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)]}</Select></Field>
      </div>
      <FormMessage error={state.error} ok={state.ok} />
      <SubmitButton pending={pending}>Vincular e monitorar</SubmitButton>
    </form>
  );
}

export function UnlinkButton({ printerId, name }: { printerId: string; name: string }) {
  const [pending, start] = useTransition();
  return (
    <Button variant="ghost" size="sm" disabled={pending} onClick={() => { if (confirm(`Parar de monitorar "${name}"?`)) start(async () => { await unlinkPrinter(printerId); }); }}>
      <Unplug size={16} />Parar
    </Button>
  );
}

export function RefreshNote() {
  return <p className="flex items-center gap-1 text-xs text-muted"><RefreshCw size={12} />Esta tela se atualiza sozinha a cada poucos segundos.</p>;
}

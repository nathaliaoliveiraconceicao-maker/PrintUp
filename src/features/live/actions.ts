"use server";

import { revalidatePath } from "next/cache";
import { dbErrorMessage, zodToState, type FormState } from "@/lib/forms";
import { createClient } from "@/lib/supabase/server";
import { connectorSchema, linkSchema } from "./schema";
import { generateConnectorToken } from "./token";

export type ConnectorFormState = FormState & { token?: string; connectorName?: string };

/** Cria o conector e devolve o token UMA vez (só o hash fica no banco). */
export async function createConnector(_: ConnectorFormState, formData: FormData): Promise<ConnectorFormState> {
  const parsed = connectorSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return zodToState(parsed.error);
  const { token, hash, prefix } = generateConnectorToken();
  const supabase = await createClient();
  const { error } = await supabase.rpc("live_create_connector", { p_name: parsed.data.name, p_token_hash: hash, p_prefix: prefix });
  if (error) return { error: dbErrorMessage(error) };
  revalidatePath("/live");
  return { ok: "Conector criado.", token, connectorName: parsed.data.name };
}

export async function revokeConnector(id: string): Promise<FormState> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("live_revoke_connector", { p_id: id });
  if (error) return { error: dbErrorMessage(error) };
  revalidatePath("/live");
  return { ok: "Conector revogado." };
}

export async function linkPrinter(_: FormState, formData: FormData): Promise<FormState> {
  const parsed = linkSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return zodToState(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("live_link_printer", { p_printer: parsed.data.printerId, p_connector: parsed.data.connectorId, p_adapter: parsed.data.adapter });
  if (error) return { error: dbErrorMessage(error) };
  revalidatePath("/live");
  return { ok: "Impressora vinculada." };
}

export async function unlinkPrinter(printerId: string): Promise<FormState> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("live_unlink_printer", { p_printer: printerId });
  if (error) return { error: dbErrorMessage(error) };
  revalidatePath("/live");
  return { ok: "Monitoramento removido." };
}

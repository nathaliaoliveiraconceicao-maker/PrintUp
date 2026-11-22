import { NextResponse } from "next/server";
import { authenticateConnector, connectorErrorResponse } from "@/features/live/connector-auth";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Lista as impressoras que este conector deve monitorar (id, tipo e nome). Endereços e chaves NÃO existem aqui. */
export async function GET(req: Request) {
  const auth = authenticateConnector(req);
  if ("response" in auth) return auth.response;
  try {
    const { data, error } = await createAdminClient().rpc("live_connector_config", { p_token_hash: auth.hash });
    if (error) return connectorErrorResponse(error);
    const printers = ((data ?? []) as { printer_id: string; adapter: string; name: string }[]).map((p) => ({ printerId: p.printer_id, adapter: p.adapter, name: p.name }));
    return NextResponse.json({ v: 1, printers }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ erro: "servidor sem configuração" }, { status: 503 });
  }
}

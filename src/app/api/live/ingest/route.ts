import { NextResponse } from "next/server";
import { authenticateConnector, connectorErrorResponse } from "@/features/live/connector-auth";
import { telemetryEnvelopeSchema } from "@/features/live/telemetry";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const MAX_BODY = 8 * 1024;

/**
 * O conector local envia o estado de UMA impressora. Tudo é revalidado aqui (o conector não é confiável) e o banco
 * só aceita se o token pertencer ao conector dono da impressora. Usuário e impressora nunca vêm do chamador.
 */
export async function POST(req: Request) {
  const auth = authenticateConnector(req);
  if ("response" in auth) return auth.response;

  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY) return NextResponse.json({ erro: "corpo grande demais" }, { status: 413 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ erro: "corpo grande demais" }, { status: 413 });

  let json: unknown;
  try { json = JSON.parse(raw); } catch { return NextResponse.json({ erro: "JSON inválido" }, { status: 400 }); }
  const parsed = telemetryEnvelopeSchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ erro: "dados inválidos" }, { status: 400 });
  const { printerId, seq, state } = parsed.data;

  try {
    const { data, error } = await createAdminClient().rpc("live_ingest", {
      p_token_hash: auth.hash, p_printer: printerId, p_seq: seq, p_observed: state.observedAt, p_state: state,
    });
    if (error) return connectorErrorResponse(error);
    return NextResponse.json({ aceito: data === true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ erro: "servidor sem configuração" }, { status: 503 });
  }
}

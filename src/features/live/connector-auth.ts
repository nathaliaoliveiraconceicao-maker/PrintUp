import { NextResponse } from "next/server";
import { bearerToken, hashToken } from "./token";

/** Hash do token enviado pelo conector, ou uma resposta 401 pronta (sem tocar no banco quando o formato é inválido). */
export function authenticateConnector(req: Request): { hash: string } | { response: NextResponse } {
  const token = bearerToken(req.headers.get("authorization"));
  if (!token) return { response: NextResponse.json({ erro: "token ausente ou inválido" }, { status: 401, headers: { "Cache-Control": "no-store" } }) };
  return { hash: hashToken(token) };
}

/** Traduz erros do banco em respostas HTTP sem vazar detalhes. */
export function connectorErrorResponse(err: { code?: string }): NextResponse {
  const h = { "Cache-Control": "no-store" };
  switch (err.code) {
    case "28000": return NextResponse.json({ erro: "conector inválido ou revogado" }, { status: 401, headers: h });
    case "P0001": return NextResponse.json({ erro: "plano sem acesso ao Live" }, { status: 403, headers: h });
    case "42501": return NextResponse.json({ erro: "impressora não pertence a este conector" }, { status: 403, headers: h });
    case "22023":
    case "23514": return NextResponse.json({ erro: "dados inválidos" }, { status: 400, headers: h });
    default: return NextResponse.json({ erro: "falha ao processar" }, { status: 500, headers: h });
  }
}

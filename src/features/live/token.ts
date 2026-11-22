import { createHash, randomBytes } from "node:crypto";

/**
 * Token do conector local. É mostrado UMA vez ao criar; no banco fica só o hash (sha-256).
 * Formato: "pul_" + 43 caracteres base64url (256 bits aleatórios).
 */
export const TOKEN_RE = /^pul_[A-Za-z0-9_-]{43}$/;

export function generateConnectorToken(): { token: string; hash: string; prefix: string } {
  const token = `pul_${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashToken(token), prefix: token.slice(0, 8) };
}

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** Extrai o token de `Authorization: Bearer …`; formato inválido => null (sem consultar o banco). */
export function bearerToken(header: string | null | undefined): string | null {
  const m = /^Bearer (\S+)$/.exec(header ?? "");
  return m && TOKEN_RE.test(m[1]) ? m[1] : null;
}

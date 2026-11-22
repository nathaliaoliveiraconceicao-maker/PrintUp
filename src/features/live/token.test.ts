import { describe, expect, it } from "vitest";
import { TOKEN_RE, bearerToken, generateConnectorToken, hashToken } from "./token";

describe("token do conector", () => {
  it("gera token no formato, com hash sha-256 e prefixo de 8 caracteres", () => {
    const t = generateConnectorToken();
    expect(t.token).toMatch(TOKEN_RE);
    expect(t.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(t.hash).toBe(hashToken(t.token));
    expect(t.prefix).toBe(t.token.slice(0, 8));
    expect(t.hash).not.toContain(t.token);
  });
  it("não repete", () => {
    expect(new Set(Array.from({ length: 50 }, () => generateConnectorToken().token)).size).toBe(50);
  });
  it("lê Bearer válido e recusa o resto sem consultar o banco", () => {
    const { token } = generateConnectorToken();
    expect(bearerToken(`Bearer ${token}`)).toBe(token);
    for (const bad of [null, undefined, "", token, `bearer ${token}`, `Bearer ${token} x`, "Bearer abc", `Bearer ${token}!`]) expect(bearerToken(bad as string)).toBeNull();
  });
});

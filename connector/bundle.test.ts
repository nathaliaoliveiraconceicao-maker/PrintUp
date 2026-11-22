import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("programa do conector publicado em public/conector", () => {
  it("está atualizado com o código-fonte (rode `npm run conector:build` se falhar)", () => {
    const out = mkdtempSync(join(tmpdir(), "printup-bundle-"));
    execFileSync("node", ["scripts/build-conector.mjs", "--out", out], { stdio: "pipe" });
    for (const f of ["printup-conector.mjs", "printup-conector.mjs.sha256", "iniciar.bat", "LEIA-ME.txt"]) {
      expect(readFileSync(join("public", "conector", f), "utf8"), f).toBe(readFileSync(join(out, f), "utf8"));
    }
  }, 60_000);

  it("o .bat usa quebras de linha do Windows e o LEIA-ME avisa que nada é aberto no roteador", () => {
    expect(readFileSync("public/conector/iniciar.bat", "utf8")).toContain("\r\n");
    expect(readFileSync("public/conector/LEIA-ME.txt", "utf8")).toMatch(/Nenhuma porta/);
  });
});

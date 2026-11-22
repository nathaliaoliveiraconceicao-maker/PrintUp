// Gera o programa do conector em public/conector (ou na pasta dada em --out). Uso: npm run conector:build
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outArg = process.argv.indexOf("--out");
const out = outArg > -1 ? resolve(process.argv[outArg + 1]) : join(root, "public", "conector");
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, "connector", "main.ts")],
  outfile: join(out, "printup-conector.mjs"),
  bundle: true, platform: "node", format: "esm", target: "node20", legalComments: "none", tsconfig: join(root, "tsconfig.json"),
  banner: { js: "// PrintUp Conector — gerado por `npm run conector:build`. Código-fonte: pasta connector/ do repositório.\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
for (const f of ["iniciar.bat", "LEIA-ME.txt"]) copyFileSync(join(root, "connector", "dist-files", f), join(out, f));
const sum = createHash("sha256").update(readFileSync(join(out, "printup-conector.mjs"))).digest("hex");
writeFileSync(join(out, "printup-conector.mjs.sha256"), `${sum}  printup-conector.mjs\n`);
console.log(`Conector gerado em ${out}\nSHA-256: ${sum}`);

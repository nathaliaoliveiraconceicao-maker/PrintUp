import { readMoonraker } from "./moonraker";
import { readOctoPrint } from "./octoprint";
import { AdapterError, type AdapterContext, type NormalizedState } from "./types";

type Reader = (ctx: AdapterContext, nowMs?: number) => Promise<NormalizedState>;

/** Leitores implementados HOJE. Bambu Lab ainda não tem leitor (Fase 5): não finge existir. */
const READERS: Record<string, Reader> = { octoprint: readOctoPrint, moonraker: readMoonraker };

export const hasReader = (adapter: string) => adapter in READERS;

export function readerFor(adapter: string): Reader {
  const r = READERS[adapter];
  if (!r) throw new AdapterError(`O tipo "${adapter}" ainda não é suportado pelo conector.`, "nao_suportado");
  return r;
}

import { z } from "zod";

export const connectorSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome ao conector (ex.: PC da oficina).").max(60, "Máximo de 60 caracteres."),
});

export const linkSchema = z.object({
  printerId: z.uuid("Escolha a impressora."),
  connectorId: z.uuid("Escolha o conector."),
  adapter: z.enum(["octoprint", "moonraker"], { error: "Escolha o tipo de impressora." }),
});

/** Tipos que o conector sabe ler HOJE. Bambu Lab está previsto (Fase 5) e ainda não pode ser ligado. */
export const LINKABLE_ADAPTERS = [
  { id: "octoprint", label: "OctoPrint" },
  { id: "moonraker", label: "Klipper (Moonraker)" },
] as const;

export type ConnectorRow = { id: string; name: string; token_prefix: string; last_seen_at: string | null; revoked_at: string | null; created_at: string };
export type LivePrinterRow = { printer_id: string; connector_id: string; adapter: string };
export type LiveStateRow = { printer_id: string; state: unknown; observed_at: string };

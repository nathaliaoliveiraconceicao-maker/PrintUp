// Dublê das funções do PrintUp Live (migration 0018) para o E2E. NÃO é o banco real: isolamento, token, limites e
// auditoria imutável são provados por `npm run test:db` (rls_live.test.sql).
const crypto = require("crypto");

module.exports = function live({ db, USER, tick, SERVICE_KEY }) {
  for (const t of ["live_connectors", "live_printers", "live_state", "live_audit"]) db[t] = db[t] ?? [];
  const E = (code, message, status = 400) => ({ error: { status, body: { code, message } } });
  const ok = (v) => ({ ok: v });
  const iso = (extra = 0) => new Date(Date.now() + extra + tick()).toISOString();
  const byHash = (h) => db.live_connectors.find((c) => c.token_hash === h && !c.revoked_at);

  const fns = {
    live_create_connector({ p_name, p_token_hash, p_prefix }) {
      if (!/^[0-9a-f]{64}$/.test(p_token_hash)) return E("23514", "hash inválido");
      const row = { id: crypto.randomUUID(), user_id: USER.id, name: String(p_name).trim(), token_hash: p_token_hash, token_prefix: p_prefix, last_seen_at: null, revoked_at: null, created_at: iso() };
      db.live_connectors.push(row);
      return ok(row.id);
    },
    live_revoke_connector({ p_id }) {
      const c = db.live_connectors.find((x) => x.id === p_id && !x.revoked_at);
      if (!c) return E("P0002", "Registro não encontrado");
      c.revoked_at = iso();
      return ok(null);
    },
    live_link_printer({ p_printer, p_connector, p_adapter }) {
      if (!db.printers.some((p) => p.id === p_printer)) return E("P0002", "Registro não encontrado");
      if (!db.live_connectors.some((c) => c.id === p_connector && !c.revoked_at)) return E("P0002", "Registro não encontrado");
      const prev = db.live_printers.find((l) => l.printer_id === p_printer);
      if (prev) Object.assign(prev, { connector_id: p_connector, adapter: p_adapter });
      else db.live_printers.push({ printer_id: p_printer, user_id: USER.id, connector_id: p_connector, adapter: p_adapter, created_at: iso() });
      if (!prev || prev.adapter !== p_adapter) db.live_state = db.live_state.filter((s) => s.printer_id !== p_printer);
      return ok(null);
    },
    live_unlink_printer({ p_printer }) {
      if (!db.live_printers.some((l) => l.printer_id === p_printer)) return E("P0002", "Registro não encontrado");
      db.live_printers = db.live_printers.filter((l) => l.printer_id !== p_printer);
      db.live_state = db.live_state.filter((s) => s.printer_id !== p_printer);
      return ok(null);
    },
    live_connector_config({ p_token_hash }, apikey) {
      if (apikey !== SERVICE_KEY) return E("42501", "permission denied", 403);
      const c = byHash(p_token_hash);
      if (!c) return E("28000", "conector inválido");
      c.last_seen_at = iso();
      return ok(db.live_printers.filter((l) => l.connector_id === c.id).map((l) => ({ printer_id: l.printer_id, adapter: l.adapter, name: db.printers.find((p) => p.id === l.printer_id)?.name ?? "?" })));
    },
    live_ingest({ p_token_hash, p_printer, p_seq, p_observed, p_state }, apikey) {
      if (apikey !== SERVICE_KEY) return E("42501", "permission denied", 403);
      const c = byHash(p_token_hash);
      if (!c) return E("28000", "conector inválido");
      if (!db.live_printers.some((l) => l.printer_id === p_printer && l.connector_id === c.id)) return E("42501", "impressora não pertence a este conector", 403);
      if (Date.parse(p_observed) > Date.now() + 5 * 60_000) return E("22023", "data no futuro");
      c.last_seen_at = iso();
      const cur = db.live_state.find((s) => s.printer_id === p_printer);
      if (cur && cur.seq >= p_seq) return ok(false);
      if (cur) Object.assign(cur, { seq: p_seq, state: p_state, observed_at: p_observed, received_at: iso() });
      else db.live_state.push({ printer_id: p_printer, user_id: USER.id, seq: p_seq, state: p_state, observed_at: p_observed, received_at: iso() });
      return ok(true);
    },
  };
  return {
    names: Object.keys(fns),
    rpc: (name, body, apikey) => fns[name](body ?? {}, apikey),
    // Só para os testes: garante uma impressora cadastrada para vincular.
    seed() {
      let p = db.printers[0];
      if (!p) { p = { id: crypto.randomUUID(), user_id: USER.id, name: "Ender Live (teste)", brand: "Creality", model: "Ender 3", purchase_price: 0, lifespan_hours: null, power_watts: 0, hourly_cost: 0, hourly_includes_energy: false, hourly_includes_wear: false, hourly_includes_fixed: false, wear_per_hour: 0, notes: null, is_active: true, created_at: iso(), updated_at: iso() }; db.printers.push(p); }
      return { printerId: p.id };
    },
  };
};

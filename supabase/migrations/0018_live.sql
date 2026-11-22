-- PrintUp Live (Fase 2): conectores locais, impressoras monitoradas, último estado e auditoria.
-- Segurança:
--  * O conector local se autentica com um token longo; só o HASH (sha-256) fica no banco e o token nunca volta a ser exibido.
--  * Credenciais e endereços das impressoras NÃO existem no banco: ficam só no conector.
--  * Cliente (navegador) só LÊ as próprias linhas; toda escrita passa por funções que usam auth.uid().
--  * A ingestão de telemetria é função de servidor (service_role) que NUNCA confia em ids do chamador: usuário e
--    impressora vêm do conector identificado pelo hash.

-- Plano: recurso "live" e limite de impressoras monitoradas (editáveis no admin).
update public.plans set
  features = features || '{"live":true}',
  limits = limits || case code when 'gratuito' then '{"max_live_printers":1}'::jsonb when 'pro' then '{"max_live_printers":5}'::jsonb else '{"max_live_printers":20}'::jsonb end
where code in ('gratuito', 'pro', 'business');

create table public.live_connectors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix text not null check (char_length(token_prefix) = 8),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index live_connectors_user on public.live_connectors (user_id);

create table public.live_printers (
  printer_id uuid primary key references public.printers (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  connector_id uuid not null references public.live_connectors (id) on delete cascade,
  adapter text not null check (adapter in ('octoprint', 'moonraker', 'bambu')),
  created_at timestamptz not null default now()
);
create index live_printers_user on public.live_printers (user_id);
create index live_printers_connector on public.live_printers (connector_id);

-- Último estado conhecido de cada impressora (uma linha por impressora; o dashboard assina as mudanças).
create table public.live_state (
  printer_id uuid primary key references public.live_printers (printer_id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  seq bigint not null check (seq >= 0),
  state jsonb not null check (jsonb_typeof(state) = 'object' and pg_column_size(state) <= 4096),
  observed_at timestamptz not null,
  received_at timestamptz not null default now()
);
create index live_state_user on public.live_state (user_id);

-- Auditoria imutável das ações de configuração.
create table public.live_audit (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null check (char_length(action) between 1 and 40),
  entity text not null check (char_length(entity) between 1 and 30),
  entity_id uuid,
  detail jsonb not null default '{}' check (pg_column_size(detail) <= 1024),
  created_at timestamptz not null default now()
);
create index live_audit_user on public.live_audit (user_id, created_at desc);

create function public.live_audit_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'O registro de auditoria não pode ser alterado' using errcode = 'P0001';
end $$;
create trigger live_audit_no_update before update or delete on public.live_audit for each row execute function public.live_audit_immutable();

alter table public.live_connectors enable row level security;
alter table public.live_printers enable row level security;
alter table public.live_state enable row level security;
alter table public.live_audit enable row level security;

revoke all on public.live_connectors, public.live_printers, public.live_state, public.live_audit from anon, authenticated, public;

create policy live_connectors_own on public.live_connectors for select to authenticated using (user_id = auth.uid());
create policy live_printers_own on public.live_printers for select to authenticated using (user_id = auth.uid());
create policy live_state_own on public.live_state for select to authenticated using (user_id = auth.uid());
create policy live_audit_own on public.live_audit for select to authenticated using (user_id = auth.uid());

-- O navegador nunca enxerga o hash do token.
grant select (id, user_id, name, token_prefix, last_seen_at, revoked_at, created_at) on public.live_connectors to authenticated;
grant select on public.live_printers, public.live_state, public.live_audit to authenticated;

-- ───────── Regras de plano ─────────
-- Exige o recurso "live" ativo; devolve os limites. Só uso interno.
create function public.live_require_plan(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e record;
begin
  select * into e from public.current_entitlements(p_user);
  if not found or not coalesce(e.active, false) then
    raise exception 'Sua assinatura está inativa ou expirada' using errcode = 'P0001';
  end if;
  if coalesce((e.features ->> 'live')::boolean, false) is not true then
    raise exception 'Recurso não disponível no seu plano (live)' using errcode = 'P0001';
  end if;
  return e.limits;
end $$;
revoke execute on function public.live_require_plan(uuid) from public, anon, authenticated;

-- ───────── Funções do usuário (autorizam por auth.uid()) ─────────
create function public.live_create_connector(p_name text, p_token_hash text, p_prefix text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_id uuid;
begin
  if v_uid is null then raise exception 'não autenticado' using errcode = '42501'; end if;
  perform public.live_require_plan(v_uid);
  perform pg_advisory_xact_lock(hashtext('live_connectors:' || v_uid::text));
  if (select count(*) from public.live_connectors where user_id = v_uid and revoked_at is null) >= 5 then
    raise exception 'Limite de conectores atingido (5)' using errcode = 'P0001';
  end if;
  insert into public.live_connectors (user_id, name, token_hash, token_prefix) values (v_uid, trim(p_name), p_token_hash, p_prefix) returning id into v_id;
  insert into public.live_audit (user_id, action, entity, entity_id) values (v_uid, 'conector_criado', 'conector', v_id);
  return v_id;
end $$;

create function public.live_revoke_connector(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'não autenticado' using errcode = '42501'; end if;
  update public.live_connectors set revoked_at = now() where id = p_id and user_id = v_uid and revoked_at is null;
  if not found then raise exception 'Registro não encontrado' using errcode = 'P0002'; end if;
  insert into public.live_audit (user_id, action, entity, entity_id) values (v_uid, 'conector_revogado', 'conector', p_id);
end $$;

create function public.live_link_printer(p_printer uuid, p_connector uuid, p_adapter text) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_limits jsonb; v_max integer; v_same boolean;
begin
  if v_uid is null then raise exception 'não autenticado' using errcode = '42501'; end if;
  v_limits := public.live_require_plan(v_uid);
  if p_adapter not in ('octoprint', 'moonraker', 'bambu') then raise exception 'Escolha um tipo de impressora válido' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.printers where id = p_printer and user_id = v_uid) then
    raise exception 'Registro não encontrado' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.live_connectors where id = p_connector and user_id = v_uid and revoked_at is null) then
    raise exception 'Registro não encontrado' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtext('live_printers:' || v_uid::text));
  v_max := nullif(v_limits ->> 'max_live_printers', '')::integer;
  if v_max is not null and (select count(*) from public.live_printers where user_id = v_uid and printer_id <> p_printer) >= v_max then
    raise exception 'Limite de impressoras monitoradas atingido (%)', v_max using errcode = 'P0001';
  end if;
  select (connector_id = p_connector and adapter = p_adapter) into v_same from public.live_printers where printer_id = p_printer;
  insert into public.live_printers (printer_id, user_id, connector_id, adapter) values (p_printer, v_uid, p_connector, p_adapter)
  on conflict (printer_id) do update set connector_id = excluded.connector_id, adapter = excluded.adapter;
  -- Mudou o conector ou o tipo: o estado antigo deixa de valer.
  if v_same is not true then delete from public.live_state where printer_id = p_printer; end if;
  insert into public.live_audit (user_id, action, entity, entity_id, detail)
    values (v_uid, 'impressora_vinculada', 'impressora', p_printer, jsonb_build_object('adapter', p_adapter, 'conector', p_connector));
end $$;

create function public.live_unlink_printer(p_printer uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'não autenticado' using errcode = '42501'; end if;
  delete from public.live_printers where printer_id = p_printer and user_id = v_uid;
  if not found then raise exception 'Registro não encontrado' using errcode = 'P0002'; end if;
  insert into public.live_audit (user_id, action, entity, entity_id) values (v_uid, 'impressora_desvinculada', 'impressora', p_printer);
end $$;

revoke execute on function public.live_create_connector(text, text, text), public.live_revoke_connector(uuid),
  public.live_link_printer(uuid, uuid, text), public.live_unlink_printer(uuid) from public, anon;

-- ───────── Funções do conector (só servidor / service_role) ─────────
-- Lista o que o conector deve monitorar. Usuário vem do conector identificado pelo hash, nunca do chamador.
create function public.live_connector_config(p_token_hash text)
returns table (printer_id uuid, adapter text, name text)
language plpgsql security definer set search_path = public as $$
declare c public.live_connectors;
begin
  select * into c from public.live_connectors where token_hash = p_token_hash and revoked_at is null;
  if not found then raise exception 'conector inválido' using errcode = '28000'; end if;
  perform public.live_require_plan(c.user_id);
  update public.live_connectors set last_seen_at = now() where id = c.id;
  return query select lp.printer_id, lp.adapter, p.name
    from public.live_printers lp join public.printers p on p.id = lp.printer_id
    where lp.connector_id = c.id and lp.user_id = c.user_id order by p.name;
end $$;

-- Grava o estado enviado pelo conector. Devolve false se o envio chegou repetido/fora de ordem.
create function public.live_ingest(p_token_hash text, p_printer uuid, p_seq bigint, p_observed timestamptz, p_state jsonb)
returns boolean
language plpgsql security definer set search_path = public as $$
declare c public.live_connectors; n integer;
begin
  select * into c from public.live_connectors where token_hash = p_token_hash and revoked_at is null;
  if not found then raise exception 'conector inválido' using errcode = '28000'; end if;
  perform public.live_require_plan(c.user_id);
  if not exists (select 1 from public.live_printers where printer_id = p_printer and connector_id = c.id and user_id = c.user_id) then
    raise exception 'impressora não pertence a este conector' using errcode = '42501';
  end if;
  if p_observed > now() + interval '5 minutes' then raise exception 'data de leitura no futuro' using errcode = '22023'; end if;
  if c.last_seen_at is null or c.last_seen_at < now() - interval '20 seconds' then
    update public.live_connectors set last_seen_at = now() where id = c.id;
  end if;
  insert into public.live_state (printer_id, user_id, seq, state, observed_at)
    values (p_printer, c.user_id, p_seq, p_state, p_observed)
  on conflict (printer_id) do update set seq = excluded.seq, state = excluded.state, observed_at = excluded.observed_at, received_at = now()
    where public.live_state.seq < excluded.seq;
  get diagnostics n = row_count;
  return n > 0;
end $$;

revoke execute on function public.live_connector_config(text), public.live_ingest(text, uuid, bigint, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.live_connector_config(text), public.live_ingest(text, uuid, bigint, timestamptz, jsonb) to service_role;

-- O dashboard assina as mudanças de live_state (Supabase Realtime respeita a RLS acima).
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.live_state;
  end if;
end $$;

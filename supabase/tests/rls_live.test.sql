-- Roda por último (depois da migration 0018). PrintUp Live: isolamento, token, limites, ingestão e auditoria.
create or replace function pg_temp.assert(cond boolean, msg text) returns void language plpgsql as
$$ begin if not coalesce(cond, false) then raise exception 'FALHOU: %', msg; end if; end $$;
create or replace function pg_temp.denied(q text, st text default '42501', msg text default null) returns void language plpgsql as $$
begin
  begin execute q;
  exception when others then
    if sqlstate <> st then raise exception 'FALHOU: [%] esperado %, veio % (%)', q, st, sqlstate, sqlerrm; end if;
    if msg is not null and sqlerrm not like msg then raise exception 'FALHOU: [%] mensagem "%" (esperado "%")', q, sqlerrm, msg; end if;
    return;
  end;
  raise exception 'FALHOU: deveria ter sido negado: %', q;
end $$;
create or replace function pg_temp.count_of(q text) returns integer language plpgsql as $$
declare n integer;
begin
  begin execute 'select count(*) from (' || q || ') t' into n;
  exception when insufficient_privilege then return -1;
  end;
  return n;
end $$;

\set ASX 'set role authenticated; set request.jwt.claim.sub = ''f1000000-0000-0000-0000-000000000001''; set request.jwt.claim.role = ''authenticated'';'
\set ASY 'set role authenticated; set request.jwt.claim.sub = ''f1000000-0000-0000-0000-000000000002''; set request.jwt.claim.role = ''authenticated'';'
\set ASANON 'set role anon; reset request.jwt.claim.sub; set request.jwt.claim.role = ''anon'';'
\set ASSVC 'set role service_role; reset request.jwt.claim.sub; set request.jwt.claim.role = ''service_role'';'
\set ASSU 'reset role; reset request.jwt.claim.sub; reset request.jwt.claim.role;'
:ASSU
insert into auth.users (id, email) values ('f1000000-0000-0000-0000-000000000001', 'live1@exemplo.com'), ('f1000000-0000-0000-0000-000000000002', 'live2@exemplo.com');

-- Plano: recurso e limite criados pela migration
select pg_temp.assert((select (features ->> 'live')::boolean from public.plans where code = 'gratuito'), 'gratuito deve ter o recurso live');
select pg_temp.assert((select (limits ->> 'max_live_printers')::int from public.plans where code = 'gratuito') = 1, 'gratuito: 1 impressora monitorada');

-- Cenário: cada usuário tem impressoras (o limite de impressoras cadastradas do plano é elevado só para o teste)
update public.plans set limits = limits || '{"max_printers":10}' where code = 'gratuito';
:ASX
insert into public.printers (name, brand, model) values ('Ender X1', 'Creality', 'Ender 3'), ('Ender X2', 'Creality', 'Ender 5');
:ASY
insert into public.printers (name, brand, model) values ('Prusa Y1', 'Prusa', 'MK4');
:ASSU
select id as px1 from public.printers where name = 'Ender X1' \gset
select id as px2 from public.printers where name = 'Ender X2' \gset
select id as py1 from public.printers where name = 'Prusa Y1' \gset

-- Criar conector (usuário X). Token fictício de teste: só o hash chega ao banco.
:ASX
select public.live_create_connector('PC da oficina', repeat('a', 64), 'abcd1234') as cx \gset
:ASY
select public.live_create_connector('PC do Y', repeat('b', 64), 'bbbb1111') as cy \gset
:ASX
select pg_temp.assert(pg_temp.count_of('select 1 from public.live_connectors') = 1, 'X vê só o próprio conector');
select pg_temp.denied('select token_hash from public.live_connectors');
select pg_temp.assert(pg_temp.count_of('select id, name, token_prefix from public.live_connectors') = 1, 'colunas permitidas são legíveis');
select pg_temp.denied($$insert into public.live_connectors (name, token_hash, token_prefix) values ('x', repeat('c', 64), 'cccc1111')$$);
select pg_temp.denied($$update public.live_connectors set revoked_at = null$$);
select pg_temp.denied($$delete from public.live_connectors$$);
select pg_temp.denied($$insert into public.live_printers (printer_id, user_id, connector_id, adapter) select id, user_id, id, 'octoprint' from public.printers limit 1$$);
select pg_temp.denied($$insert into public.live_state (printer_id, user_id, seq, state, observed_at) values (gen_random_uuid(), auth.uid(), 1, '{}', now())$$);
select pg_temp.denied($$insert into public.live_audit (user_id, action, entity) values (auth.uid(), 'x', 'y')$$);
select pg_temp.denied($$select public.live_create_connector('x', 'nao-e-hash', 'abcd1234')$$, '23514');
:ASY
select pg_temp.assert(pg_temp.count_of('select 1 from public.live_connectors') = 1, 'Y vê só o próprio conector');
select pg_temp.assert(pg_temp.count_of(format('select 1 from public.live_connectors where id = %L', :'cx')) = 0, 'Y não vê o conector de X');

-- Anônimo e usuário comum não executam funções de servidor
:ASANON
select pg_temp.denied($$select public.live_create_connector('x', repeat('d', 64), 'dddd1111')$$);
select pg_temp.denied($$select public.live_ingest(repeat('a', 64), gen_random_uuid(), 1, now(), '{}')$$);
select pg_temp.assert(pg_temp.count_of('select 1 from public.live_state') = -1, 'anônimo não lê estado');
:ASX
select pg_temp.denied($$select public.live_ingest(repeat('a', 64), gen_random_uuid(), 1, now(), '{}')$$);
select pg_temp.denied($$select * from public.live_connector_config(repeat('a', 64))$$);
select pg_temp.denied($$select public.live_require_plan(auth.uid())$$);

-- Vincular impressoras: só as próprias, só com conector próprio
select public.live_link_printer(:'px1', :'cx', 'octoprint');
select pg_temp.denied(format('select public.live_link_printer(%L, %L, %L)', :'py1', :'cx', 'octoprint'), 'P0002');
select pg_temp.denied(format('select public.live_link_printer(%L, %L, %L)', :'px2', :'cy', 'octoprint'), 'P0002');
select pg_temp.denied(format('select public.live_link_printer(%L, %L, %L)', :'px1', :'cx', 'marlin'), 'P0001');
-- Limite do plano gratuito: 1 impressora monitorada
select pg_temp.denied(format('select public.live_link_printer(%L, %L, %L)', :'px2', :'cx', 'moonraker'), 'P0001', 'Limite de impressoras monitoradas%');
-- Atualizar a mesma impressora não conta como outra
select public.live_link_printer(:'px1', :'cx', 'octoprint');
:ASY
select pg_temp.denied(format('select public.live_link_printer(%L, %L, %L)', :'px1', :'cy', 'octoprint'), 'P0002');
select pg_temp.denied(format('select public.live_unlink_printer(%L)', :'px1'), 'P0002');
select pg_temp.denied(format('select public.live_revoke_connector(%L)', :'cx'), 'P0002');

-- Ingestão (servidor): identifica pelo hash, nunca por ids do chamador
:ASSVC
select pg_temp.assert((select count(*) from public.live_connector_config(repeat('a', 64))) = 1, 'config lista a impressora do conector');
select pg_temp.assert((select adapter from public.live_connector_config(repeat('a', 64))) = 'octoprint', 'config traz o adaptador');
select pg_temp.assert(public.live_ingest(repeat('a', 64), :'px1', 100, now(), '{"state":"printing","progressPercent":10}'), 'primeiro envio aceito');
select pg_temp.assert(not public.live_ingest(repeat('a', 64), :'px1', 100, now(), '{"state":"printing","progressPercent":99}'), 'seq repetido ignorado');
select pg_temp.assert(not public.live_ingest(repeat('a', 64), :'px1', 50, now(), '{"state":"printing","progressPercent":1}'), 'seq antigo ignorado');
select pg_temp.assert(public.live_ingest(repeat('a', 64), :'px1', 101, now(), '{"state":"printing","progressPercent":11}'), 'seq maior aceito');
select pg_temp.denied(format('select public.live_ingest(%L, %L, 200, now(), %L)', repeat('f', 64), :'px1', '{}'), '28000');
select pg_temp.denied(format('select public.live_ingest(%L, %L, 200, now(), %L)', repeat('a', 64), :'py1', '{}'), '42501');
select pg_temp.denied(format('select public.live_ingest(%L, %L, 200, now(), %L)', repeat('b', 64), :'px1', '{}'), '42501');
select pg_temp.denied(format('select public.live_ingest(%L, %L, 200, now() + interval ''1 day'', %L)', repeat('a', 64), :'px1', '{}'), '22023');
select pg_temp.denied(format('select public.live_ingest(%L, %L, 200, now(), %L)', repeat('a', 64), :'px1', '[]'), '23514');
select pg_temp.denied(format('select public.live_ingest(%L, %L, 200, now(), %L)', repeat('a', 64), :'px1', '{"x":"' || repeat('z', 5000) || '"}'), '23514');
:ASSU
select pg_temp.assert((select (state ->> 'progressPercent')::numeric from public.live_state where printer_id = :'px1') = 11, 'estado guardado é o mais recente');
select pg_temp.assert((select last_seen_at is not null from public.live_connectors where id = :'cx'), 'last_seen_at atualizado');

-- Leitura do estado: dono vê; outro usuário não
:ASX
select pg_temp.assert(pg_temp.count_of('select 1 from public.live_state') = 1, 'X vê o estado da própria impressora');
:ASY
select pg_temp.assert(pg_temp.count_of('select 1 from public.live_state') = 0, 'Y não vê o estado de X');
select pg_temp.assert(pg_temp.count_of('select 1 from public.live_audit') = 1, 'Y vê só a própria auditoria');
:ASX
select pg_temp.assert(pg_temp.count_of('select 1 from public.live_audit') >= 3, 'X vê a própria auditoria (conector + vínculos)');

-- Trocar o adaptador descarta o estado antigo
select public.live_link_printer(:'px1', :'cx', 'moonraker');
select pg_temp.assert(pg_temp.count_of('select 1 from public.live_state') = 0, 'mudar o adaptador limpa o estado');

-- Auditoria imutável (mesmo para o dono do banco)
:ASSU
select pg_temp.denied($$update public.live_audit set action = 'x'$$, 'P0001');
select pg_temp.denied($$delete from public.live_audit$$, 'P0001');

-- Revogar o conector bloqueia a ingestão na hora
:ASX
select public.live_revoke_connector(:'cx');
select pg_temp.denied(format('select public.live_revoke_connector(%L)', :'cx'), 'P0002');
:ASSVC
select pg_temp.denied(format('select public.live_ingest(%L, %L, 999, now(), %L)', repeat('a', 64), :'px1', '{}'), '28000');
select pg_temp.denied(format('select * from public.live_connector_config(%L)', repeat('a', 64)), '28000');

-- Plano sem o recurso: não cria conector nem aceita telemetria
:ASSU
update public.plans set features = features - 'live' where code = 'gratuito';
:ASY
select pg_temp.denied($$select public.live_create_connector('z', repeat('e', 64), 'eeee1111')$$, 'P0001', 'Recurso não disponível no seu plano (live)%');
select public.live_link_printer(:'py1', :'cy', 'octoprint') where false;
select pg_temp.denied(format('select public.live_link_printer(%L, %L, %L)', :'py1', :'cy', 'octoprint'), 'P0001', 'Recurso não disponível no seu plano (live)%');
:ASSVC
select pg_temp.denied(format('select public.live_ingest(%L, %L, 1, now(), %L)', repeat('b', 64), :'py1', '{}'), 'P0001');
:ASSU
update public.plans set features = features || '{"live":true}' where code = 'gratuito';

-- Apagar a impressora remove o vínculo e o estado
:ASX
delete from public.printers where id = :'px1';
:ASSU
select pg_temp.assert((select count(*) from public.live_printers where printer_id = :'px1') = 0, 'vínculo some com a impressora');

select 'RLS live OK' as resultado;

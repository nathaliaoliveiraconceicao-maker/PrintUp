-- Roda depois da migration 0019. Cortesia do admin tem estado próprio ("cortesia"); teste grátis continua "em_teste".
create or replace function pg_temp.assert(cond boolean, msg text) returns void language plpgsql as
$$ begin if not coalesce(cond, false) then raise exception 'FALHOU: %', msg; end if; end $$;
create or replace function pg_temp.denied(q text, st text default '42501', msg text default null) returns void language plpgsql as $$
begin
  begin execute q;
  exception when others then
    if sqlstate <> st then raise exception 'FALHOU: [%] esperado %, veio % (%)', q, st, sqlstate, sqlerrm; end if;
    return;
  end;
  raise exception 'FALHOU: deveria ter sido negado: %', q;
end $$;

\set ADM 'cc000000-0000-0000-0000-000000000001'
\set U1  'cc000000-0000-0000-0000-000000000002'
\set U2  'cc000000-0000-0000-0000-000000000003'
\set ASADMIN 'set role authenticated; set request.jwt.claim.sub = ''cc000000-0000-0000-0000-000000000001''; set request.jwt.claim.role = ''authenticated'';'
\set ASU1 'set role authenticated; set request.jwt.claim.sub = ''cc000000-0000-0000-0000-000000000002''; set request.jwt.claim.role = ''authenticated'';'
\set ASU2 'set role authenticated; set request.jwt.claim.sub = ''cc000000-0000-0000-0000-000000000003''; set request.jwt.claim.role = ''authenticated'';'
\set ASSU 'reset role; reset request.jwt.claim.sub; reset request.jwt.claim.role;'
:ASSU
insert into auth.users (id, email) values (:'ADM', 'dona-cortesia@printup.test'), (:'U1', 'cli1-cortesia@exemplo.com'), (:'U2', 'cli2-cortesia@exemplo.com');
select public.grant_superadmin('dona-cortesia@printup.test');

-- Cortesia do admin => estado "cortesia" (não "em_teste"), com o plano concedido
:ASADMIN
select public.admin_grant_courtesy(:'U1', 'pro', 30, 'parceria');
:ASSU
select pg_temp.assert((select state from public.current_entitlements(:'U1')) = 'cortesia', 'cortesia aparece como estado "cortesia"');
select pg_temp.assert((select plan_code from public.current_entitlements(:'U1')) = 'pro', 'cortesia libera o plano concedido');
select pg_temp.assert((select courtesy from public.subscriptions where user_id = :'U1'), 'assinatura marcada como cortesia');
:ASU1
select pg_temp.assert((select state from public.current_entitlements()) = 'cortesia', 'o próprio cliente também vê "cortesia"');
-- O cliente não consegue tirar nem pôr a marca por conta própria
update public.subscriptions set courtesy = false where user_id = auth.uid();
:ASSU
select pg_temp.assert((select courtesy from public.subscriptions where user_id = :'U1'), 'cliente não altera a marca de cortesia');

-- Teste grátis por cupom continua "em_teste"
:ASADMIN
select public.admin_create_coupon('TESTE-CORT', 'teste', 'pro', 14, null, 5, null, null);
:ASU2
select public.redeem_coupon('TESTE-CORT');
:ASSU
select pg_temp.assert((select state from public.current_entitlements(:'U2')) = 'em_teste', 'cupom continua sendo "em_teste"');
select pg_temp.assert(not (select courtesy from public.subscriptions where user_id = :'U2'), 'cupom não vira cortesia');

-- Cortesia sobre um teste: passa a "cortesia"; cupom depois dela volta a "em_teste"
:ASADMIN
select public.admin_grant_courtesy(:'U2', 'pro', 10, 'virou parceiro');
:ASSU
select pg_temp.assert((select state from public.current_entitlements(:'U2')) = 'cortesia', 'teste + cortesia do admin => "cortesia"');
:ASADMIN
select public.admin_create_coupon('OUTRO-CUP', 'teste', 'pro', 7, null, 5, null, null);
:ASU2
select pg_temp.denied($$select public.redeem_coupon('TESTE-CORT')$$, 'P0001'); -- cada pessoa usa um cupom uma vez
select public.redeem_coupon('OUTRO-CUP');
:ASSU
select pg_temp.assert((select state from public.current_entitlements(:'U2')) = 'em_teste' and not (select courtesy from public.subscriptions where user_id = :'U2'), 'cupom depois da cortesia => "em_teste" e a marca cai');

-- Encerrar a cortesia: volta ao Gratuito (estado "expirado"), como acontece no fim do prazo
:ASADMIN
select public.admin_end_courtesy(:'U1', 'fim da parceria');
:ASSU
select pg_temp.assert((select state from public.current_entitlements(:'U1')) = 'expirado' and (select plan_code from public.current_entitlements(:'U1')) = 'gratuito', 'cortesia encerrada volta ao Gratuito');

-- Prazo vencido: também volta ao Gratuito
:ASADMIN
select public.admin_grant_courtesy(:'U1', 'pro', 1, 'de novo');
:ASSU
select pg_temp.assert((select state from public.current_entitlements(:'U1')) = 'cortesia', 'nova cortesia vale');
update public.subscriptions set trial_ends_at = now() - interval '1 hour' where user_id = :'U1';
select pg_temp.assert((select state from public.current_entitlements(:'U1')) = 'expirado', 'cortesia vencida vira "expirado"');

-- Assinatura paga (gateway) derruba a marca automaticamente
:ASADMIN
select public.admin_grant_courtesy(:'U1', 'pro', 30, 'mais uma');
:ASSU
update public.subscriptions set status = 'active', trial_ends_at = null, gateway_subscription_id = 'sub_x', current_period_end = now() + interval '30 days' where user_id = :'U1';
select pg_temp.assert(not (select courtesy from public.subscriptions where user_id = :'U1') and (select state from public.current_entitlements(:'U1')) = 'ativo', 'ao pagar, deixa de ser cortesia');

-- Quem já tinha recebido cortesia antes desta migration é reconhecido (mesma instrução da migration)
update public.subscriptions set status = 'trialing', gateway_subscription_id = null, trial_ends_at = now() + interval '5 days', courtesy = false where user_id = :'U2';
select pg_temp.assert((select state from public.current_entitlements(:'U2')) = 'em_teste', 'antes da correção: aparecia como teste');
update public.subscription_changes set reason = 'cortesia (admin): parceria' where id = (select id from public.subscription_changes where user_id = :'U2' order by created_at desc limit 1);
update public.subscriptions s set courtesy = true
 where s.status = 'trialing' and s.gateway_subscription_id is null
   and (select c.reason from public.subscription_changes c where c.subscription_id = s.id order by c.created_at desc limit 1) like 'cortesia (admin):%';
select pg_temp.assert((select state from public.current_entitlements(:'U2')) = 'cortesia', 'cortesia antiga passa a aparecer como "cortesia"');

-- Visão administrativa mostra o estado novo
:ASADMIN
select pg_temp.assert((select state from public.admin_list_users(null, null, null, 50, 0) where user_id = :'U2') = 'cortesia', 'admin vê "cortesia" na lista de usuários');
:ASSU
select 'Cortesia OK' as resultado;

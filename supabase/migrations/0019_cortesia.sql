-- Cortesia concedida pelo admin deixa de aparecer como "Em teste": passa a ter o estado próprio "cortesia".
-- Teste grátis (automático ou por cupom) continua "em_teste". A mecânica de prazo é a mesma (status 'trialing' + trial_ends_at):
-- ao vencer, vira "expirado" e a conta volta ao Gratuito. A marca `courtesy` só é gravada pelas funções administrativas.

alter table public.subscriptions add column courtesy boolean not null default false;

-- Quem já recebeu cortesia: a última mudança registrada da assinatura foi a cortesia do admin (ainda em andamento, sem gateway).
update public.subscriptions s set courtesy = true
 where s.status = 'trialing' and s.gateway_subscription_id is null
   and (select c.reason from public.subscription_changes c where c.subscription_id = s.id order by c.created_at desc limit 1) like 'cortesia (admin):%';

-- Cortesia só existe em período de teste sem gateway: ao virar assinatura paga (ou sair de 'trialing'), a marca cai sozinha.
create function public.subscriptions_courtesy_guard() returns trigger language plpgsql as $$
begin
  if new.status <> 'trialing' or new.gateway_subscription_id is not null then new.courtesy := false; end if;
  return new;
end $$;
create trigger subscriptions_courtesy before insert or update on public.subscriptions
  for each row execute function public.subscriptions_courtesy_guard();
revoke execute on function public.subscriptions_courtesy_guard() from public, anon, authenticated;

create or replace function public.current_entitlements(p_user uuid default auth.uid())
returns table (plan_code text, status text, state text, limits jsonb, features jsonb, active boolean,
               period_end timestamptz, cancel_at_period_end boolean, pending_plan_code text, billing_cycle text)
language plpgsql stable security definer set search_path = public as $$
declare
  s public.subscriptions; p public.plans; f public.plans; pend text;
  v_grace integer := coalesce((select (value #>> '{}')::integer from public.platform_settings where key = 'billing_grace_days'), 7);
  v_state text := 'gratuito'; v_paid boolean := false;
begin
  if p_user is distinct from auth.uid()
     and coalesce(auth.role(), 'service_role') <> 'service_role'
     and not public.is_superadmin() then
    raise exception 'Permissão negada' using errcode = '42501';
  end if;

  select * into f from public.plans where code = 'gratuito';
  p := f;
  select x.* into s from public.subscriptions x where x.user_id = p_user and x.status in ('trialing', 'active', 'past_due')
    order by x.created_at desc limit 1;
  if found then
    select * into p from public.plans where id = s.plan_id;
    if s.status = 'trialing' then
      if coalesce(s.trial_ends_at, now()) > now() then v_state := case when s.courtesy then 'cortesia' else 'em_teste' end; v_paid := true; else v_state := 'expirado'; end if;
    elsif s.status = 'active' then
      if s.cancel_at_period_end and coalesce(s.current_period_end, now()) <= now() then v_state := 'cancelado';
      elsif s.cancel_at_period_end then v_state := 'cancelamento_agendado'; v_paid := true;
      elsif s.current_period_end is not null and s.current_period_end < now() - make_interval(days => v_grace) then v_state := 'inadimplente';
      else v_state := 'ativo'; v_paid := true; end if;
    elsif s.status = 'past_due' then
      if coalesce(s.past_due_since, now()) + make_interval(days => v_grace) > now() then v_state := 'pagamento_pendente'; v_paid := true;
      else v_state := 'inadimplente'; end if;
    end if;
    select code into pend from public.plans where id = s.pending_plan_id;
  end if;

  return query select
    case when v_paid then p.code else f.code end,
    case when s.id is null then 'gratuito' else s.status::text end,
    v_state,
    case when v_paid then p.limits else f.limits end,
    case when v_paid then p.features else f.features end,
    true,
    s.current_period_end, coalesce(s.cancel_at_period_end, false), pend, s.billing_cycle;
end $$;

create or replace function public.admin_grant_courtesy(p_user uuid, p_plan_code text, p_days integer, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v_plan public.plans; s public.subscriptions; v_end timestamptz; v_has boolean;
begin
  perform public.assert_superadmin();
  if p_days is null or p_days not between 1 and 365 then raise exception 'Informe de 1 a 365 dias' using errcode = 'P0001'; end if;
  if char_length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Informe o motivo' using errcode = 'P0001'; end if;
  select * into v_plan from public.plans where code = p_plan_code and is_active and code <> 'gratuito';
  if not found then raise exception 'Plano inválido para cortesia' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'Usuário não encontrado' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtext('billing:' || p_user::text));
  select x.* into s from public.subscriptions x where x.user_id = p_user and x.status in ('trialing', 'active', 'past_due') limit 1;
  v_has := found;
  if v_has and s.gateway_subscription_id is not null then
    raise exception 'O cliente já tem assinatura paga; altere-a pelo gateway' using errcode = 'P0001';
  end if;
  v_end := now() + make_interval(days => p_days);
  perform set_config('printup.change_reason', 'cortesia (admin): ' || left(trim(p_reason), 120), true);
  if v_has then update public.subscriptions set plan_id = v_plan.id, status = 'trialing', trial_ends_at = v_end, courtesy = true where id = s.id;
  else insert into public.subscriptions (user_id, plan_id, status, trial_ends_at, courtesy) values (p_user, v_plan.id, 'trialing', v_end, true); end if;
  perform public.admin_log('assinatura.cortesia', 'subscriptions', p_user::text, jsonb_build_object('plano', v_plan.code, 'dias', p_days, 'motivo', left(trim(p_reason), 200)));
end $$;

create or replace function public.redeem_coupon(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); c public.coupons; v_email text; s public.subscriptions; v_end timestamptz;
  v_plan public.plans; v_has boolean;
begin
  if v_uid is null then raise exception 'Sessão expirada' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('billing:' || v_uid::text));
  select * into c from public.coupons where code = upper(trim(coalesce(p_code, ''))) for update;
  select lower(email) into v_email from auth.users where id = v_uid;
  if c.id is not null and exists (select 1 from public.coupon_redemptions where coupon_id = c.id and user_id = v_uid) then
    raise exception 'Você já usou este código' using errcode = 'P0001';
  end if;
  if c.id is null or not c.is_active or c.valid_from > now() or (c.valid_until is not null and c.valid_until <= now())
     or (c.max_redemptions is not null and c.redeemed_count >= c.max_redemptions)
     or (c.restricted_email is not null and c.restricted_email is distinct from v_email) then
    raise exception 'Código inválido ou expirado' using errcode = 'P0001';
  end if;
  select * into v_plan from public.plans where id = c.plan_id and is_active;
  if not found then raise exception 'Código inválido ou expirado' using errcode = 'P0001'; end if;

  select x.* into s from public.subscriptions x where x.user_id = v_uid and x.status in ('trialing', 'active', 'past_due') limit 1;
  v_has := found;
  if v_has and s.gateway_subscription_id is not null then
    raise exception 'Você já tem uma assinatura paga' using errcode = 'P0001';
  end if;
  v_end := now() + make_interval(days => c.days);
  perform set_config('printup.change_reason', 'cupom: ' || c.code, true);
  if v_has then
    update public.subscriptions set plan_id = c.plan_id, status = 'trialing', trial_ends_at = v_end, courtesy = false where id = s.id;
  else
    insert into public.subscriptions (user_id, plan_id, status, trial_ends_at) values (v_uid, c.plan_id, 'trialing', v_end);
  end if;
  insert into public.coupon_redemptions (coupon_id, user_id) values (c.id, v_uid);
  update public.coupons set redeemed_count = redeemed_count + 1 where id = c.id;
  return jsonb_build_object('plan_code', v_plan.code, 'plan_name', v_plan.name, 'days', c.days, 'ends_at', v_end);
end $$;

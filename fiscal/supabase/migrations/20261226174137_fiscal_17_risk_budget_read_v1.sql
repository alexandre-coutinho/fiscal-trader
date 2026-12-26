-- Saldo disponível de Risco, leitura mínima e restrita por proprietário.
-- A função executa sob as permissões/RLS do usuário autenticado e retorna somente
-- o valor final, completude, motivo e timestamp; nunca retorna state, posições ou notas.

create or replace function fiscal.get_risk_budget_v1()
returns table (
  balance numeric,
  complete boolean,
  reason text,
  updated_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $function$
declare
  v_owner uuid := auth.uid();
  v_state jsonb;
  v_state_updated_at timestamptz;
  v_notes_updated_at timestamptz;
  v_updated_at timestamptz;
  v_notes_count bigint := 0;
  v_cash numeric := 0;
  v_cash_cents numeric := 0;
  v_initial_cents numeric := null;
  v_flow_cents numeric := 0;
  v_vm_cents numeric := 0;
  v_day_trade_cents numeric := 0;
  v_swing_cents numeric := 0;
  v_total_cents numeric := null;
  v_value numeric;
  v_cost numeric;
  v_delta numeric;
  v_quantity numeric;
  v_quote numeric;
  v_item jsonb;
  v_position_has_missing_quote boolean := false;
  v_has_swing_operation boolean := false;
  v_has_swing_note boolean := false;
  v_reason text := null;
  v_max_safe constant numeric := 9007199254740991;
  v_max_opening constant numeric := 100000000000000;
begin
  if v_owner is null then
    raise exception 'Sessao autenticada obrigatoria.' using errcode = '42501';
  end if;

  select rs.state, rs.updated_at
    into v_state, v_state_updated_at
    from fiscal.risk_state as rs
   where rs.owner_id = v_owner;

  if v_state is null then
    v_state := pg_catalog.jsonb_build_object(
      'schema', 'fiscal-risco-v1',
      'saldo_caixa', 0,
      'saldo_inicial_corretora_centavos', null,
      'posicoes', '[]'::jsonb,
      'movimentos', '[]'::jsonb
    );
  end if;

  if pg_catalog.jsonb_typeof(v_state) <> 'object'
     or v_state ->> 'schema' <> 'fiscal-risco-v1' then
    raise exception 'Estado do Risco invalido.';
  end if;

  -- Saldo de caixa: aceita o campo legado saldo_disponivel somente quando
  -- saldo_caixa está ausente, conforme o validador oficial do Risco.
  if v_state ? 'saldo_caixa' then
    if pg_catalog.jsonb_typeof(v_state -> 'saldo_caixa') <> 'number' then
      raise exception 'Saldo de caixa invalido.';
    end if;
    v_cash := (v_state ->> 'saldo_caixa')::numeric;
  elsif v_state ? 'saldo_disponivel' then
    if pg_catalog.jsonb_typeof(v_state -> 'saldo_disponivel') <> 'number' then
      raise exception 'Saldo de caixa legado invalido.';
    end if;
    v_cash := (v_state ->> 'saldo_disponivel')::numeric;
  else
    v_cash := 0;
  end if;

  if v_cash < 0 or v_cash > 1000000000000000
     or v_cash::text in ('NaN', 'Infinity', '-Infinity') then
    raise exception 'Saldo de caixa fora do limite.';
  end if;

  v_cash_cents := pg_catalog.round(v_cash * 100);
  if pg_catalog.abs(v_cash_cents) > v_max_safe then
    raise exception 'Saldo de caixa excede o limite seguro.';
  end if;

  -- Movimentos: reproduz o cálculo em centavos feito pelo módulo Risco.
  if v_state ? 'movimentos' then
    if pg_catalog.jsonb_typeof(v_state -> 'movimentos') <> 'array'
       or pg_catalog.jsonb_array_length(v_state -> 'movimentos') > 100000 then
      raise exception 'Lista de movimentos invalida.';
    end if;
  end if;

  for v_item in
    select value from pg_catalog.jsonb_array_elements(
      coalesce(v_state -> 'movimentos', '[]'::jsonb)
    )
  loop
    if pg_catalog.jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item ->> 'tipo', '') not in ('compra', 'venda', 'deposito', 'retirada', 'taxa')
       or pg_catalog.jsonb_typeof(v_item -> 'valor') <> 'number' then
      raise exception 'Movimento invalido.';
    end if;

    v_value := (v_item ->> 'valor')::numeric;
    v_cost := case
      when not (v_item ? 'custo') then 0
      when pg_catalog.jsonb_typeof(v_item -> 'custo') = 'number' then (v_item ->> 'custo')::numeric
      else null
    end;

    if v_cost is null or v_value < 0 or v_value > 1000000000000000
       or v_cost < 0 or v_cost > 1000000000000
       or v_value::text in ('NaN', 'Infinity', '-Infinity')
       or v_cost::text in ('NaN', 'Infinity', '-Infinity') then
      raise exception 'Valor de movimento invalido.';
    end if;

    v_value := pg_catalog.round(v_value * 100);
    v_cost := pg_catalog.round(v_cost * 100);
    if pg_catalog.abs(v_value) > v_max_safe or pg_catalog.abs(v_cost) > v_max_safe then
      raise exception 'Movimento excede limite seguro.';
    end if;

    if v_item ->> 'tipo' = 'compra' then
      v_delta := -(v_value + v_cost);
      v_has_swing_operation := true;
    elsif v_item ->> 'tipo' = 'venda' then
      v_delta := v_value - v_cost;
      v_has_swing_operation := true;
    elsif v_item ->> 'tipo' = 'deposito' then
      v_delta := v_value;
    else
      v_delta := -v_value;
    end if;

    v_flow_cents := v_flow_cents + v_delta;
    if pg_catalog.abs(v_flow_cents) > v_max_safe then
      raise exception 'Movimentacoes excedem limite seguro.';
    end if;
  end loop;

  -- Posições abertas: somente o valor de mercado agregado é utilizado.
  if v_state ? 'posicoes' then
    if pg_catalog.jsonb_typeof(v_state -> 'posicoes') <> 'array'
       or pg_catalog.jsonb_array_length(v_state -> 'posicoes') > 10000 then
      raise exception 'Lista de posicoes invalida.';
    end if;
  end if;

  for v_item in
    select value from pg_catalog.jsonb_array_elements(
      coalesce(v_state -> 'posicoes', '[]'::jsonb)
    )
  loop
    if pg_catalog.jsonb_typeof(v_item) <> 'object'
       or pg_catalog.jsonb_typeof(v_item -> 'quantidade') <> 'number' then
      raise exception 'Posicao invalida.';
    end if;

    v_quantity := (v_item ->> 'quantidade')::numeric;
    if v_quantity < 1 or v_quantity > 1000000000
       or v_quantity <> pg_catalog.trunc(v_quantity) then
      raise exception 'Quantidade de posicao invalida.';
    end if;

    if not (v_item ? 'cotacao') or pg_catalog.jsonb_typeof(v_item -> 'cotacao') = 'null' then
      v_position_has_missing_quote := true;
      continue;
    end if;

    if pg_catalog.jsonb_typeof(v_item -> 'cotacao') <> 'number' then
      raise exception 'Cotacao de posicao invalida.';
    end if;

    v_quote := (v_item ->> 'cotacao')::numeric;
    if v_quote <= 0 or v_quote > 1000000000000
       or v_quote::text in ('NaN', 'Infinity', '-Infinity') then
      raise exception 'Cotacao de posicao fora do limite.';
    end if;

    v_delta := pg_catalog.round(v_quantity * v_quote * 100);
    if pg_catalog.abs(v_delta) > v_max_safe then
      raise exception 'Valor de mercado excede limite seguro.';
    end if;
    v_vm_cents := v_vm_cents + v_delta;
    if pg_catalog.abs(v_vm_cents) > v_max_safe then
      raise exception 'Valor de mercado agregado excede limite seguro.';
    end if;
  end loop;

  -- Saldo inicial da corretora; estados legados sem a chave podem inferi-lo
  -- somente quando caixa e movimentos permitem uma conciliação exata.
  if v_state ? 'saldo_inicial_corretora_centavos' then
    if pg_catalog.jsonb_typeof(v_state -> 'saldo_inicial_corretora_centavos') = 'null' then
      v_initial_cents := null;
    elsif pg_catalog.jsonb_typeof(v_state -> 'saldo_inicial_corretora_centavos') = 'number' then
      v_initial_cents := (v_state ->> 'saldo_inicial_corretora_centavos')::numeric;
      if v_initial_cents < 0 or v_initial_cents > v_max_opening
         or v_initial_cents <> pg_catalog.trunc(v_initial_cents)
         or pg_catalog.abs(v_initial_cents) > v_max_safe then
        raise exception 'Saldo inicial da corretora invalido.';
      end if;
    else
      raise exception 'Saldo inicial da corretora possui tipo invalido.';
    end if;
  elsif not (v_cash = 0 and
    pg_catalog.jsonb_array_length(coalesce(v_state -> 'movimentos', '[]'::jsonb)) = 0) then
    v_initial_cents := v_cash_cents - v_flow_cents;
    if v_initial_cents < 0 or v_initial_cents > v_max_opening
       or v_initial_cents <> pg_catalog.trunc(v_initial_cents)
       or pg_catalog.abs(v_initial_cents + v_flow_cents) > v_max_safe then
      v_initial_cents := null;
    end if;
  end if;

  if v_initial_cents is not null and
     (v_initial_cents + v_flow_cents <> v_cash_cents
      or pg_catalog.abs(v_initial_cents + v_flow_cents) > v_max_safe) then
    v_reason := 'saldo_inconsistente';
  end if;

  -- Reproduz as validações de versão e linhagem usadas por riscoDefinirNotasFiscaisBanco.
  select pg_catalog.count(*), pg_catalog.max(n.updated_at)
    into v_notes_count, v_notes_updated_at
    from fiscal.notes as n
   where n.owner_id = v_owner;

  if v_notes_count >= 5000 then
    v_reason := coalesce(v_reason, 'notas_incompletas');
  elsif exists (
    select 1
      from fiscal.notes as n
      left join fiscal.notes as parent
        on parent.id = n.supersedes_id
       and parent.owner_id = v_owner
     where n.owner_id = v_owner
       and (
         n.id is null
         or n.note_lineage_id is null
         or n.version < 1
         or n.status not in ('lancada', 'substituida')
         or (n.supersedes_id is null and (n.version <> 1 or n.note_lineage_id <> n.id))
         or (n.supersedes_id is not null and (
              parent.id is null
              or parent.note_lineage_id <> n.note_lineage_id
              or parent.version + 1 <> n.version
              or parent.status <> 'substituida'
         ))
         or (n.status = 'substituida' and (
              select pg_catalog.count(*)
                from fiscal.notes as child
               where child.owner_id = v_owner
                 and child.supersedes_id = n.id
             ) <> 1)
         or (n.status = 'lancada' and (
              select pg_catalog.count(*)
                from fiscal.notes as child
               where child.owner_id = v_owner
                 and child.supersedes_id = n.id
             ) <> 0)
       )
  ) or exists (
    select 1
      from fiscal.notes as n
     where n.owner_id = v_owner
     group by n.note_lineage_id, n.version
    having pg_catalog.count(*) > 1
  ) or exists (
    select 1
      from fiscal.notes as n
     where n.owner_id = v_owner
     group by n.note_lineage_id
    having pg_catalog.count(*) filter (where n.status = 'lancada') <> 1
        or pg_catalog.max(n.version) <>
           pg_catalog.max(n.version) filter (where n.status = 'lancada')
  ) then
    v_reason := coalesce(v_reason, 'notas_incompletas');
  end if;

  if v_reason is null and exists (
    select 1
      from fiscal.notes as n
     where n.owner_id = v_owner
       and n.status = 'lancada'
       and n.mode in ('day_trade_futuros', 'acoes_a_vista')
       and (
         n.total_net::text in ('NaN', 'Infinity', '-Infinity')
         or n.total_net * 100 <> pg_catalog.trunc(n.total_net * 100)
         or pg_catalog.abs(n.total_net * 100) > v_max_safe
       )
  ) then
    v_reason := 'notas_incompletas';
  end if;

  if v_reason is null then
    select
      coalesce(pg_catalog.sum(pg_catalog.round(n.total_net * 100))
        filter (where n.mode = 'day_trade_futuros'), 0),
      coalesce(pg_catalog.sum(pg_catalog.round(n.total_net * 100))
        filter (where n.mode = 'acoes_a_vista'), 0),
      coalesce(pg_catalog.bool_or(n.mode = 'acoes_a_vista'), false)
      into v_day_trade_cents, v_swing_cents, v_has_swing_note
      from fiscal.notes as n
     where n.owner_id = v_owner
       and n.status = 'lancada';

    if pg_catalog.abs(v_day_trade_cents) > v_max_safe
       or pg_catalog.abs(v_swing_cents) > v_max_safe
       or pg_catalog.abs(v_day_trade_cents + v_swing_cents) > v_max_safe then
      v_reason := 'notas_incompletas';
    end if;
  end if;

  if v_reason is null and v_initial_cents is null then
    v_reason := 'saldo_inicial_nao_configurado';
  end if;

  if v_reason is null and v_position_has_missing_quote then
    v_reason := 'posicao_sem_cotacao';
  end if;

  if v_reason is null then
    v_total_cents := v_initial_cents + v_flow_cents + v_vm_cents + v_day_trade_cents;
    if v_has_swing_note and not v_has_swing_operation then
      v_total_cents := v_total_cents + v_swing_cents;
    end if;

    if pg_catalog.abs(v_total_cents) > v_max_safe then
      v_reason := 'saldo_inconsistente';
      v_total_cents := null;
    end if;
  end if;

  v_updated_at := coalesce(
    greatest(v_state_updated_at, v_notes_updated_at),
    pg_catalog.statement_timestamp()
  );

  return query
    select
      case when v_reason is null then v_total_cents / 100 else null end,
      v_reason is null,
      v_reason,
      v_updated_at;

exception
  when others then
    return query
      select
        null::numeric,
        false,
        coalesce(v_reason, 'saldo_indisponivel'),
        coalesce(
          greatest(v_state_updated_at, v_notes_updated_at),
          pg_catalog.statement_timestamp()
        );
end;
$function$;

comment on function fiscal.get_risk_budget_v1() is
  'Retorna somente o saldo disponível consolidado do próprio usuário autenticado; leitura invoker/RLS, sem alterar dados.';

revoke all on function fiscal.get_risk_budget_v1() from public, anon;
grant execute on function fiscal.get_risk_budget_v1() to authenticated;

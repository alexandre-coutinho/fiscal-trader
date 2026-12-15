-- Migration 14: RPC estreita para notas manuais Day Trade/Futuros.
-- O RPC legado fiscal.create_note permanece fechado para authenticated.
-- A nova funcao aceita somente fiscal-nota-v2 / day_trade_futuros, exige
-- conta pertencente ao usuario e instrumentos futuros, e delega a gravacao
-- transacional/idempotente ao create_note ja existente.
-- Importacoes PDF continuam bloqueadas neste caminho ate possuirem
-- proveniencia documental especifica para Day Trade.

create or replace function fiscal.create_daytrade_note(
    p_client_id uuid,
    p_content jsonb,
    p_supersedes_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
    v_owner uuid := auth.uid();
    v_broker_id uuid;
    v_account_id uuid;
begin
    if v_owner is null then
        raise exception 'Sessao autenticada obrigatoria.'
            using errcode = '42501';
    end if;

    if p_client_id is null then
        raise exception 'client_id e obrigatorio.'
            using errcode = '22023';
    end if;

    if p_supersedes_id is not null then
        raise exception 'O RPC Day Trade ainda nao aceita substituicao de notas.'
            using errcode = '22023';
    end if;

    if p_content is null
       or jsonb_typeof(p_content) is distinct from 'object'
       or p_content ->> 'schema' is distinct from 'fiscal-nota-v2'
       or jsonb_typeof(p_content -> 'header') is distinct from 'object'
       or p_content -> 'header' ->> 'mode' is distinct from 'day_trade_futuros' then
        raise exception 'create_daytrade_note aceita somente fiscal-nota-v2 / day_trade_futuros.'
            using errcode = '22023';
    end if;

    -- Reutiliza o validador legado completo antes de consultar IDs/categorias.
    perform fiscal.validate_note_content(p_content);

    v_broker_id := (p_content -> 'header' ->> 'broker_id')::uuid;
    v_account_id := (p_content -> 'header' ->> 'account_id')::uuid;

    if not exists (
        select 1
          from fiscal.accounts a
          join fiscal.brokers b
            on b.id = a.broker_id
           and b.owner_id = v_owner
         where a.id = v_account_id
           and a.broker_id = v_broker_id
           and a.owner_id = v_owner
    ) then
        raise exception 'Conta/corretora nao pertence ao usuario autenticado.'
            using errcode = '42501';
    end if;

    -- A modalidade Day Trade/Futuros aceita apenas contratos futuros cadastrados.
    if exists (
        select 1
          from jsonb_array_elements(p_content -> 'lines') as linha(value)
          left join fiscal.instruments instrumento
            on upper(btrim(instrumento.ticker)) =
               upper(btrim(linha.value ->> 'ticker'))
         where instrumento.id is null
            or instrumento.asset_category not in ('futuro_dolar', 'futuro_indice')
    ) then
        raise exception 'Nota Day Trade/Futuros contem instrumento ausente ou fora do catalogo de futuros.'
            using errcode = '23514';
    end if;

    -- create_note preserva idempotencia, hash, integridade das linhas,
    -- total liquido/D-C e as verificacoes de ownership ja existentes.
    return fiscal.create_note(p_client_id, p_content, null);
end;
$function$;

revoke all on function fiscal.create_daytrade_note(uuid, jsonb, uuid)
    from public, anon, authenticated;
grant execute on function fiscal.create_daytrade_note(uuid, jsonb, uuid)
    to authenticated;

-- Reafirma o bloqueio do endpoint legado; somente o wrapper estreito fica exposto.
revoke all on function fiscal.create_note(uuid, jsonb, uuid)
    from public, anon, authenticated;

comment on function fiscal.create_daytrade_note(uuid, jsonb, uuid) is
    'RPC autenticada e restrita a notas manuais fiscal-nota-v2 em day_trade_futuros; nao aceita importacao PDF nem substituicao.';

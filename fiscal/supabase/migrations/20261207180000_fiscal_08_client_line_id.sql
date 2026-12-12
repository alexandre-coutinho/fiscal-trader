-- DayTrade-SwingTrade - Fase A1.5: correcoes de integridade da 08 (client_line_id).
-- Candidato: NAO aplicar no Supabase real sem aprovacao explicita.
-- Requer as migrations 01-07 aplicadas.
--
-- Principios:
--   * SECURITY INVOKER nas funcoes chamadas pelo cliente.
--   * owner_id vem exclusivamente de auth.uid().
--   * nota + linhas na mesma transacao.
--   * v1 gera client_line_id no banco; v2 usa o enviado.
--   * client_line_id e imutavel depois do INSERT.
--   * client_line_id identifica uma operacao/linha. Uma nova versao da nota
--     recebe novos UUIDs; correcoes nao reutilizam identificadores da versao
--     anterior. O indice global por owner_id e intencional (P1.2).
--   * replay deve reenviar o payload original, inclusive a ordem de lines
--     (P2.2). O hash canonico normaliza apenas a escala numerica; strings,
--     schema, client_line_id e demais campos permanecem significativos.
--   * correcao sem alteracao fiscal efetiva e rejeitada (P2.3): schema e
--     client_line_id sao marcadores tecnicos; o ticker e comparado pela
--     identidade canonica upper(btrim()), a mesma usada no lookup; os demais
--     campos e a ordem das linhas permanecem significativos.
--   * hashes legados nao sao recalculados: o replay usa o hash armazenado e,
--     quando necessario, compara o hash canonico do conteudo ja gravado.

alter table fiscal.trades
    add column if not exists client_line_id uuid;

-- P1.2: o indice e global por owner_id de proposito. client_line_id
-- identifica uma operacao/linha; cada nova versao da nota recebe novos UUIDs
-- e nao reutiliza identificadores da versao anterior.
create unique index if not exists trades_owner_client_line_uq
    on fiscal.trades (owner_id, client_line_id)
    where client_line_id is not null;

comment on column fiscal.trades.client_line_id is
  'Identifica uma operacao/linha; unico por owner_id; v1 gerado no banco, v2 enviado pelo cliente.';

create or replace function fiscal.guard_trade_client_line()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if tg_op = 'INSERT' then
        if new.note_id is not null and new.client_line_id is null then
            raise exception 'client_line_id e obrigatorio para linha de nota.'
                using errcode = '22023';
        end if;
        return new;
    end if;
    if old.client_line_id is distinct from new.client_line_id then
        raise exception 'client_line_id e imutavel.'
            using errcode = '22023';
    end if;
    return new;
end;
$$;

drop trigger if exists trades_client_line_guard on fiscal.trades;
create trigger trades_client_line_guard
    before insert or update on fiscal.trades
    for each row execute function fiscal.guard_trade_client_line();

revoke all on function fiscal.guard_trade_client_line() from public;
revoke all on function fiscal.guard_trade_client_line() from anon;
revoke all on function fiscal.guard_trade_client_line() from authenticated;

-- A1.5 (P1.1): a linha de nota v2 precisa carregar exatamente o
-- client_line_id declarado no conteudo da nota. O guard original da 06 nao
-- comparava esse campo. Todas as demais validacoes existentes sao mantidas.
create or replace function fiscal.guard_trade_note_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_nota    fiscal.notes%rowtype;
    v_linha   jsonb;
    v_matches integer;
    v_ticker  text;
begin
    if new.note_id is null then
        return new;
    end if;
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatório para lançar linha de nota.'
            using errcode = '42501';
    end if;
    if new.owner_id is distinct from auth.uid() then
        raise exception 'Linha só pode ser lançada pelo próprio dono.'
            using errcode = '42501';
    end if;

    select *
    into v_nota
    from fiscal.notes
    where id = new.note_id
      and owner_id = auth.uid();

    if not found then
        raise exception 'Nota da linha não existe para este operador.'
            using errcode = '42501';
    end if;
    if v_nota.owner_id is distinct from auth.uid() then
        raise exception 'Linha restrita ao dono da nota.'
            using errcode = '42501';
    end if;
    if v_nota.status <> 'lancada' then
        raise exception 'Linha só pode entrar em nota vigente (lancada).';
    end if;

    select value, (count(*) over ())::integer
    into v_linha, v_matches
    from jsonb_array_elements(v_nota.content -> 'lines')
    where (value ->> 'line_number')::integer = new.line_number
    limit 1;

    if v_linha is null or v_matches is distinct from 1 then
        raise exception 'line_number % não corresponde a exatamente uma linha do conteúdo da nota.', new.line_number
            using errcode = '22023';
    end if;

    if (v_nota.content ->> 'schema') = 'fiscal-nota-v2' then
        if v_linha -> 'client_line_id' is null
           or jsonb_typeof(v_linha -> 'client_line_id') <> 'string' then
            raise exception 'Linha % da nota v2 não tem client_line_id no conteúdo.', new.line_number
                using errcode = '22023';
        end if;
        if (v_linha ->> 'client_line_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            raise exception 'client_line_id da linha % é inválido no conteúdo da nota.', new.line_number
                using errcode = '22023';
        end if;
        if new.client_line_id is null then
            raise exception 'client_line_id é obrigatório para linha de nota v2.'
                using errcode = '22023';
        end if;
        if (v_linha ->> 'client_line_id')::uuid is distinct from new.client_line_id then
            raise exception 'client_line_id da linha % não confere com o conteúdo da nota.', new.line_number
                using errcode = '22023';
        end if;
    end if;

    if (v_linha ->> 'side') is distinct from new.side
       or (v_linha ->> 'direction') is distinct from new.direction
       or (v_linha ->> 'modality') is distinct from new.modality
       or (v_linha ->> 'quantity')::numeric is distinct from new.quantity
       or (v_linha ->> 'price')::numeric is distinct from new.price
       or (v_linha ->> 'gross_value')::numeric is distinct from new.gross_value
       or coalesce((v_linha ->> 'fees')::numeric, 0) is distinct from new.fees
       or coalesce((v_linha ->> 'irrf')::numeric, 0) is distinct from new.irrf
       or new.trade_date is distinct from v_nota.trade_date then
        raise exception 'Linha de trades não confere com o conteúdo da nota.';
    end if;

    select upper(ticker)
    into v_ticker
    from fiscal.instruments
    where id = new.instrument_id;

    if v_ticker is distinct from upper(btrim(v_linha ->> 'ticker')) then
        raise exception 'Ticker da linha não confere com o instrumento.';
    end if;

    if v_nota.account_id is not null
       and new.account_id is distinct from v_nota.account_id then
        raise exception 'Conta da linha não confere com a conta da nota.';
    end if;

    return new;
end;
$$;

revoke all on function fiscal.guard_trade_note_insert() from public;
revoke all on function fiscal.guard_trade_note_insert() from anon;
revoke all on function fiscal.guard_trade_note_insert() from authenticated;

create or replace function fiscal.validate_note_content(data jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_header  jsonb;
    v_summary jsonb;
    v_lines   jsonb;
    v_line    jsonb;
    v_keys    text[];
    v_count   integer;
    v_num     numeric;
    v_int     integer;
    v_nums    integer[] := '{}';
    v_client_line_ids uuid[] := '{}';
begin
    if data is null or jsonb_typeof(data) <> 'object' then
        raise exception 'Conteúdo da nota precisa ser um objeto JSON.';
    end if;
    if octet_length(data::text) > 1048576 then
        raise exception 'Conteúdo da nota excede 1 MiB.';
    end if;

    select array_agg(k order by k), count(*)
    into v_keys, v_count
    from jsonb_object_keys(data) as k;

    if v_count <> 4
       or v_keys is distinct from array['header','lines','schema','summary']::text[] then
        raise exception 'Conteúdo da nota tem chave desconhecida ou ausente.';
    end if;
    if jsonb_typeof(data -> 'schema') <> 'string'
       or (data ->> 'schema') not in ('fiscal-nota-v1', 'fiscal-nota-v2') then
        raise exception 'Schema do conteúdo precisa ser fiscal-nota-v1 ou fiscal-nota-v2.';
    end if;

    v_header := data -> 'header';
    if jsonb_typeof(v_header) <> 'object' then
        raise exception 'header do conteúdo precisa ser objeto.';
    end if;
    select array_agg(k order by k), count(*)
    into v_keys, v_count
    from jsonb_object_keys(v_header) as k;
    if v_count <> 6
       or v_keys is distinct from array['account_id','broker_id','mode','note_number','note_sheet','trade_date']::text[] then
        raise exception 'header do conteúdo tem chave desconhecida ou ausente.';
    end if;

    if jsonb_typeof(v_header -> 'trade_date') <> 'string'
       or (v_header ->> 'trade_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'trade_date do conteúdo precisa ser uma data AAAA-MM-DD.';
    end if;
    begin
        perform (v_header ->> 'trade_date')::date;
    exception when others then
        raise exception 'trade_date do conteúdo é inválida.';
    end;

    if jsonb_typeof(v_header -> 'note_number') <> 'string'
       or (v_header ->> 'note_number') !~ '^[A-Za-z0-9./-]{1,32}$' then
        raise exception 'note_number do conteúdo inválido (1 a 32 caracteres).';
    end if;
    if (v_header ->> 'note_number') ~ '^[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}$'
       or (v_header ->> 'note_number') ~ '^[0-9]{2}\.[0-9]{3}\.[0-9]{3}/[0-9]{4}-[0-9]{2}$'
       or (v_header ->> 'note_number') ~ '^[0-9]{11}$'
       or (v_header ->> 'note_number') ~ '^[0-9]{14}$' then
        raise exception 'note_number não pode ter formato de CPF ou CNPJ.';
    end if;

    if jsonb_typeof(v_header -> 'note_sheet') <> 'number'
       or (v_header ->> 'note_sheet') !~ '^[0-9]{1,4}$' then
        raise exception 'note_sheet do conteúdo precisa ser inteiro.';
    end if;
    v_int := (v_header ->> 'note_sheet')::integer;
    if v_int < 1 or v_int > 9999 then
        raise exception 'note_sheet do conteúdo fora do limite.';
    end if;

    if jsonb_typeof(v_header -> 'mode') <> 'string'
       or (v_header ->> 'mode') not in ('day_trade_futuros', 'acoes_a_vista') then
        raise exception 'mode do conteúdo inválido.';
    end if;

    if jsonb_typeof(v_header -> 'broker_id') <> 'string'
       or (v_header ->> 'broker_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'broker_id do conteúdo precisa ser UUID minúsculo.';
    end if;
    if jsonb_typeof(v_header -> 'account_id') <> 'null'
       and (jsonb_typeof(v_header -> 'account_id') <> 'string'
            or (v_header ->> 'account_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        raise exception 'account_id do conteúdo precisa ser UUID minúsculo ou null.';
    end if;

    v_summary := data -> 'summary';
    if jsonb_typeof(v_summary) <> 'object' then
        raise exception 'summary do conteúdo precisa ser objeto.';
    end if;
    select array_agg(k order by k), count(*)
    into v_keys, v_count
    from jsonb_object_keys(v_summary) as k;
    if v_count <> 6
       or v_keys is distinct from array['gross_value','irrf','irrf_day_trade','total_conference','total_costs','total_net']::text[] then
        raise exception 'summary do conteúdo tem chave desconhecida ou ausente.';
    end if;

    v_num := fiscal.note_number_field(v_summary, 'total_costs');
    if v_num < 0 then raise exception 'total_costs do conteúdo não pode ser negativo.'; end if;
    v_num := fiscal.note_number_field(v_summary, 'irrf');
    if v_num < 0 then raise exception 'irrf do conteúdo não pode ser negativo.'; end if;
    v_num := fiscal.note_number_field(v_summary, 'irrf_day_trade');
    if v_num < 0 then raise exception 'irrf_day_trade do conteúdo não pode ser negativo.'; end if;
    perform fiscal.note_number_field(v_summary, 'gross_value');
    perform fiscal.note_number_field(v_summary, 'total_net');
    if jsonb_typeof(v_summary -> 'total_conference') <> 'null' then
        perform fiscal.note_number_field(v_summary, 'total_conference');
    end if;

    v_lines := data -> 'lines';
    if jsonb_typeof(v_lines) <> 'array' then
        raise exception 'lines do conteúdo precisa ser array.';
    end if;
    if jsonb_array_length(v_lines) < 1 or jsonb_array_length(v_lines) > 2000 then
        raise exception 'lines do conteúdo precisa ter 1 a 2000 itens.';
    end if;

    for v_line in select value from jsonb_array_elements(v_lines)
    loop
        if jsonb_typeof(v_line) <> 'object' then
            raise exception 'Cada linha do conteúdo precisa ser objeto plano.';
        end if;
        select array_agg(k order by k), count(*)
        into v_keys, v_count
        from jsonb_object_keys(v_line) as k;
        if (data ->> 'schema') = 'fiscal-nota-v1' then
            if v_count <> 10
               or v_keys is distinct from array['direction','fees','gross_value','irrf','line_number','modality','price','quantity','side','ticker']::text[] then
                raise exception 'Linha do conteudo tem chave desconhecida ou ausente.';
            end if;
        else
            if v_count <> 11
               or v_keys is distinct from array['client_line_id','direction','fees','gross_value','irrf','line_number','modality','price','quantity','side','ticker']::text[] then
                raise exception 'Linha do conteudo tem chave desconhecida ou ausente.';
            end if;
        end if;

        if (data ->> 'schema') = 'fiscal-nota-v2' then
            if jsonb_typeof(v_line -> 'client_line_id') <> 'string'
               or (v_line ->> 'client_line_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
                raise exception 'client_line_id do conteudo precisa ser UUID minusculo.';
            end if;
            if (v_line ->> 'client_line_id')::uuid = any(v_client_line_ids) then
                raise exception 'client_line_id repetido no conteudo da nota.';
            end if;
            v_client_line_ids := array_append(v_client_line_ids, (v_line ->> 'client_line_id')::uuid);
        end if;

        if jsonb_typeof(v_line -> 'line_number') <> 'number'
           or (v_line ->> 'line_number') !~ '^[0-9]{1,7}$' then
            raise exception 'line_number do conteúdo precisa ser inteiro.';
        end if;
        v_int := (v_line ->> 'line_number')::integer;
        if v_int < 1 or v_int > 1000000 then
            raise exception 'line_number do conteúdo fora do limite.';
        end if;
        if v_int = any(v_nums) then
            raise exception 'line_number repetido no conteúdo da nota.';
        end if;
        v_nums := array_append(v_nums, v_int);

        if jsonb_typeof(v_line -> 'ticker') <> 'string'
           or (v_line ->> 'ticker') !~ '^[A-Z0-9][A-Z0-9 .-]{0,19}$'
           or (v_line ->> 'ticker') !~ '[A-Z]' then
            raise exception 'ticker do conteúdo inválido (1 a 20 caracteres maiúsculos, com letra).';
        end if;
        if jsonb_typeof(v_line -> 'side') <> 'string'
           or (v_line ->> 'side') not in ('compra', 'venda') then
            raise exception 'side da linha inválido.';
        end if;
        if jsonb_typeof(v_line -> 'direction') <> 'string'
           or (v_line ->> 'direction') not in ('D', 'C') then
            raise exception 'direction da linha inválido.';
        end if;
        if jsonb_typeof(v_line -> 'modality') <> 'string'
           or (v_line ->> 'modality') not in ('comum', 'day_trade') then
            raise exception 'modality da linha inválida.';
        end if;

        v_num := fiscal.note_number_field(v_line, 'quantity');
        if v_num <= 0 or v_num > 1000000000 then
            raise exception 'quantity da linha fora do limite.';
        end if;
        v_num := fiscal.note_number_field(v_line, 'price');
        if v_num <= 0 then raise exception 'price da linha precisa ser positivo.'; end if;
        v_num := fiscal.note_number_field(v_line, 'gross_value');
        if v_num < 0 then raise exception 'gross_value da linha não pode ser negativo.'; end if;
        v_num := fiscal.note_number_field(v_line, 'fees');
        if v_num < 0 then raise exception 'fees da linha não pode ser negativo.'; end if;
        v_num := fiscal.note_number_field(v_line, 'irrf');
        if v_num < 0 then raise exception 'irrf da linha não pode ser negativo.'; end if;
    end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- A2.11 (P2.2): serializacao canonica para hash.
-- Normaliza somente a escala de valores numericos (10, 10.0 e 10.00 viram
-- 10), sem float, sem arredondar e sem alterar strings, arrays ou outros
-- campos. A ordem dos arrays e preservada.
-- ---------------------------------------------------------------------------
create or replace function fiscal.canonical_jsonb(p_value jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_result jsonb;
begin
    if p_value is null then
        return null;
    end if;

    case jsonb_typeof(p_value)
        when 'object' then
            select coalesce(
                       jsonb_object_agg(chave, fiscal.canonical_jsonb(valor) order by chave),
                       '{}'::jsonb)
              into v_result
              from jsonb_each(p_value) as t(chave, valor);
            return v_result;
        when 'array' then
            select coalesce(
                       jsonb_agg(fiscal.canonical_jsonb(valor) order by ordinalidade),
                       '[]'::jsonb)
              into v_result
              from jsonb_array_elements(p_value) with ordinality as t(valor, ordinalidade);
            return v_result;
        when 'number' then
            return to_jsonb(trim_scale((p_value #>> '{}')::numeric));
        else
            return p_value;
    end case;
end;
$$;

create or replace function fiscal.note_content_hash(p_content jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
    select fiscal.sha256_text(fiscal.canonical_jsonb(p_content)::text);
$$;

-- ---------------------------------------------------------------------------
-- A2.11 (P2.1): identidade fiscal usada pelo P2.3.
-- Remove apenas schema e client_line_id das linhas e normaliza o ticker pela
-- mesma regra do lookup (upper(btrim(...))). O ticker armazenado nao muda.
-- ---------------------------------------------------------------------------
create or replace function fiscal.note_fiscal_identity(p_content jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
    select (p_content - 'schema' - 'lines') ||
        jsonb_build_object(
            'lines',
            coalesce(
                (select jsonb_agg(
                            (linha - 'client_line_id') ||
                            jsonb_build_object(
                                'ticker', upper(btrim(linha ->> 'ticker')))
                            order by ordinalidade)
                   from jsonb_array_elements(p_content -> 'lines')
                        with ordinality as t(linha, ordinalidade)),
                '[]'::jsonb));
$$;

-- A2.8 (P2.3): a mesma regra do RPC vale para INSERT direto em notes.
-- O trigger continua SECURITY DEFINER, com search_path vazio e as mesmas
-- verificacoes de owner/identidade da 06. A comparacao ignora apenas o
-- schema e o client_line_id das linhas, normaliza o ticker e mantem os demais
-- campos e a ordem.
create or replace function fiscal.guard_note_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_content  jsonb := new.content;
    v_header   jsonb;
    v_summary  jsonb;
    v_anterior fiscal.notes%rowtype;
    v_anterior_fiscal jsonb;
    v_nova_fiscal jsonb;
begin
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatório para lançar nota.'
            using errcode = '42501';
    end if;
    if new.owner_id is distinct from auth.uid() then
        raise exception 'Nota só pode ser lançada pelo próprio dono.'
            using errcode = '42501';
    end if;

    perform fiscal.validate_note_content(v_content);
    v_header  := v_content -> 'header';
    v_summary := v_content -> 'summary';

    if (v_header ->> 'trade_date') is distinct from new.trade_date::text then
        raise exception 'trade_date do cabeçalho não confere com a coluna.';
    end if;
    if (v_header ->> 'note_number') is distinct from new.note_number then
        raise exception 'note_number do cabeçalho não confere com a coluna.';
    end if;
    if (v_header ->> 'note_sheet')::integer <> new.note_sheet then
        raise exception 'note_sheet do cabeçalho não confere com a coluna.';
    end if;
    if (v_header ->> 'mode') is distinct from new.mode then
        raise exception 'mode do cabeçalho não confere com a coluna.';
    end if;
    if (v_header ->> 'broker_id') is distinct from new.broker_id::text then
        raise exception 'broker_id do cabeçalho não confere com a coluna.';
    end if;
    if new.account_id is null then
        if jsonb_typeof(v_header -> 'account_id') <> 'null' then
            raise exception 'account_id do cabeçalho existe sem conta na nota.';
        end if;
    elsif (v_header ->> 'account_id') is distinct from new.account_id::text then
        raise exception 'account_id do cabeçalho não confere com a coluna.';
    end if;

    if fiscal.note_number_field(v_summary, 'gross_value')
           is distinct from new.gross_value
       or fiscal.note_number_field(v_summary, 'total_costs')
           is distinct from new.total_costs
       or fiscal.note_number_field(v_summary, 'total_net')
           is distinct from new.total_net
       or fiscal.note_number_field(v_summary, 'irrf')
           is distinct from new.irrf
       or fiscal.note_number_field(v_summary, 'irrf_day_trade')
           is distinct from new.irrf_day_trade then
        raise exception 'Resumo do conteúdo não confere com as colunas da nota.';
    end if;
    if jsonb_typeof(v_summary -> 'total_conference') = 'null' then
        if new.total_conference is not null then
            raise exception 'total_conference da coluna não existe no conteúdo.';
        end if;
    elsif fiscal.note_number_field(v_summary, 'total_conference')
              is distinct from new.total_conference then
        raise exception 'total_conference do conteúdo não confere com a coluna.';
    end if;

    if new.trade_date > (now() at time zone 'America/Sao_Paulo')::date then
        raise exception 'Data do pregão não pode ser futura.';
    end if;
    if new.status <> 'lancada' then
        raise exception 'Nota nova precisa nascer lançada.';
    end if;

    -- v1 mantem o hash historico da 06/07 para compatibilidade do contrato
    -- legado; v2 usa o hash canonico numericamente normalizado. O replay
    -- compara o hash canonico do conteudo armazenado quando o hash da coluna
    -- diverge por representacao numerica.
    if (v_content ->> 'schema') = 'fiscal-nota-v1' then
        new.content_sha256 := fiscal.sha256_text(v_content::text);
    else
        new.content_sha256 := fiscal.note_content_hash(v_content);
    end if;

    if new.supersedes_id is null then
        if new.version <> 1 then
            raise exception 'Primeira versão da nota precisa ter version 1.';
        end if;
    else
        select *
        into v_anterior
        from fiscal.notes
        where id = new.supersedes_id
          and owner_id = auth.uid()
        for update;

        if not found then
            raise exception 'Nota substituída não existe para este operador.'
                using errcode = '42501';
        end if;
        if v_anterior.owner_id is distinct from auth.uid() then
            raise exception 'Substituição restrita ao dono da nota.'
                using errcode = '42501';
        end if;
        if v_anterior.status <> 'lancada' then
            raise exception 'Só a versão vigente (lancada) pode ser substituída.';
        end if;
        if v_anterior.broker_id <> new.broker_id
           or v_anterior.trade_date <> new.trade_date
           or v_anterior.note_number <> new.note_number
           or v_anterior.note_sheet <> new.note_sheet
           or v_anterior.mode <> new.mode
           or v_anterior.account_id is distinct from new.account_id then
            raise exception 'A correção precisa manter a identidade da nota (corretora, conta, modo, data, número e folha).';
        end if;
        if new.version <> v_anterior.version + 1 then
            raise exception 'A correção precisa incrementar a versão em 1.';
        end if;

        v_anterior_fiscal := fiscal.note_fiscal_identity(v_anterior.content);
        v_nova_fiscal := fiscal.note_fiscal_identity(v_content);
        if v_anterior_fiscal = v_nova_fiscal then
            raise exception 'Correção sem alteração fiscal efetiva (P2.3): somente identificadores técnicos foram alterados.'
                using errcode = '22023';
        end if;

        -- Defesa adicional: o hash canonico cobre o conteudo completo,
        -- inclusive schema/client_line_id/ticker. Se ele nao mudou, nao ha
        -- correcao representacional que justifique nova versao.
        if new.content_sha256 = v_anterior.content_sha256 then
            raise exception 'A correção não alterou o conteúdo da nota.';
        end if;

        update fiscal.notes
        set status = 'substituida'
        where id = v_anterior.id
          and owner_id = auth.uid();
    end if;

    new.created_at := now();
    new.updated_at := now();
    return new;
end;
$$;

revoke all on function fiscal.guard_note_insert() from public;
revoke all on function fiscal.guard_note_insert() from anon;
revoke all on function fiscal.guard_note_insert() from authenticated;

-- create_note adaptado (A1.5)
-- DayTrade-SwingTrade — RPC create_note (fase 3).
-- Candidato: NÃO aplicar no Supabase real sem aprovação explícita.
-- Requer as migrations 01-07 aplicadas.
--
-- Princípios:
--   * SECURITY INVOKER: a RLS do chamador vale para notes/trades.
--   * owner_id vem exclusivamente de auth.uid(); não há parâmetro de dono.
--   * nota + linhas na mesma transação; qualquer falha desfaz tudo.
--   * content validado pela allowlist da Migration 06, estendida pela 08 para v2.
--   * hash calculado pelo banco; versão por substituição.
--   * P1.2: a nova versão recebe novos client_line_id; não reutiliza os da
--     versão anterior, porque o índice global por owner_id é intencional.
--   * P2.2: o hash cobre o payload exato; o replay deve reenviar o mesmo
--     conteúdo, inclusive a mesma ordem do array de lines.
--   * P2.3: corrigir sem alteração fiscal efetiva (ignorando schema e
--     client_line_id) é rejeitado antes de inserir a nova versão.

create or replace function fiscal.create_note(
    p_client_id uuid,
    p_content jsonb,
    p_supersedes_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_owner       uuid := auth.uid();
    v_header      jsonb;
    v_summary     jsonb;
    v_line        jsonb;
    v_note        fiscal.notes%rowtype;
    v_existing    fiscal.notes%rowtype;
    v_prev        fiscal.notes%rowtype;
    v_prev_fiscal jsonb;
    v_novo_fiscal jsonb;
    v_broker      uuid;
    v_account     uuid;
    v_trade_date  date;
    v_version     integer;
    v_hash        text;
    v_instrument  uuid;
    v_ticker      text;
    v_line_number integer;
    v_line_count  integer;
    v_schema      text;
    v_client_line_id uuid;
    v_constraint  text;
    v_message     text;
    v_line_collision boolean := false;
begin
    if v_owner is null then
        raise exception 'Contexto autenticado obrigatório para criar nota.'
            using errcode = '42501';
    end if;
    if p_client_id is null then
        raise exception 'client_id é obrigatório.'
            using errcode = '22023';
    end if;
    if p_content is null then
        raise exception 'content é obrigatório.'
            using errcode = '22023';
    end if;

    perform fiscal.validate_note_content(p_content);
    v_schema  := p_content ->> 'schema';
    v_header  := p_content -> 'header';
    v_summary := p_content -> 'summary';

    v_broker     := (v_header ->> 'broker_id')::uuid;
    v_account    := (v_header ->> 'account_id')::uuid;
    v_trade_date := (v_header ->> 'trade_date')::date;

    if v_account is null then
        raise exception 'account_id é obrigatório para gravar as operações; cadastre uma conta com rótulo (sem número).'
            using errcode = '22023';
    end if;

    -- P2.2: o hash cobre o payload completo, inclusive schema, client_line_id,
    -- ticker e a ordem das lines. A canonizacao normaliza apenas a escala
    -- numerica; valores numericamente iguais tem o mesmo hash.
    v_hash := fiscal.note_content_hash(p_content);

    -- Idempotência: mesmo client_id e mesmo conteúdo devolve o original.
    select *
    into v_existing
    from fiscal.notes
    where owner_id = v_owner
      and client_id = p_client_id;

    if found then
        -- Compatibilidade legada: notas antigas podem ter content_sha256
        -- calculado sobre outra representacao numerica. Nesse caso, compara
        -- o hash canonico do conteudo ja armazenado, sem reescrever o hash.
        if v_existing.content_sha256 is distinct from v_hash
           and fiscal.note_content_hash(v_existing.content) is distinct from v_hash then
            raise exception 'Conflito: client_id já existe com conteúdo diferente.'
                using errcode = 'P0001';
        end if;
        if v_existing.supersedes_id is distinct from p_supersedes_id then
            raise exception 'Conflito: client_id já existe com outra versão de origem.'
                using errcode = 'P0001';
        end if;
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'line_count', (select count(*) from fiscal.trades t where t.note_id = v_existing.id),
            'line_ids', (select jsonb_agg(jsonb_build_object('line_number', t.line_number, 'client_line_id', t.client_line_id, 'trade_id', t.id) order by t.line_number) from fiscal.trades t where t.note_id = v_existing.id),
            'created_at', v_existing.created_at
        );
    end if;

    -- Mesmo conteúdo com outro client_id: deduplica pelo hash.
    select *
    into v_existing
    from fiscal.notes
    where owner_id = v_owner
      and content_sha256 = v_hash;

    if not found then
        -- Compatibilidade com hashes legados: procura o mesmo conteudo pela
        -- identidade canonica, limitado ao mesmo owner/identidade. Nao usa a
        -- identidade fiscal do P2.3, que ignora marcadores tecnicos.
        select *
        into v_existing
        from fiscal.notes
        where owner_id = v_owner
          and fiscal.note_content_hash(content) = v_hash
          and broker_id = v_broker
          and trade_date = v_trade_date
          and note_number = (v_header ->> 'note_number')
          and note_sheet = (v_header ->> 'note_sheet')::integer
          and mode = (v_header ->> 'mode')
          and account_id is not distinct from v_account
        order by (supersedes_id is not distinct from p_supersedes_id) desc,
                 (status = 'lancada') desc, created_at desc
        limit 1;
    end if;

    if found then
        if v_existing.supersedes_id is distinct from p_supersedes_id then
            raise exception 'Conflito: conteúdo já existe em outra versão de origem.'
                using errcode = 'P0001';
        end if;
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'line_count', (select count(*) from fiscal.trades t where t.note_id = v_existing.id),
            'line_ids', (select jsonb_agg(jsonb_build_object('line_number', t.line_number, 'client_line_id', t.client_line_id, 'trade_id', t.id) order by t.line_number) from fiscal.trades t where t.note_id = v_existing.id),
            'created_at', v_existing.created_at
        );
    end if;

    if not exists (
        select 1 from fiscal.brokers b
        where b.id = v_broker and b.owner_id = v_owner
    ) then
        raise exception 'Corretora não existe para este operador.'
            using errcode = '22023';
    end if;
    if not exists (
        select 1 from fiscal.accounts a
        where a.id = v_account
          and a.owner_id = v_owner
          and a.broker_id = v_broker
    ) then
        raise exception 'Conta não existe para esta corretora/operador.'
            using errcode = '22023';
    end if;

    -- P1.2: a nova versao recebe novos client_line_id; o indice global
    -- impede reutilizar identificadores da versao anterior.
    -- P2.3: comparar o conteudo fiscal da versao anterior com o novo. O
    -- schema e o client_line_id das linhas sao marcadores tecnicos; todos os
    -- demais campos, inclusive a ordem das linhas, permanecem significativos.
    if p_supersedes_id is null then
        v_version := 1;
    else
        select *
        into v_prev
        from fiscal.notes
        where id = p_supersedes_id
          and owner_id = v_owner;

        if not found then
            raise exception 'Nota a substituir não existe para este operador.'
                using errcode = '42501';
        end if;
        if v_prev.status <> 'lancada' then
            raise exception 'Só a versão vigente (lancada) pode ser substituída.'
                using errcode = '22023';
        end if;

        v_prev_fiscal := fiscal.note_fiscal_identity(v_prev.content);
        v_novo_fiscal := fiscal.note_fiscal_identity(p_content);
        if v_prev_fiscal = v_novo_fiscal then
            raise exception 'Correção sem alteração fiscal efetiva (P2.3): somente identificadores técnicos foram alterados.'
                using errcode = '22023';
        end if;

        v_version := v_prev.version + 1;
    end if;

    insert into fiscal.notes (
        owner_id, client_id, broker_id, account_id, mode, note_number,
        note_sheet, trade_date, gross_value, total_costs, total_net,
        irrf, irrf_day_trade, total_conference, content, content_sha256,
        supersedes_id, version
    ) values (
        v_owner, p_client_id, v_broker, v_account,
        v_header ->> 'mode',
        v_header ->> 'note_number',
        (v_header ->> 'note_sheet')::integer,
        v_trade_date,
        (v_summary ->> 'gross_value')::numeric,
        (v_summary ->> 'total_costs')::numeric,
        (v_summary ->> 'total_net')::numeric,
        (v_summary ->> 'irrf')::numeric,
        (v_summary ->> 'irrf_day_trade')::numeric,
        case when jsonb_typeof(v_summary -> 'total_conference') = 'null'
             then null
             else (v_summary ->> 'total_conference')::numeric
        end,
        p_content,
        v_hash,
        p_supersedes_id,
        v_version
    )
    returning * into v_note;

    for v_line in select value from jsonb_array_elements(p_content -> 'lines')
    loop
        if v_schema = 'fiscal-nota-v1' then
            v_client_line_id := gen_random_uuid();
        else
            v_client_line_id := (v_line ->> 'client_line_id')::uuid;
        end if;
        v_ticker := upper(btrim(v_line ->> 'ticker'));
        v_line_number := (v_line ->> 'line_number')::integer;

        select i.id
        into v_instrument
        from fiscal.instruments i
        where i.ticker = v_ticker;

        if not found then
            raise exception 'Instrumento % não cadastrado no catálogo.', v_ticker
                using errcode = 'P0002';
        end if;

        insert into fiscal.trades (
            owner_id, account_id, instrument_id, trade_date, executed_at,
            side, quantity, price, gross_value, fees, irrf, modality,
            execution_ref, note_id, line_number, direction, client_line_id
        ) values (
            v_owner, v_account, v_instrument, v_trade_date,
            (v_trade_date::timestamp at time zone 'America/Sao_Paulo'),
            v_line ->> 'side',
            (v_line ->> 'quantity')::numeric,
            (v_line ->> 'price')::numeric,
            (v_line ->> 'gross_value')::numeric,
            (v_line ->> 'fees')::numeric,
            (v_line ->> 'irrf')::numeric,
            v_line ->> 'modality',
            p_client_id::text || ':' || v_line_number::text,
            v_note.id,
            v_line_number,
            v_line ->> 'direction',
            v_client_line_id
        );
    end loop;

    v_line_count := jsonb_array_length(p_content -> 'lines');

    return jsonb_build_object(
        'status', 'created',
        'replayed', false,
        'id', v_note.id,
        'client_id', v_note.client_id,
        'version', v_note.version,
        'note_status', v_note.status,
        'supersedes_id', v_note.supersedes_id,
        'content_sha256', v_note.content_sha256,
        'line_count', v_line_count,
        'line_ids', (select jsonb_agg(jsonb_build_object('line_number', t.line_number, 'client_line_id', t.client_line_id, 'trade_id', t.id) order by t.line_number) from fiscal.trades t where t.note_id = v_note.id),
        'created_at', v_note.created_at
    );

exception
    when unique_violation then
        get stacked diagnostics
            v_constraint = constraint_name,
            v_message = message_text;

        -- P2.1: a colisao do indice de client_line_id tem tratamento proprio,
        -- mas ainda pode ser um replay legitimo de uma corrida com o mesmo
        -- conteudo. As buscas abaixo decidem entre replay e colisao real.
        v_line_collision :=
            v_constraint = 'trades_owner_client_line_uq'
            or coalesce(v_message, '') like '%trades_owner_client_line_uq%';

        -- Corrida de reenvio: outra transação pode ter criado a mesma nota.
        select *
        into v_existing
        from fiscal.notes
        where owner_id = v_owner
          and client_id = p_client_id;

        if found then
            if (v_existing.content_sha256 is distinct from v_hash
                and fiscal.note_content_hash(v_existing.content) is distinct from v_hash)
               or v_existing.supersedes_id is distinct from p_supersedes_id then
                raise exception 'Conflito: client_id já existe com outro conteúdo/origem.'
                    using errcode = 'P0001';
            end if;
            return jsonb_build_object(
                'status', 'replayed',
                'replayed', true,
                'id', v_existing.id,
                'client_id', v_existing.client_id,
                'version', v_existing.version,
                'note_status', v_existing.status,
                'supersedes_id', v_existing.supersedes_id,
                'content_sha256', v_existing.content_sha256,
                'line_count', (select count(*) from fiscal.trades t where t.note_id = v_existing.id),
                'line_ids', (select jsonb_agg(jsonb_build_object('line_number', t.line_number, 'client_line_id', t.client_line_id, 'trade_id', t.id) order by t.line_number) from fiscal.trades t where t.note_id = v_existing.id),
                'created_at', v_existing.created_at
            );
        end if;

        select *
        into v_existing
        from fiscal.notes
        where owner_id = v_owner
          and content_sha256 = v_hash;

        if not found then
            select *
            into v_existing
            from fiscal.notes
            where owner_id = v_owner
              and fiscal.note_content_hash(content) = v_hash
              and broker_id = v_broker
              and trade_date = v_trade_date
              and note_number = (v_header ->> 'note_number')
              and note_sheet = (v_header ->> 'note_sheet')::integer
              and mode = (v_header ->> 'mode')
              and account_id is not distinct from v_account
            order by (supersedes_id is not distinct from p_supersedes_id) desc,
                     (status = 'lancada') desc, created_at desc
            limit 1;
        end if;

        if found then
            if v_existing.supersedes_id is distinct from p_supersedes_id then
                if v_line_collision then
                    raise exception 'client_line_id já está associado a outra operação; gere novos identificadores para a nova nota.'
                        using errcode = '23505';
                end if;
                raise exception 'Conflito: conteúdo já existe em outra origem.'
                    using errcode = 'P0001';
            end if;
            return jsonb_build_object(
                'status', 'replayed',
                'replayed', true,
                'id', v_existing.id,
                'client_id', v_existing.client_id,
                'version', v_existing.version,
                'note_status', v_existing.status,
                'supersedes_id', v_existing.supersedes_id,
                'content_sha256', v_existing.content_sha256,
                'line_count', (select count(*) from fiscal.trades t where t.note_id = v_existing.id),
                'line_ids', (select jsonb_agg(jsonb_build_object('line_number', t.line_number, 'client_line_id', t.client_line_id, 'trade_id', t.id) order by t.line_number) from fiscal.trades t where t.note_id = v_existing.id),
                'created_at', v_existing.created_at
            );
        end if;

        if v_line_collision then
            raise exception 'client_line_id já está associado a outra operação; gere novos identificadores para a nova nota.'
                using errcode = '23505';
        end if;

        raise exception 'Conflito de nota (%).', coalesce(v_constraint, 'restrição única')
            using errcode = 'P0001';
end;
$$;

comment on function fiscal.create_note(uuid, jsonb, uuid) is
  'Cria nota + operações atomicamente; owner_id vem de auth.uid(); SECURITY INVOKER.';

-- A RPC é invoker e chama funções puras da 06/08 (validação, conversão
-- numérica e hash). Elas não acessam tabelas; a execução é liberada só para
-- authenticated.
grant execute on function fiscal.validate_note_content(jsonb) to authenticated;
grant execute on function fiscal.note_number_field(jsonb, text) to authenticated;
grant execute on function fiscal.sha256_text(text) to authenticated;

revoke all on function fiscal.canonical_jsonb(jsonb) from public;
revoke all on function fiscal.canonical_jsonb(jsonb) from anon;
revoke all on function fiscal.canonical_jsonb(jsonb) from authenticated;
grant execute on function fiscal.canonical_jsonb(jsonb) to authenticated;

revoke all on function fiscal.note_content_hash(jsonb) from public;
revoke all on function fiscal.note_content_hash(jsonb) from anon;
revoke all on function fiscal.note_content_hash(jsonb) from authenticated;
grant execute on function fiscal.note_content_hash(jsonb) to authenticated;

revoke all on function fiscal.note_fiscal_identity(jsonb) from public;
revoke all on function fiscal.note_fiscal_identity(jsonb) from anon;
revoke all on function fiscal.note_fiscal_identity(jsonb) from authenticated;
grant execute on function fiscal.note_fiscal_identity(jsonb) to authenticated;

revoke all on function fiscal.create_note(uuid, jsonb, uuid) from public;
revoke all on function fiscal.create_note(uuid, jsonb, uuid) from anon;
grant execute on function fiscal.create_note(uuid, jsonb, uuid) to authenticated;


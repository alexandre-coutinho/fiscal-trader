-- DayTrade-SwingTrade — nota de corretagem digitada e vínculo com trades.
-- Unidade 4 (proposta). Nada aqui é executado automaticamente: a migration só
-- roda quando o operador autorizar, pelo runner fiscal/scripts/apply_migrations.py.
--
-- Convenções:
--   * dinheiro em numeric(18,2); quantidade em numeric(20,6);
--   * todo dado do operador tem owner_id e RLS, nesta mesma migration;
--   * nota lançada é append-only: correção é uma nova versão (supersedes_id);
--   * o conteúdo integral fica em notes.content (jsonb), com hash calculado
--     pelo banco; trades é a projeção normalizada, não a fonte do histórico;
--   * sinal monetário: D (débito) negativo, C (crédito) positivo;
--   * nenhuma tabela em `public`; o schema é `fiscal`.

-- ---------------------------------------------------------------------------
-- Hash canônico do conteúdo
-- ---------------------------------------------------------------------------

create or replace function fiscal.sha256_text(value text)
returns text
language sql
immutable
set search_path = ''
as $$
    select encode(sha256(convert_to(value, 'UTF8')), 'hex');
$$;

comment on function fiscal.sha256_text(text) is
  'SHA-256 hexadecimal de texto UTF-8. Immutable porque a conversão fixa UTF-8 e o encoding do banco não muda.';

-- ---------------------------------------------------------------------------
-- Guardas de conteúdo: nada de dado pessoal, estrutura mínima verificada
-- ---------------------------------------------------------------------------

create or replace function fiscal.note_has_forbidden_key(data jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
    chave text;
    valor jsonb;
begin
    if jsonb_typeof(data) = 'object' then
        for chave, valor in
            select key, value from jsonb_each(data)
        loop
            if lower(chave) = any (array[
                'cpf', 'cnpj', 'nome', 'name', 'nome_titular', 'titular',
                'endereco', 'endereço', 'conta', 'numero_conta', 'num_conta',
                'account_number', 'agencia', 'agência', 'senha', 'password',
                'token', 'secret', 'segredo', 'pdf', 'arquivo', 'file',
                'storage_path', 'email', 'telefone', 'rg', 'passaporte',
                'documento_identidade', 'data_nascimento'
            ]) then
                return true;
            end if;
            if fiscal.note_has_forbidden_key(valor) then
                return true;
            end if;
        end loop;
    elsif jsonb_typeof(data) = 'array' then
        for valor in select * from jsonb_array_elements(data)
        loop
            if fiscal.note_has_forbidden_key(valor) then
                return true;
            end if;
        end loop;
    end if;
    return false;
end;
$$;

comment on function fiscal.note_has_forbidden_key(jsonb) is
  'Recusa chave de dado pessoal em qualquer nível do conteúdo da nota.';

create or replace function fiscal.note_number_field(data jsonb, chave text)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
begin
    if data is null or jsonb_typeof(data -> chave) <> 'number' then
        raise exception 'Campo numérico obrigatório ausente no conteúdo da nota: %.', chave;
    end if;
    return (data ->> chave)::numeric;
end;
$$;

-- ---------------------------------------------------------------------------
-- Nota de corretagem
-- ---------------------------------------------------------------------------

create table if not exists fiscal.notes (
    id                uuid primary key default gen_random_uuid(),
    owner_id          uuid not null default auth.uid(),
    client_id         uuid not null,
    broker_id         uuid not null,
    account_id        uuid,
    mode              text not null check (mode in ('day_trade_futuros', 'acoes_a_vista')),
    note_number       text not null,
    note_sheet        integer not null default 1,
    trade_date        date not null,
    source            text not null default 'manual' check (source = 'manual'),
    status            text not null default 'lancada'
                          check (status in ('lancada', 'substituida')),
    version           integer not null default 1,
    supersedes_id     uuid,
    gross_value       numeric(18,2) not null,
    total_costs       numeric(18,2) not null default 0,
    total_net         numeric(18,2) not null,
    irrf              numeric(18,2) not null default 0,
    irrf_day_trade    numeric(18,2) not null default 0,
    total_conference  numeric(18,2),
    content           jsonb not null,
    content_sha256    text not null,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now(),
    unique (id, owner_id),
    unique (owner_id, client_id),
    unique (owner_id, content_sha256),
    unique (owner_id, supersedes_id),
    foreign key (broker_id, owner_id) references fiscal.brokers (id, owner_id),
    foreign key (account_id, owner_id) references fiscal.accounts (id, owner_id),
    foreign key (supersedes_id, owner_id) references fiscal.notes (id, owner_id),
    constraint notes_number_not_blank check (btrim(note_number) <> ''),
    constraint notes_sheet_positive check (note_sheet > 0),
    constraint notes_version_positive check (version > 0),
    constraint notes_costs_non_negative check (total_costs >= 0),
    constraint notes_irrf_non_negative check (irrf >= 0 and irrf_day_trade >= 0),
    constraint notes_version_root check (
        (supersedes_id is null and version = 1)
        or (supersedes_id is not null and version > 1)),
    constraint notes_content_object check (jsonb_typeof(content) = 'object'),
    constraint notes_content_size check (octet_length(content::text) <= 1048576)
);

comment on table fiscal.notes is
  'Nota de corretagem digitada. Lançada é imutável; correção é nova versão ligada por supersedes_id.';
comment on column fiscal.notes.client_id is
  'UUID gerado no dispositivo; reenvio idempotente usa (owner_id, client_id).';
comment on column fiscal.notes.content is
  'Conteúdo integral da nota (schema fiscal-nota-v1). Não contém nome, CPF, conta, senha nem arquivo.';
comment on column fiscal.notes.content_sha256 is
  'SHA-256 do conteúdo canônico jsonb; gerado pelo banco, nunca aceito do cliente.';

create unique index if not exists notes_identity_uq
    on fiscal.notes (owner_id, broker_id, trade_date, note_number, note_sheet)
    where status = 'lancada';

create index if not exists notes_owner_updated_idx
    on fiscal.notes (owner_id, updated_at desc);

create index if not exists notes_owner_date_idx
    on fiscal.notes (owner_id, trade_date desc);

-- ---------------------------------------------------------------------------
-- Vínculo da linha de negociação com a nota
-- ---------------------------------------------------------------------------

alter table fiscal.trades add column if not exists note_id uuid;
alter table fiscal.trades add column if not exists line_number integer;
alter table fiscal.trades add column if not exists direction text;

alter table fiscal.trades drop constraint if exists trades_note_fk;
alter table fiscal.trades
    add constraint trades_note_fk
    foreign key (note_id, owner_id) references fiscal.notes (id, owner_id);

alter table fiscal.trades drop constraint if exists trades_note_link;
alter table fiscal.trades
    add constraint trades_note_link
    check ((note_id is null) = (line_number is null));

alter table fiscal.trades drop constraint if exists trades_line_positive;
alter table fiscal.trades
    add constraint trades_line_positive
    check (line_number is null or line_number > 0);

alter table fiscal.trades drop constraint if exists trades_direction_valid;
alter table fiscal.trades
    add constraint trades_direction_valid
    check (direction is null or direction in ('D', 'C'));

alter table fiscal.trades drop constraint if exists trades_direction_side;
alter table fiscal.trades
    add constraint trades_direction_side
    check (direction is null
           or (side = 'compra' and direction = 'D')
           or (side = 'venda' and direction = 'C'));

alter table fiscal.trades drop constraint if exists trades_note_direction;
alter table fiscal.trades
    add constraint trades_note_direction
    check (note_id is null or direction is not null);

create unique index if not exists trades_note_line_uq
    on fiscal.trades (note_id, line_number)
    where note_id is not null;

create index if not exists trades_note_idx
    on fiscal.trades (owner_id, note_id);

-- Vencimento do instrumento derivativo (futuro/opção).
alter table fiscal.instruments add column if not exists expiry_date date;

alter table fiscal.instruments drop constraint if exists instruments_expiry_derivative;
alter table fiscal.instruments
    add constraint instruments_expiry_derivative
    check (expiry_date is null
           or asset_category in ('opcao', 'futuro_indice', 'futuro_dolar'));

-- ---------------------------------------------------------------------------
-- Invariantes da nota
-- ---------------------------------------------------------------------------

create or replace function fiscal.guard_note_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_content    jsonb;
    v_linha      jsonb;
    v_anterior   fiscal.notes%rowtype;
    v_linhas     integer;
    v_numeros    integer[];
begin
    v_content := new.content;

    if jsonb_typeof(v_content) <> 'object' then
        raise exception 'O conteúdo da nota precisa ser um objeto JSON.';
    end if;
    if v_content ->> 'schema' is distinct from 'fiscal-nota-v1' then
        raise exception 'Schema do conteúdo da nota precisa ser fiscal-nota-v1.';
    end if;
    if jsonb_typeof(v_content -> 'header') <> 'object'
       or jsonb_typeof(v_content -> 'summary') <> 'object'
       or jsonb_typeof(v_content -> 'lines') <> 'array' then
        raise exception 'O conteúdo precisa de header (objeto), summary (objeto) e lines (array).';
    end if;

    v_linhas := jsonb_array_length(v_content -> 'lines');
    if v_linhas < 1 or v_linhas > 2000 then
        raise exception 'A nota precisa de 1 a 2000 linhas; recebeu %.', v_linhas;
    end if;

    if fiscal.note_has_forbidden_key(v_content) then
        raise exception 'O conteúdo da nota não pode conter chave de dado pessoal.';
    end if;

    if (v_content -> 'header' ->> 'trade_date') is distinct from new.trade_date::text then
        raise exception 'trade_date do cabeçalho não confere com a coluna.';
    end if;
    if (v_content -> 'header' ->> 'note_number') is distinct from new.note_number then
        raise exception 'note_number do cabeçalho não confere com a coluna.';
    end if;
    if (v_content -> 'header' ->> 'note_sheet') is null
       or (v_content -> 'header' ->> 'note_sheet') !~ '^[0-9]+$'
       or (v_content -> 'header' ->> 'note_sheet')::integer <> new.note_sheet then
        raise exception 'note_sheet do cabeçalho não confere com a coluna.';
    end if;
    if (v_content -> 'header' ->> 'mode') is distinct from new.mode then
        raise exception 'mode do cabeçalho não confere com a coluna.';
    end if;
    if (v_content -> 'header' ->> 'broker_id') is distinct from new.broker_id::text then
        raise exception 'broker_id do cabeçalho não confere com a coluna.';
    end if;
    if new.account_id is not null
       and (v_content -> 'header' ->> 'account_id') is distinct from new.account_id::text then
        raise exception 'account_id do cabeçalho não confere com a coluna.';
    end if;
    if new.account_id is null
       and (v_content -> 'header' ->> 'account_id') is not null then
        raise exception 'account_id do cabeçalho existe sem conta na nota.';
    end if;

    if fiscal.note_number_field(v_content -> 'summary', 'gross_value')
           is distinct from new.gross_value
       or fiscal.note_number_field(v_content -> 'summary', 'total_costs')
           is distinct from new.total_costs
       or fiscal.note_number_field(v_content -> 'summary', 'total_net')
           is distinct from new.total_net
       or fiscal.note_number_field(v_content -> 'summary', 'irrf')
           is distinct from new.irrf
       or fiscal.note_number_field(v_content -> 'summary', 'irrf_day_trade')
           is distinct from new.irrf_day_trade then
        raise exception 'Resumo do conteúdo não confere com as colunas da nota.';
    end if;
    if v_content -> 'summary' ? 'total_conference' then
        if fiscal.note_number_field(v_content -> 'summary', 'total_conference')
               is distinct from new.total_conference then
            raise exception 'total_conference do conteúdo não confere com a coluna.';
        end if;
    elsif new.total_conference is not null then
        raise exception 'total_conference da coluna não existe no conteúdo.';
    end if;

    for v_linha in select value from jsonb_array_elements(v_content -> 'lines')
    loop
        if jsonb_typeof(v_linha) <> 'object' then
            raise exception 'Cada linha da nota precisa ser um objeto.';
        end if;
        if (v_linha ->> 'line_number') is null
           or (v_linha ->> 'line_number') !~ '^[0-9]+$'
           or (v_linha ->> 'line_number')::integer <= 0 then
            raise exception 'Linha do conteúdo sem line_number inteiro positivo.';
        end if;
        if (v_linha ->> 'ticker') is null or btrim(v_linha ->> 'ticker') = '' then
            raise exception 'Linha do conteúdo sem ticker.';
        end if;
        if (v_linha ->> 'side') not in ('compra', 'venda') then
            raise exception 'Linha do conteúdo com side inválido.';
        end if;
        if (v_linha ->> 'direction') not in ('D', 'C') then
            raise exception 'Linha do conteúdo com direction inválido.';
        end if;
        if (v_linha ->> 'modality') not in ('comum', 'day_trade') then
            raise exception 'Linha do conteúdo com modality inválida.';
        end if;
        perform fiscal.note_number_field(v_linha, 'line_number');
        perform fiscal.note_number_field(v_linha, 'quantity');
        perform fiscal.note_number_field(v_linha, 'price');
        perform fiscal.note_number_field(v_linha, 'gross_value');
    end loop;

    select array_agg((value ->> 'line_number')::integer order by (value ->> 'line_number')::integer)
    into v_numeros
    from jsonb_array_elements(v_content -> 'lines');

    if array_length(v_numeros, 1) <> v_linhas
       or v_numeros <> (select array_agg(distinct n order by n) from unnest(v_numeros) n) then
        raise exception 'line_number repetido no conteúdo da nota.';
    end if;

    if new.trade_date > (now() at time zone 'America/Sao_Paulo')::date then
        raise exception 'Data do pregão não pode ser futura.';
    end if;

    if new.status <> 'lancada' then
        raise exception 'Nota nova precisa nascer lançada.';
    end if;

    -- O hash é sempre calculado pelo banco; valor enviado pelo cliente é ignorado.
    new.content_sha256 := fiscal.sha256_text(v_content::text);

    if new.supersedes_id is null then
        if new.version <> 1 then
            raise exception 'Primeira versão da nota precisa ter version 1.';
        end if;
    else
        select *
        into v_anterior
        from fiscal.notes
        where id = new.supersedes_id
          and owner_id = new.owner_id
        for update;

        if not found then
            raise exception 'Nota substituída não existe para este operador.';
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

        if new.content_sha256 = v_anterior.content_sha256 then
            raise exception 'A correção não alterou o conteúdo da nota.';
        end if;

        update fiscal.notes
        set status = 'substituida'
        where id = v_anterior.id
          and owner_id = v_anterior.owner_id;
    end if;

    new.created_at := now();
    new.updated_at := now();
    return new;
end;
$$;

create or replace function fiscal.guard_note_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if (to_jsonb(new) - 'status' - 'updated_at')
       is distinct from (to_jsonb(old) - 'status' - 'updated_at') then
        raise exception 'Nota lançada é imutável; corrija com uma nova versão.';
    end if;

    if new.status is distinct from old.status then
        if not (old.status = 'lancada' and new.status = 'substituida') then
            raise exception 'Transição de situação da nota não permitida.';
        end if;
    end if;

    return new;
end;
$$;

create or replace function fiscal.guard_trade_note_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if old.note_id is null and new.note_id is not null then
        raise exception 'Vínculo de linha só é aceito na carga da nota.';
    end if;

    if old.note_id is not null then
        if new.note_id is distinct from old.note_id
           or new.line_number is distinct from old.line_number
           or new.instrument_id is distinct from old.instrument_id
           or new.account_id is distinct from old.account_id
           or new.executed_at is distinct from old.executed_at
           or new.side is distinct from old.side
           or new.direction is distinct from old.direction
           or new.quantity is distinct from old.quantity
           or new.price is distinct from old.price
           or new.gross_value is distinct from old.gross_value
           or new.fees is distinct from old.fees
           or new.irrf is distinct from old.irrf
           or new.modality is distinct from old.modality
           or new.trade_date is distinct from old.trade_date then
            raise exception 'Linha de nota é imutável; corrija com uma nova versão da nota.';
        end if;
    end if;
    return new;
end;
$$;


create or replace function fiscal.guard_trade_note_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_nota  fiscal.notes%rowtype;
    v_linha jsonb;
    v_ticker text;
begin
    if new.note_id is null then
        return new;
    end if;

    select *
    into v_nota
    from fiscal.notes
    where id = new.note_id
      and owner_id = new.owner_id;

    if not found then
        raise exception 'Nota da linha não existe para este operador.';
    end if;
    if v_nota.status <> 'lancada' then
        raise exception 'Linha só pode entrar em nota vigente (lancada).';
    end if;

    select value
    into v_linha
    from jsonb_array_elements(v_nota.content -> 'lines')
    where (value ->> 'line_number')::integer = new.line_number
    limit 1;

    if v_linha is null then
        raise exception 'line_number % não existe no conteúdo da nota.', new.line_number;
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

create or replace function fiscal.check_note_lines()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_linhas integer;
    v_trades integer;
begin
    v_linhas := jsonb_array_length(new.content -> 'lines');

    select count(*)
    into v_trades
    from fiscal.trades
    where note_id = new.id
      and owner_id = new.owner_id;

    if v_trades <> v_linhas then
        raise exception 'Nota % tem % linha(s) no conteúdo e % em trades.',
            new.id, v_linhas, v_trades;
    end if;

    if exists (
        select 1
        from jsonb_array_elements(new.content -> 'lines') as linha
        where not exists (
            select 1
            from fiscal.trades t
            where t.note_id = new.id
              and t.owner_id = new.owner_id
              and t.line_number = (linha ->> 'line_number')::integer
        )
    ) then
        raise exception 'Nem toda linha do conteúdo foi gravada em trades.';
    end if;

    return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Gatilhos
-- ---------------------------------------------------------------------------

drop trigger if exists notes_guard_insert on fiscal.notes;
create trigger notes_guard_insert
    before insert on fiscal.notes
    for each row execute function fiscal.guard_note_insert();

drop trigger if exists notes_guard_update on fiscal.notes;
create trigger notes_guard_update
    before update on fiscal.notes
    for each row execute function fiscal.guard_note_update();

drop trigger if exists notes_touch on fiscal.notes;
create trigger notes_touch
    before update on fiscal.notes
    for each row execute function fiscal.touch_updated_at();

drop trigger if exists notes_audit on fiscal.notes;
create trigger notes_audit
    after insert or update on fiscal.notes
    for each row execute function fiscal.log_change();

drop trigger if exists notes_append_only on fiscal.notes;
create trigger notes_append_only
    before delete on fiscal.notes
    for each row execute function fiscal.reject_mutation();

drop trigger if exists notes_lines_complete on fiscal.notes;
create constraint trigger notes_lines_complete
    after insert on fiscal.notes
    deferrable initially deferred
    for each row execute function fiscal.check_note_lines();

drop trigger if exists trades_note_insert_guard on fiscal.trades;
create trigger trades_note_insert_guard
    before insert on fiscal.trades
    for each row execute function fiscal.guard_trade_note_insert();

drop trigger if exists trades_note_link_guard on fiscal.trades;
create trigger trades_note_link_guard
    before update on fiscal.trades
    for each row execute function fiscal.guard_trade_note_link();

-- ---------------------------------------------------------------------------
-- RLS, privilégios e exposição
-- ---------------------------------------------------------------------------

alter table fiscal.notes enable row level security;

create policy notes_select_own on fiscal.notes
    for select to authenticated using (owner_id = (select auth.uid()));
create policy notes_insert_own on fiscal.notes
    for insert to authenticated with check (owner_id = (select auth.uid()));

-- Sem UPDATE e sem DELETE para o cliente: a substituição é feita pela trigger
-- security definer; o histórico não se apaga.
grant select, insert on fiscal.notes to authenticated;
revoke all on fiscal.notes from anon;
revoke all on fiscal.notes from public;

revoke all on function fiscal.sha256_text(text) from public;
revoke all on function fiscal.sha256_text(text) from anon;
revoke all on function fiscal.sha256_text(text) from authenticated;
revoke all on function fiscal.note_has_forbidden_key(jsonb) from public;
revoke all on function fiscal.note_has_forbidden_key(jsonb) from anon;
revoke all on function fiscal.note_has_forbidden_key(jsonb) from authenticated;
revoke all on function fiscal.note_number_field(jsonb, text) from public;
revoke all on function fiscal.note_number_field(jsonb, text) from anon;
revoke all on function fiscal.note_number_field(jsonb, text) from authenticated;
revoke all on function fiscal.guard_note_insert() from public;
revoke all on function fiscal.guard_note_insert() from anon;
revoke all on function fiscal.guard_note_insert() from authenticated;
revoke all on function fiscal.guard_note_update() from public;
revoke all on function fiscal.guard_note_update() from anon;
revoke all on function fiscal.guard_note_update() from authenticated;
revoke all on function fiscal.guard_trade_note_link() from public;
revoke all on function fiscal.guard_trade_note_link() from anon;
revoke all on function fiscal.guard_trade_note_link() from authenticated;
revoke all on function fiscal.guard_trade_note_insert() from public;
revoke all on function fiscal.guard_trade_note_insert() from anon;
revoke all on function fiscal.guard_trade_note_insert() from authenticated;
revoke all on function fiscal.check_note_lines() from public;
revoke all on function fiscal.check_note_lines() from anon;
revoke all on function fiscal.check_note_lines() from authenticated;

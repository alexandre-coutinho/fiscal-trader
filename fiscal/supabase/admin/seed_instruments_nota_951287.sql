-- Seed administrativo para a preparação da nota 951.287.
-- Executar manualmente, somente após conferir o schema remoto e os catálogos.
-- AINDA NÃO FOI EXECUTADO. Nao e migration e nao e chamado pela aplicacao.

begin;

do $$
declare
    v_categories integer;
begin
    select count(*) into v_categories
    from fiscal.asset_categories
    where code in ('futuro_dolar', 'futuro_indice');

    if v_categories <> 2 then
        raise exception 'Categorias de referencia ausentes: futuro_dolar/futuro_indice.';
    end if;

    if exists (
        select 1
        from (values
            ('WDO F27', 'futuro_dolar'::text, date '2027-01-04'),
            ('WIN Z26', 'futuro_indice'::text, date '2026-12-16')
        ) as esperado(ticker, asset_category, expiry_date)
        join fiscal.instruments atual using (ticker)
        where atual.asset_category <> esperado.asset_category
           or atual.expiry_date is distinct from esperado.expiry_date
    ) then
        raise exception 'Instrumento existente diverge da categoria ou vencimento esperado.';
    end if;
end;
$$;

insert into fiscal.instruments (ticker, asset_category, expiry_date)
values
    ('WDO F27', 'futuro_dolar', date '2027-01-04'),
    ('WIN Z26', 'futuro_indice', date '2026-12-16')
on conflict (ticker) do nothing;

do $$
begin
    if not exists (
        select 1 from fiscal.instruments
        where ticker = 'WDO F27'
          and asset_category = 'futuro_dolar'
          and expiry_date = date '2027-01-04'
    ) then
        raise exception 'WDO F27 nao foi confirmado no catalogo.';
    end if;

    if not exists (
        select 1 from fiscal.instruments
        where ticker = 'WIN Z26'
          and asset_category = 'futuro_indice'
          and expiry_date = date '2026-12-16'
    ) then
        raise exception 'WIN Z26 nao foi confirmado no catalogo.';
    end if;
end;
$$;

commit;
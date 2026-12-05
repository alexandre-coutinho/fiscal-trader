-- DayTrade-SwingTrade — ajustes da Unidade 3 nos créditos históricos.
-- Nada foi executado: migration preparada para o projeto Supabase futuro.

-- Mercado não informado, para crédito cuja origem não detalha o mercado.
insert into fiscal.markets (code, label) values
    ('outro', 'Mercado não informado')
on conflict (code) do nothing;

-- O ano de origem pode ser desconhecido (ex.: "prejuízo anterior a 2019").
alter table fiscal.credit_lots alter column origin_year drop not null;

alter table fiscal.credit_lots
    drop constraint if exists credit_lots_month_requires_year;
alter table fiscal.credit_lots
    add constraint credit_lots_month_requires_year
    check (origin_month is null or origin_year is not null);

-- Evidência usada na homologação: precisa ser distinta do relato de origem.
alter table fiscal.credit_lots
    add column if not exists evidence_reference text;

alter table fiscal.credit_lots
    drop constraint if exists credit_lots_homologated_evidence;
alter table fiscal.credit_lots
    add constraint credit_lots_homologated_evidence
    check (status <> 'homologado' or evidence_reference is not null);

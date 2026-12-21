-- Correção administrativa do vencimento do contrato WIN G27.
-- Referência: especificação oficial B3 do Futuro Mini de Ibovespa:
-- vencimento na quarta-feira mais próxima do dia 15 do mês do contrato.
-- Para fevereiro/2027, a data é 17/02/2027.
-- Fonte: https://www.b3.com.br/pt_br/produtos-e-servicos/negociacao/renda-variavel/futuro-mini-de-ibovespa.htm
--
-- Script fora de migrations. Idempotente e restrito ao instrumento WIN G27.
-- Não altera trades, notas, posições ou qualquer outro instrumento.
-- A correção já foi aplicada e verificada no projeto remoto em 19/12/2026;
-- este arquivo documenta a operação e permite reproduzi-la em outro ambiente
-- somente se o vencimento ainda estiver exatamente no valor antigo.

BEGIN;

DO $$
DECLARE
    v_asset_category text;
    v_expiry_date date;
BEGIN
    SELECT asset_category, expiry_date
      INTO v_asset_category, v_expiry_date
      FROM fiscal.instruments
     WHERE ticker = 'WIN G27'
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'WIN G27 ausente do catálogo; nenhuma alteração realizada.';
    END IF;

    IF v_asset_category <> 'futuro_indice' THEN
        RAISE EXCEPTION 'Categoria inesperada para WIN G27: %.', v_asset_category;
    END IF;

    IF v_expiry_date = DATE '2027-02-18' THEN
        UPDATE fiscal.instruments
           SET expiry_date = DATE '2027-02-17'
         WHERE ticker = 'WIN G27'
           AND asset_category = 'futuro_indice'
           AND expiry_date = DATE '2027-02-18';
    ELSIF v_expiry_date <> DATE '2027-02-17' THEN
        RAISE EXCEPTION
            'Vencimento inesperado para WIN G27: %. Esperado 17/02/2027 ou valor antigo 18/02/2027.',
            v_expiry_date;
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM fiscal.instruments
         WHERE ticker = 'WIN G27'
           AND asset_category = 'futuro_indice'
           AND expiry_date = DATE '2027-02-17'
    ) THEN
        RAISE EXCEPTION 'A confirmação final de WIN G27 falhou.';
    END IF;
END;
$$;

COMMIT;

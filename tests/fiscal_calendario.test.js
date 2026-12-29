import test from "node:test";
import assert from "node:assert/strict";
import FiscalCalendario from "../site-fiscal/fiscal-calendario.js";

test("mantém 29/01/2027 para a competência dezembro de 2026", () => {
  assert.equal(FiscalCalendario.vencimentoDarf("2026-12"), "29/01/2027");
});

test("inclui feriados nacionais fixos de 2027, inclusive 20 de novembro", () => {
  const datas = FiscalCalendario.diasNaoUteisFinanceiros(2027).map((item) => item.data);
  for (const data of [
    "2027-01-01", "2027-04-21", "2027-05-01", "2027-09-07",
    "2027-10-12", "2027-11-02", "2027-11-15", "2027-11-20", "2027-12-25"
  ]) {
    assert.ok(datas.includes(data), "feriado ausente: " + data);
  }
});

test("considera a Sexta-feira da Paixão no calendário financeiro", () => {
  const feriados = FiscalCalendario.diasNaoUteisFinanceiros(2027);
  assert.ok(feriados.some((item) =>
    item.data === "2027-03-26" &&
    item.nome.includes("Sexta-feira da Paixão")
  ));
});

test("não classifica Carnaval e Corpus Christi como feriados nacionais", () => {
  const datas = FiscalCalendario.diasNaoUteisFinanceiros(2027).map((item) => item.data);
  assert.equal(datas.includes("2027-02-08"), false);
  assert.equal(datas.includes("2027-02-09"), false);
  assert.equal(datas.includes("2027-05-27"), false);
});

test("retrocede sobre fim de semana e Sexta-feira da Paixão", () => {
  // Em 2029, 31/03 é sábado e 30/03 é Sexta-feira da Paixão.
  assert.equal(FiscalCalendario.vencimentoDarf("2029-02"), "29/03/2029");
});

test("rejeita competências inválidas", () => {
  assert.throws(() => FiscalCalendario.vencimentoDarf("2027-13"), /Competência/);
  assert.throws(() => FiscalCalendario.vencimentoDarf("2027-2"), /Competência/);
});

test("identifica dias úteis, fins de semana e feriados", () => {
  assert.equal(FiscalCalendario.ehDiaUtil("2027-01-29"), true);
  assert.equal(FiscalCalendario.ehDiaUtil("2027-01-01"), false);
  assert.equal(FiscalCalendario.ehDiaUtil("2027-01-30"), false);
});

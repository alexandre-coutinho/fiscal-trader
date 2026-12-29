/* Calendário de dias sem expediente para o vencimento do DARF 6015.
 * Combina feriados nacionais legais com fechamentos do sistema financeiro.
 * A Resolução CMN 4.880/2020 também exclui segunda/terça de Carnaval e
 * Corpus Christi dos dias úteis financeiros. A Sexta-feira da Paixão é
 * considerada fechamento bancário. Feriados locais não entram neste módulo.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalCalendario = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const FERIADOS_FIXOS = Object.freeze([
    Object.freeze({ mes: 1, dia: 1, nome: "Confraternização Universal" }),
    Object.freeze({ mes: 4, dia: 21, nome: "Tiradentes" }),
    Object.freeze({ mes: 5, dia: 1, nome: "Dia do Trabalho" }),
    Object.freeze({ mes: 9, dia: 7, nome: "Independência do Brasil" }),
    Object.freeze({ mes: 10, dia: 12, nome: "Nossa Senhora Aparecida" }),
    Object.freeze({ mes: 11, dia: 2, nome: "Finados" }),
    Object.freeze({ mes: 11, dia: 15, nome: "Proclamação da República" }),
    Object.freeze({ mes: 12, dia: 25, nome: "Natal" })
  ]);

  function validarAno(ano) {
    const valor = Number(ano);
    if (!Number.isInteger(valor) || valor < 1900 || valor > 9999) {
      throw new RangeError("Ano inválido para o calendário fiscal.");
    }
    return valor;
  }

  function chaveData(ano, mes, dia) {
    return String(ano).padStart(4, "0") + "-" +
      String(mes).padStart(2, "0") + "-" + String(dia).padStart(2, "0");
  }

  // Algoritmo gregoriano de Meeus/Jones/Butcher.
  function domingoPascoa(ano) {
    const a = ano % 19;
    const b = Math.floor(ano / 100);
    const c = ano % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const mes = Math.floor((h + l - 7 * m + 114) / 31);
    const dia = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(Date.UTC(ano, mes - 1, dia));
  }

  function diasNaoUteisFinanceiros(ano) {
    ano = validarAno(ano);
    const datas = new Map();
    FERIADOS_FIXOS.forEach(function (feriado) {
      datas.set(chaveData(ano, feriado.mes, feriado.dia), feriado.nome);
    });

    // A Lei 14.759/2023 tornou 20 de novembro feriado nacional a partir de 2024.
    if (ano >= 2024) {
      datas.set(chaveData(ano, 11, 20), "Dia Nacional de Zumbi e da Consciência Negra");
    }

    const pascoa = domingoPascoa(ano);
    function registrarFechamento(data, nome) {
      datas.set(chaveData(
        data.getUTCFullYear(),
        data.getUTCMonth() + 1,
        data.getUTCDate()
      ), nome);
    }

    const sextaFeiraDaPaixao = new Date(pascoa.getTime());
    sextaFeiraDaPaixao.setUTCDate(sextaFeiraDaPaixao.getUTCDate() - 2);
    registrarFechamento(sextaFeiraDaPaixao, "Sexta-feira da Paixão (fechamento bancário)");

    const carnavalSegunda = new Date(pascoa.getTime());
    carnavalSegunda.setUTCDate(carnavalSegunda.getUTCDate() - 48);
    registrarFechamento(carnavalSegunda, "Carnaval (segunda-feira, fechamento bancário)");

    const carnavalTerca = new Date(pascoa.getTime());
    carnavalTerca.setUTCDate(carnavalTerca.getUTCDate() - 47);
    registrarFechamento(carnavalTerca, "Carnaval (terça-feira, fechamento bancário)");

    const corpusChristi = new Date(pascoa.getTime());
    corpusChristi.setUTCDate(corpusChristi.getUTCDate() + 60);
    registrarFechamento(corpusChristi, "Corpus Christi (fechamento bancário)");

    return Array.from(datas, function (entrada) {
      return Object.freeze({ data: entrada[0], nome: entrada[1] });
    }).sort(function (a, b) {
      return a.data.localeCompare(b.data);
    });
  }

  function partesData(data) {
    if (data instanceof Date) {
      if (!Number.isFinite(data.getTime())) throw new RangeError("Data inválida.");
      return {
        ano: data.getUTCFullYear(),
        mes: data.getUTCMonth() + 1,
        dia: data.getUTCDate(),
        diaSemana: data.getUTCDay()
      };
    }
    if (typeof data !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(data)) {
      throw new TypeError("Data deve estar no formato AAAA-MM-DD.");
    }
    const partes = data.split("-").map(Number);
    const dataUtc = new Date(Date.UTC(partes[0], partes[1] - 1, partes[2]));
    if (dataUtc.getUTCFullYear() !== partes[0] ||
        dataUtc.getUTCMonth() + 1 !== partes[1] ||
        dataUtc.getUTCDate() !== partes[2]) {
      throw new RangeError("Data inválida.");
    }
    return {
      ano: partes[0],
      mes: partes[1],
      dia: partes[2],
      diaSemana: dataUtc.getUTCDay()
    };
  }

  function ehDiaUtil(data) {
    const partes = partesData(data);
    if (partes.diaSemana === 0 || partes.diaSemana === 6) return false;
    const chave = chaveData(partes.ano, partes.mes, partes.dia);
    return !diasNaoUteisFinanceiros(partes.ano).some(function (feriado) {
      return feriado.data === chave;
    });
  }

  function vencimentoDarf(competencia) {
    if (typeof competencia !== "string" || !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(competencia)) {
      throw new TypeError("Competência deve estar no formato AAAA-MM.");
    }
    const partes = competencia.split("-").map(Number);
    let ano = partes[0];
    let mesSeguinte = partes[1] + 1;
    if (mesSeguinte > 12) {
      mesSeguinte = 1;
      ano += 1;
    }
    if (ano > 9999) throw new RangeError("Ano excede o limite do calendário fiscal.");

    const data = new Date(Date.UTC(ano, mesSeguinte, 0));
    while (!ehDiaUtil(data)) data.setUTCDate(data.getUTCDate() - 1);

    return String(data.getUTCDate()).padStart(2, "0") + "/" +
      String(data.getUTCMonth() + 1).padStart(2, "0") + "/" +
      String(data.getUTCFullYear());
  }

  return Object.freeze({
    feriadosFixos: FERIADOS_FIXOS,
    diasNaoUteisFinanceiros: diasNaoUteisFinanceiros,
    ehDiaUtil: ehDiaUtil,
    vencimentoDarf: vencimentoDarf
  });
});

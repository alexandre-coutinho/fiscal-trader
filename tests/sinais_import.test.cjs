const test=require("node:test"),assert=require("node:assert/strict");
const {parseProfitProCsv,createProfitProImportSession}=require("../site-fiscal/sinais-import.js");
const asOf=new Date("2026-12-25T18:00:00-03:00"),adjustments={dividendsInterestBonifications:false,splitsReverseSplits:false};
test("importa D1 nativo com decimal brasileiro e ordena cronologicamente",()=>{
 const csv="PETR4;24/12/2026;40,00;41,00;39,50;40,50;1.234.567,89;30000\nPETR4;23/12/2026;39,00;40,00;38,90;39,80;900.000,00;22000";
 const r=parseProfitProCsv(csv,{timeframe:"D1",adjustments,asOf});assert.equal(r.symbol,"PETR4");assert.equal(r.timeframe,"D1");assert.equal(r.count,2);assert.equal(r.bars[0].sessionDate,"2026-12-23");assert.equal(r.bars[1].financialVolumeBrl,1234567.89);
});
test("importa H1 nativo e normaliza a hora para BRT",()=>{
 const csv="PETR4;24/12/2026;12:00:00;40,00;40,50;39,90;40,40;100.000,00;2500\nPETR4;24/12/2026;11:00:00;39,80;40,10;39,70;40,00;90.000,00;2200";
 const r=parseProfitProCsv(csv,{timeframe:"H1",adjustments,asOf});assert.equal(r.count,2);assert.equal(new Date(r.bars[0].startAt).toISOString(),"2026-12-24T14:00:00.000Z");
});
test("M30 é importado como M30 sem conversão",()=>{
 const r=parseProfitProCsv("PETR4;24/12/2026;10:30:00;40,00;40,50;39,90;40,40;50.000,00;1250",{timeframe:"M30",adjustments,asOf});assert.equal(r.timeframe,"M30");assert.equal(r.bars[0].endAt-r.bars[0].startAt,1800000);
});
test("exige os dois estados de ajuste corporativo",()=>{
 assert.throws(()=>parseProfitProCsv("PETR4;24/12/2026;40,00;40,50;39,90;40,40;100,00;10",{timeframe:"D1",adjustments:{dividendsInterestBonifications:false},asOf}),/duas opções/);
});
test("rejeita mistura de ativos, linhas duplicadas e OHLC inconsistente",()=>{
 const row="PETR4;24/12/2026;10:00:00;40,00;40,50;39,90;40,40;100,00;10";
 assert.throws(()=>parseProfitProCsv(row+"\n"+row,{timeframe:"H1",adjustments,asOf}),/duplicado/);
 assert.throws(()=>parseProfitProCsv(row+"\n"+row.replace("PETR4","VALE3").replace("10:00:00","11:00:00"),{timeframe:"H1",adjustments,asOf}),/mais de um ativo/);
 assert.throws(()=>parseProfitProCsv(row.replace("40,50","39,00"),{timeframe:"H1",adjustments,asOf}),/OHLC inconsistente/);
});
test("descarta candle incompleto mais recente e bloqueia incompleto anterior",()=>{
 const older="PETR4;25/12/2026;15:00:00;40,00;40,50;39,90;40,40;100,00;10",current="PETR4;25/12/2026;17:30:00;40,00;40,50;39,90;40,40;100,00;10";
 const r=parseProfitProCsv(current+"\n"+older,{timeframe:"H1",adjustments,asOf});assert.equal(r.count,1);assert.equal(r.bars[0].sessionDate,"2026-12-25");
 const nearClose=new Date("2026-12-25T16:30:00-03:00");
 const prior="PETR4;25/12/2026;16:00:00;40,00;40,50;39,90;40,40;100,00;10",last="PETR4;25/12/2026;16:30:00;40,00;40,50;39,90;40,40;100,00;10";
 assert.throws(()=>parseProfitProCsv(last+"\n"+prior,{timeframe:"H1",adjustments,asOf:nearClose}),/incompleto fora/);
});
test("bloqueia datas futuras e séries duplicadas na sessão",()=>{
 assert.throws(()=>parseProfitProCsv("PETR4;26/12/2026;40,00;40,50;39,90;40,40;100,00;10",{timeframe:"D1",adjustments,asOf}),/futura/);
 const s=createProfitProImportSession(),r=parseProfitProCsv("PETR4;24/12/2026;40,00;40,50;39,90;40,40;100,00;10",{timeframe:"D1",adjustments,asOf});s.add(r);assert.throws(()=>s.add(r),/já existe/);assert.equal(s.size,1);s.clear();assert.equal(s.size,0);
});

test("aceita volume financeiro em notação científica do Profit Pro",()=>{
 const csv="VALE3;23/12/2026;55,11;55,31;54,67;55,10;1,002719339E10;8432600";
 const r=parseProfitProCsv(csv,{timeframe:"D1",adjustments,asOf});
 assert.equal(r.count,1);assert.equal(r.bars[0].financialVolumeBrl,1.002719339e10);
});
test("preserva perfil misto de ajustes sem convertê-lo em raw ou adjusted",()=>{
 const mixed={dividendsInterestBonifications:true,splitsReverseSplits:false};
 const r=parseProfitProCsv("PETR4;24/12/2026;40,00;40,50;39,90;40,40;100,00;10",{timeframe:"D1",adjustments:mixed,asOf});
 assert.deepEqual(r.adjustments,mixed);
});

test("cache de data/hora preserva a conversão BRT na transição de horário de verão",()=>{
 const options={timeframe:"H1",adjustments,asOf:new Date("2019-02-20T23:00:00Z")};
 const before=parseProfitProCsv("PETR4;16/02/2019;10:00:00;40,00;40,50;39,90;40,40;100,00;10",options);
 const after=parseProfitProCsv("VALE3;18/02/2019;10:00:00;55,00;55,50;54,90;55,40;100,00;10",options);
 assert.equal(new Date(before.bars[0].startAt).toISOString(),"2019-02-16T12:00:00.000Z");
 assert.equal(new Date(after.bars[0].startAt).toISOString(),"2019-02-18T13:00:00.000Z");
});

const test=require('node:test');
const assert=require('node:assert/strict');
const engine=require('../site-fiscal/sinais-engine.js');
const adj={dividendsInterestBonifications:false,splitsReverseSplits:false};
function dataset(symbol,timeframe,bars,adjustments=adj){return{symbol,timeframe,sourceId:'profit-pro-windows-csv-v1',adjustments,bars};}
function immutableDataset(value){const bars=Object.freeze(value.bars.map(x=>Object.freeze({...x})));return Object.freeze({...value,adjustments:Object.freeze({...value.adjustments}),bars});}
function bar(symbol,timeframe,sessionDate,startAt,ohlc,complete=true){return{symbol,timeframe,sessionDate,startAt,endAt:startAt+(timeframe==='D1'?86400000:3600000),...ohlc,sourceId:'profit-pro-windows-csv-v1',complete};}
function dailyBars(){const out=[];const start=Date.UTC(2026,0,1);for(let i=0;i<55;i++){const close=20+i*.2;const d=new Date(start+i*86400000).toISOString().slice(0,10);out.push(bar('TEST3','D1',d,start+i*86400000,{open:close-.1,high:close+.5,low:close-.5,close}));}return out;}
function h1BarsWithPullback(){const lows=[11,10,8,10,10,10,9,10,11,10,11.2,11.3,11.4,11.5,11.6];const highs=[12,13,14,13,12,12.5,12.8,13.5,12.9,12.5,13,13.1,13.2,13.3,14];const closes=[11.5,12,13,12,11,12,12,13,12,12,12.5,12.6,12.7,13,13.8];const start=Date.UTC(2026,11,26,13);return lows.map((low,i)=>bar('TEST3','H1','2026-12-26',start+i*3600000,{open:closes[i]-.1,high:highs[i],low,close:closes[i]}));}
test('perfil uniforme mapeia para raw/adjusted e perfil misto bloqueia',()=>{
 assert.equal(engine.mapPriceAdjustment(adj),'raw');
 assert.equal(engine.mapPriceAdjustment({dividendsInterestBonifications:true,splitsReverseSplits:true}),'adjusted');
 assert.throws(()=>engine.mapPriceAdjustment({dividendsInterestBonifications:true,splitsReverseSplits:false}),/Perfil misto/);
});
test('filtro D1 aprova série ascendente com pelo menos 50 pregões elegíveis',()=>{
 const d1=engine.normalizeDataset(dataset('TEST3','D1',dailyBars()),'D1');
 const ref=bar('TEST3','H1','2026-03-01',Date.UTC(2026,2,1,13),{open:32,high:33,low:31,close:32.5});
 assert.equal(engine.evaluateD1Filter(d1.bars.map(x=>({...x,priceAdjustment:d1.priceAdjustment})),{...ref,priceAdjustment:'raw'}),'aprovado');
});
test('scanner confirma Pullback no último H1 fechado sem antecipar candle posterior',()=>{
 const d1=dailyBars(),h1=h1BarsWithPullback();
 const result=engine.scanLastClosed(dataset('TEST3','D1',d1),dataset('TEST3','H1',h1),{purchaseBudget:1000});
 assert.equal(result.length,1);
 assert.equal(result[0].setup,'pullback');
 assert.equal(result[0].triggerIndex,14);
 assert.equal(result[0].d1FilterState,'aprovado');
 assert.ok(result[0].stopPrice<result[0].higherLowPrice);
 assert.ok(result[0].riskPerShare>0);
 assert.equal(result[0].level,13.5);
 assert.equal(result[0].triggerClose,13.8);
 assert.equal(result[0].higherLowPrice,9);
 assert.ok(Math.abs(result[0].atr14-2.5923469387755103)<1e-12);
 assert.ok(Math.abs(result[0].rawStopPrice-7.703826530612245)<1e-12);
 const later=[...h1,bar('TEST3','H1','2026-12-26',Date.UTC(2026,11,27,4),{open:14.1,high:15,low:14,close:14.8})];
 assert.deepEqual(engine.scanLastClosed(dataset('TEST3','D1',d1),dataset('TEST3','H1',later),{purchaseBudget:1000}),[]);
});
test('análise técnica é reutilizada em memória ao atualizar somente o orçamento',()=>{
 const d1=immutableDataset(dataset('TEST3','D1',dailyBars())),h1=immutableDataset(dataset('TEST3','H1',h1BarsWithPullback()));
 const first=engine.analyzeLastClosed(d1,h1,{purchaseBudget:1000}),second=engine.analyzeLastClosed(d1,h1,{purchaseBudget:500});
 assert.equal(first.filterState,'aprovado');assert.equal(second.filterState,first.filterState);
 assert.equal(first.signals.length,1);assert.equal(second.signals.length,1);
 assert.deepEqual(second.signals[0].snapshot,first.signals[0].snapshot);
 assert.equal(first.signals[0].budget,1000);assert.equal(second.signals[0].budget,500);
 assert.notEqual(first.signals[0].quantity,second.signals[0].quantity);
 assert.deepEqual(engine.scanLastClosed(d1,h1,{purchaseBudget:1000}),first.signals);
});
test('scanner bloqueia perfis mistos antes de calcular sinal',()=>{
 const mixed={dividendsInterestBonifications:true,splitsReverseSplits:false};
 assert.throws(()=>engine.scanLastClosed(dataset('TEST3','D1',dailyBars(),mixed),dataset('TEST3','H1',h1BarsWithPullback(),mixed)),/Perfil misto/);
});


test('os tr?s detectores JS reproduzem integralmente os cen?rios golden do motor Python',()=>{
 const fs=require('node:fs');
 const path=require('node:path');
 const golden=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','sinais_d061_structural_golden.json'),'utf8'));
 const cases=golden.scenarios;
 assert.equal(cases.length,12);
 for(const scenario of cases){
  const candles=scenario.candles;
  const structure=engine.analyzeStructure(candles);
  const actual={
   pullback:engine.detectPullback(candles,structure),
   breakout:engine.detectBreakout(candles,structure),
   breakout_retest:engine.detectBreakoutRetest(candles,structure)
  };
  assert.deepEqual(actual,scenario.expected,scenario.name);
 }
});


test('scanner D-061 reproduz o motor Python nos tr?s setups at? o ?ltimo H1 fechado',()=>{
 const fs=require('node:fs');
 const path=require('node:path');
 const golden=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','sinais_d061_scanner_golden.json'),'utf8'));
 for(const scenario of golden.scenarios){
  const d1=golden.dailyBars.map(b=>({...b,symbol:'TEST3',timeframe:'D1',sourceId:'profit-pro-windows-csv-v1',financialVolumeBrl:null,quantityVolumeShares:null,complete:true}));
  const h1=scenario.h1Bars.map(b=>({...b,symbol:'TEST3',timeframe:'H1',sourceId:'profit-pro-windows-csv-v1',financialVolumeBrl:null,quantityVolumeShares:null,complete:true}));
  const actual=engine.scanLastClosed(dataset('TEST3','D1',d1),dataset('TEST3','H1',h1),{purchaseBudget:1000}).map(x=>({
   index:x.triggerIndex,setup:x.setup,level:x.level,triggerClose:x.triggerClose,confirmedIndex:x.confirmedIndex,
   higherLowIndex:x.higherLowIndex,higherLowPrice:x.higherLowPrice,referencePrice:x.referencePrice,
   atr14:x.atr14,stopPrice:x.rawStopPrice,riskPerShare:x.rawRiskPerShare,d1FilterState:x.d1FilterState
  }));
  assert.equal(actual.length,scenario.expected.length,scenario.name);
  for(let i=0;i<actual.length;i++){
   for(const [key,value] of Object.entries(scenario.expected[i])){
    if(typeof value==='number')assert.ok(Math.abs(actual[i][key]-value)<1e-10,scenario.name+': '+key);
    else assert.equal(actual[i][key],value,scenario.name+': '+key);
   }
  }
  const last=h1[h1.length-1],nextStart=last.startAt+3600000,close=last.close-2;
  const extended=[...h1,{...last,startAt:nextStart,endAt:nextStart+3600000,open:close+.25,high:close+.5,low:close-.5,close:close}];
  assert.deepEqual(engine.scanLastClosed(dataset('TEST3','D1',d1),dataset('TEST3','H1',extended),{purchaseBudget:1000}),[],scenario.name+': candle posterior');
 }
});


function assertApproxTree(actual,expected,where='root'){
 if(typeof expected==='number'){
  assert.equal(typeof actual,'number',where+' type');
  assert.ok(Math.abs(actual-expected)<=1e-10*Math.max(1,Math.abs(expected)),where+': '+actual+' != '+expected);
  return;
 }
 if(expected===null||typeof expected!=='object'){
  assert.equal(actual,expected,where);return;
 }
 if(Array.isArray(expected)){
  assert.ok(Array.isArray(actual),where+' array');
  assert.equal(actual.length,expected.length,where+' length');
  expected.forEach((item,i)=>assertApproxTree(actual[i],item,where+'['+i+']'));
  return;
 }
 assert.ok(actual&&typeof actual==='object',where+' object');
 assert.deepEqual(Object.keys(actual).sort(),Object.keys(expected).sort(),where+' keys');
 for(const key of Object.keys(expected))assertApproxTree(actual[key],expected[key],where+'.'+key);
}

test('D-070 exige orçamento explícito e trata saldo zero sem fallback',()=>{
 const sizing={higherLowPrice:9,atr14:2,referencePrice:10.5};
 assert.throws(()=>engine.buildRiskDecision(sizing),/purchase_budget/);
 const zero=engine.buildRiskDecision({...sizing,purchaseBudget:0});
 assert.equal(zero.budget,0);assert.equal(zero.executable,false);assert.equal(zero.quantity,null);assert.equal(zero.grossValue,null);
 assert.throws(()=>engine.buildRiskDecision({...sizing,purchaseBudget:-1}),/negativo/);
 assert.throws(()=>engine.scanLastClosed(dataset('TEST3','D1',dailyBars()),dataset('TEST3','H1',h1BarsWithPullback())),/purchase_budget/);
});

test('D-070 reproduz os casos de dimensionamento golden do Python',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const golden=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','sinais_d070_d081_golden.json'),'utf8'));
 const cases=golden.sizingCases;
 const inputs={
  base:{higherLowPrice:9,atr14:2,referencePrice:10.5,purchaseBudget:1000},
  rounded:{higherLowPrice:20,atr14:1.8,referencePrice:30.004,purchaseBudget:1000},
  notExecutable:{higherLowPrice:9,atr14:2,referencePrice:1200,purchaseBudget:1000},
  customBudget:{higherLowPrice:9,atr14:2,referencePrice:10.5,purchaseBudget:250}
 };
 for(const [name,args] of Object.entries(inputs)){
  const x=engine.buildRiskDecision(args);
  const actual={reference_price:x.referencePrice,stop_price:x.stopPrice,risk_per_share:x.riskPerShare,budget:x.budget,quantity:x.quantity,gross_value:x.grossValue,unused_balance:x.unusedBalance,stop_gain_price:x.stopGainPrice,stop_loss_percent:x.stopLossPercent,stop_gain_percent:x.stopGainPercent,loss_amount:x.lossAmount,gain_amount:x.gainAmount,executable:x.executable,unavailable:x.unavailable};
  assertApproxTree(actual,cases[name],name);
 }
 assert.equal(engine.roundPrice(1.005),1.01);
 assert.equal(engine.roundPrice(-1.005),-1.01);
});

test('D-070/D-081 reproduzem o rascunho e o snapshot completo nos tr?s setups',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const golden=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','sinais_d070_d081_golden.json'),'utf8'));
 for(const scenario of golden.signals){
  const d1=dataset('TEST3','D1',scenario.dailyBars.map(b=>({...b,symbol:'TEST3',timeframe:'D1',sourceId:'profit-pro-windows-csv-v1',financialVolumeBrl:null,quantityVolumeShares:null,complete:true})));
  const h1=dataset('TEST3','H1',scenario.h1Bars.map(b=>({...b,symbol:'TEST3',timeframe:'H1',sourceId:'profit-pro-windows-csv-v1',financialVolumeBrl:null,quantityVolumeShares:null,complete:true})));
  const [draft]=engine.scanLastClosed(d1,h1,{purchaseBudget:1000});
  assert.ok(draft,scenario.name);
  const actual={signalId:draft.signalId,asset:draft.asset,setup:draft.setup,timeframe:draft.timeframe,
   confirmationStartAt:draft.confirmationStartAt,confirmationEndAt:draft.confirmationEndAt,d1FilterState:draft.d1FilterState,
   referencePrice:draft.referencePrice,stopPrice:draft.stopPrice,riskPerShare:draft.riskPerShare,budget:draft.budget,
   quantity:draft.quantity,grossValue:draft.grossValue,unusedBalance:draft.unusedBalance,stopGainPrice:draft.stopGainPrice,
   stopLossPercent:draft.stopLossPercent,stopGainPercent:draft.stopGainPercent,lossAmount:draft.lossAmount,
   gainAmount:draft.gainAmount,executable:draft.executable,qualityLabel:draft.qualityLabel,
   criteria:draft.criteria,unavailable:draft.unavailable,snapshot:draft.snapshot};
  assertApproxTree(actual,scenario.expected,scenario.name);
 }
});


test('scanner retrospectivo identifica gatilhos do pregão inteiro nos três setups',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const golden=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','sinais_d061_scanner_golden.json'),'utf8'));
 for(const scenario of golden.scenarios){
  const d1=dataset('TEST3','D1',golden.dailyBars.map(b=>({...b,symbol:'TEST3',timeframe:'D1',sourceId:'profit-pro-windows-csv-v1',complete:true})));
  const h1=dataset('TEST3','H1',scenario.h1Bars.map(b=>({...b,symbol:'TEST3',timeframe:'H1',sourceId:'profit-pro-windows-csv-v1',complete:true})));
  const result=engine.analyzeLastSession(d1,h1,{purchaseBudget:1000,sessionDate:'2026-12-26'});
  assert.equal(result.available,true,scenario.name);
  assert.equal(result.sessionDate,'2026-12-26',scenario.name);
  assert.equal(result.filterState,'aprovado',scenario.name);
  assert.ok(result.signals.some(x=>x.setup===scenario.expected[0].setup&&x.triggerIndex===scenario.expected[0].index),scenario.name);
  for(const signal of result.signals){
   assert.equal(signal.budget,1000,scenario.name+': orçamento individual');
   assert.equal(signal.confirmationStartAt,h1.bars[signal.triggerIndex].startAt,scenario.name+': início da confirmação');
   assert.equal(signal.confirmationEndAt,h1.bars[signal.triggerIndex].endAt,scenario.name+': fechamento da confirmação');
  }
 }
});

test('scanner retrospectivo limita o relatório à última sessão solicitada e recusa sessão ausente',()=>{
 const d1=dataset('TEST3','D1',dailyBars());
 const original=h1BarsWithPullback();
 const last=original.at(-1),nextStart=last.endAt;
 const next=bar('TEST3','H1','2026-12-29',nextStart,{open:14,high:14.5,low:13.5,close:14.2});
 const h1=dataset('TEST3','H1',[...original,next]);
 const latest=engine.analyzeLastSession(d1,h1,{purchaseBudget:1000});
 assert.equal(latest.sessionDate,'2026-12-29');
 assert.equal(latest.signals.length,0);
 const requested=engine.analyzeLastSession(d1,h1,{purchaseBudget:1000,sessionDate:'2026-12-26'});
 assert.equal(requested.available,true);
 assert.equal(requested.signals.length,1);
 assert.equal(requested.signals[0].triggerIndex,14);
 const missing=engine.analyzeLastSession(d1,h1,{purchaseBudget:1000,sessionDate:'2026-12-30'});
 assert.equal(missing.available,false);
 assert.equal(missing.filterState,'indisponivel');
 assert.deepEqual(missing.signals,[]);
});

test('rompimento com reteste é confirmado no tempo certo e não muda com candles futuros',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const golden=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','sinais_d061_scanner_golden.json'),'utf8'));
 const scenario=golden.scenarios.find(x=>x.name==='retest_last_closed');
 const d1=dataset('TEST3','D1',golden.dailyBars.map(b=>({...b,symbol:'TEST3',timeframe:'D1',sourceId:'profit-pro-windows-csv-v1',complete:true})));
 const bars=scenario.h1Bars.map(b=>({...b,symbol:'TEST3',timeframe:'H1',sourceId:'profit-pro-windows-csv-v1',complete:true}));
 const expectedIndex=scenario.expected[0].index;
 const before=engine.analyzeLastSession(d1,dataset('TEST3','H1',bars.slice(0,expectedIndex)),{purchaseBudget:1000,sessionDate:'2026-12-26'});
 assert.equal(before.signals.some(x=>x.setup==='breakout_retest'),false);
 const baseline=engine.analyzeLastSession(d1,dataset('TEST3','H1',bars),{purchaseBudget:1000,sessionDate:'2026-12-26'});
 const last=bars.at(-1);
 const future=Array.from({length:4},(_,i)=>{
  const startAt=last.endAt+i*3600000,open=21+i;
  return {...last,sessionDate:'2026-12-27',startAt,endAt:startAt+3600000,open,high:open+1,low:open-.5,close:open+.5};
 });
 const extended=engine.analyzeLastSession(d1,dataset('TEST3','H1',[...bars,...future]),{purchaseBudget:1000,sessionDate:'2026-12-26'});
 const project=result=>result.signals.filter(x=>x.setup==='breakout_retest').map(x=>({
  setup:x.setup,triggerIndex:x.triggerIndex,confirmedIndex:x.confirmedIndex,higherLowIndex:x.higherLowIndex,
  referencePrice:x.referencePrice,stopPrice:x.stopPrice,budget:x.budget,snapshot:x.snapshot
 }));
 assert.equal(project(baseline).length,1);
 assert.equal(project(baseline)[0].triggerIndex,expectedIndex);
 assert.deepEqual(project(extended),project(baseline));
});

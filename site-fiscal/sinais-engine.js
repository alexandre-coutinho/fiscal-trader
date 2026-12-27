/* D-061 + D-070 + D-081: motor puro no navegador, sem rede ou persistencia. */
(function(root){
 "use strict";
 const TIMEFRAMES=Object.freeze({D1:"D1",H1:"H1"});
 const SETUPS=Object.freeze({PULLBACK:"pullback",BREAKOUT:"breakout",BREAKOUT_RETEST:"breakout_retest"});

 const QUALITY_PENDING="PENDENTE DE CALIBRA\u00c7\u00c3O";
 const UNAVAILABLE_FIELDS=Object.freeze([
  Object.freeze({field:"costs_per_share",reason:"Custos e encargos n\u00e3o aprovados; quando houver, informados \u00e0 parte."}),
  Object.freeze({field:"slippage_per_share",reason:"Slippage n\u00e3o aprovado; n\u00e3o \u00e9 tratado como zero."}),
  Object.freeze({field:"quality",reason:"MPQS D-081 sem base real, pesos e cortes calibrados; classifica\u00e7\u00e3o pendente."})
 ]);
 const SETUP_NAMES=Object.freeze({pullback:"Pullback",breakout:"Rompimento Direto",breakout_retest:"Rompimento com Reteste"});
 const SETUP_CONDITIONS=Object.freeze({
  pullback:"HL confirmado 2+2, LH confirmado anterior e fechamento H1 acima da m\u00e1xima do LH",
  breakout:"resist\u00eancia por piv\u00f4 de topo 2+2, HL posterior confirmado e fechamento H1 acima da resist\u00eancia, sem reteste",
  breakout_retest:"rompimento fechado acima da resist\u00eancia, reteste com fechamento acima e HL posterior confirmado"
 });
 // Cache exclusivamente em RAM, indexado pelos objetos imut\u00e1veis produzidos pelo importador.
 const preparedLastClosedCache=new WeakMap();
 const preparedLastSessionCache=new WeakMap();
 const fail=message=>{const e=new Error(message);e.name="SinaisD061Error";throw e;};
 function mapPriceAdjustment(adjustments){
  if(!adjustments||typeof adjustments.dividendsInterestBonifications!=="boolean"||typeof adjustments.splitsReverseSplits!=="boolean")fail("Perfil de ajustes corporativos incompleto.");
  if(adjustments.dividendsInterestBonifications&&adjustments.splitsReverseSplits)return "adjusted";
  if(!adjustments.dividendsInterestBonifications&&!adjustments.splitsReverseSplits)return "raw";
  fail("Perfil misto de ajustes corporativos: D-061 bloqueado at\u00e9 valida\u00e7\u00e3o espec\u00edfica.");
 }
 function normalizeDataset(dataset,expected){
  if(!dataset||dataset.timeframe!==expected||!Array.isArray(dataset.bars)||!dataset.bars.length)fail("S\u00e9rie "+expected+" ausente ou inv\u00e1lida.");
  const adjustment=mapPriceAdjustment(dataset.adjustments),bars=dataset.bars.map((b,i)=>{
   if(!b.complete)fail("Candle "+expected+" incompleto na posi\u00e7\u00e3o "+i+".");
   if(b.symbol!==dataset.symbol||b.timeframe!==expected||b.sourceId!==dataset.sourceId)fail("Metadados inconsistentes na s\u00e9rie "+expected+".");
   if(!Number.isFinite(b.startAt)||!Number.isFinite(b.endAt)||b.startAt>=b.endAt)fail("Intervalo temporal inv\u00e1lido na s\u00e9rie "+expected+".");
   if(![b.open,b.high,b.low,b.close].every(Number.isFinite)||b.open<=0||b.high<=0||b.low<=0||b.close<=0||b.high<Math.max(b.open,b.close,b.low)||b.low>Math.min(b.open,b.close,b.high))fail("OHLC inv\u00e1lido na s\u00e9rie "+expected+".");
   if(i&&(b.startAt<=dataset.bars[i-1].startAt||b.startAt<dataset.bars[i-1].endAt))fail("S\u00e9rie "+expected+" fora de ordem ou com per\u00edodos sobrepostos.");
   return Object.freeze({...b,priceAdjustment:adjustment});
  });
  return Object.freeze({symbol:dataset.symbol,timeframe:expected,sourceId:dataset.sourceId,priceAdjustment:adjustment,bars:Object.freeze(bars)});
 }
 function ema(values,period){
  const out=Array(values.length).fill(null);if(values.length<period)return out;
  let previous=values.slice(0,period).reduce((a,b)=>a+b,0)/period;out[period-1]=previous;const alpha=2/(period+1);
  for(let i=period;i<values.length;i++){previous=alpha*values[i]+(1-alpha)*previous;out[i]=previous;}return out;
 }
 function atr14(bars){
  const out=Array(bars.length).fill(null);if(!bars.length)return out;
  const tr=bars.map((b,i)=>i===0?b.high-b.low:Math.max(b.high-b.low,Math.abs(b.high-bars[i-1].close),Math.abs(b.low-bars[i-1].close)));
  if(bars.length<14)return out;let previous=tr.slice(0,14).reduce((a,b)=>a+b,0)/14;out[13]=previous;
  for(let i=14;i<bars.length;i++){previous=(previous*13+tr[i])/14;out[i]=previous;}return out;
 }
 function evaluateD1Filter(d1,h1bar){
  if(!d1.length)return "indisponivel";
  const first=d1[0];if(first.symbol!==h1bar.symbol||first.sourceId!==h1bar.sourceId||first.priceAdjustment!==h1bar.priceAdjustment)fail("D1/H1 incompat\u00edveis: ativo, origem ou ajuste de pre\u00e7os.");
  if(d1.length<50)return "indisponivel";
  const e9=ema(d1.map(x=>x.close),9),e21=ema(d1.map(x=>x.close),21),e50=ema(d1.map(x=>x.close),50);
  const eligible=[];for(let i=0;i<d1.length;i++)if(d1[i].sessionDate<h1bar.sessionDate&&d1[i].endAt<=h1bar.startAt)eligible.push(i);
  if(eligible.length<2)return "indisponivel";
  const last=eligible[eligible.length-1],previous=eligible[eligible.length-2];
  if([e9[last],e9[previous],e21[last],e50[last]].some(x=>x===null))return "indisponivel";
  return d1[last].close>e50[last]&&e9[last]>e21[last]&&e21[last]>e50[last]&&e9[last]>e9[previous]?"aprovado":"reprovado";
 }
 function buildPivots(bars,kind){
  const key=kind==="low"?"low":"high",pivots=[];
  for(let i=2;i<bars.length-2;i++){
   const value=bars[i][key],neighbors=[bars[i-2][key],bars[i-1][key],bars[i+1][key],bars[i+2][key]];
   if(!(kind==="low"?neighbors.every(x=>value<x):neighbors.every(x=>value>x)))continue;
   const previous=pivots.at(-1),label=!previous?"reference":kind==="low"?(value>previous.price?"higher_low":"not_higher_low"):(value<previous.price?"lower_high":"not_lower_high");
   pivots.push(Object.freeze({kind,index:i,price:value,confirmationIndex:i+2,label,referenceIndex:previous?previous.index:null,referencePrice:previous?previous.price:null}));
  }
  return pivots;
 }
 function analyzeStructure(bars){return Object.freeze({candles:bars,lows:Object.freeze(buildPivots(bars,"low")),highs:Object.freeze(buildPivots(bars,"high"))});}
 function confirmed(pivots,index){return pivots.filter(p=>p.confirmationIndex<=index);}
 function lastConfirmed(pivots,label,index,{beforeIndex=null,afterIndex=null}={}){
  let selected=null;for(const p of pivots){if(p.confirmationIndex>index)break;if(p.label!==label)continue;if(beforeIndex!==null&&p.index>=beforeIndex)continue;if(afterIndex!==null&&p.index<=afterIndex)continue;selected=p;}return selected;
 }
 function detectPullback(bars,analysis){
  const out=[],emitted=new Set(),highs=analysis.highs,lows=analysis.lows;
  let highCursor=0,lowCursor=0,latestLowerHigh=null,higherLowBeforeLatestLowerHigh=null,latestHigherLow=null;
  for(let i=0;i<bars.length;i++){
   while(highCursor<highs.length&&highs[highCursor].confirmationIndex<=i){
    const pivot=highs[highCursor++];
    if(pivot.label==="lower_high"){
     latestLowerHigh=pivot;
     higherLowBeforeLatestLowerHigh=latestHigherLow&&latestHigherLow.index<pivot.index?latestHigherLow:null;
    }
   }
   while(lowCursor<lows.length&&lows[lowCursor].confirmationIndex<=i){
    const pivot=lows[lowCursor++];
    if(pivot.label==="higher_low")latestHigherLow=pivot;
   }
   const lh=latestLowerHigh,hl=higherLowBeforeLatestLowerHigh;
   if(!lh||!hl||i<=lh.confirmationIndex||bars[i].close<=lh.price)continue;
   const key=hl.index+":"+lh.index;if(emitted.has(key))continue;emitted.add(key);
   out.push({setup:SETUPS.PULLBACK,level:lh.price,triggerIndex:i,triggerClose:bars[i].close,confirmedIndex:lh.index,higherLowIndex:hl.index,higherLowPrice:hl.price});
  }
  return out;
 }
 function detectBreakout(bars,analysis){
  const out=[],emitted=new Set(),highs=analysis.highs,lows=analysis.lows;
  let highCursor=0,lowCursor=0,latestResistance=null,latestHigherLow=null;
  for(let i=0;i<bars.length;i++){
   while(highCursor<highs.length&&highs[highCursor].confirmationIndex<=i){
    latestResistance=highs[highCursor++];
    latestHigherLow=null;
   }
   while(lowCursor<lows.length&&lows[lowCursor].confirmationIndex<=i){
    const pivot=lows[lowCursor++];
    if(latestResistance&&pivot.label==="higher_low"&&pivot.index>latestResistance.confirmationIndex)latestHigherLow=pivot;
   }
   const resistance=latestResistance,hl=latestHigherLow;
   if(!resistance||!hl||i<=hl.confirmationIndex||bars[i].close<=resistance.price)continue;
   const key=resistance.index+":"+hl.index;if(emitted.has(key))continue;emitted.add(key);
   out.push({setup:SETUPS.BREAKOUT,level:resistance.price,triggerIndex:i,triggerClose:bars[i].close,confirmedIndex:resistance.index,higherLowIndex:hl.index,higherLowPrice:hl.price});
  }
  return out;
 }
 function detectBreakoutRetest(bars,analysis){
  const out=[],finalIndex=bars.length-1,highs=confirmed(analysis.highs,finalIndex),lows=confirmed(analysis.lows,finalIndex);
  for(const resistance of highs){
   let breakout=null;for(let i=resistance.confirmationIndex+1;i<bars.length;i++)if(bars[i].close>resistance.price){breakout=i;break;}if(breakout===null)continue;
   let rejection=null;for(let i=breakout+1;i<bars.length;i++){const b=bars[i];if(b.close<resistance.price)break;if(b.low<=resistance.price&&b.close>resistance.price){rejection=i;break;}}if(rejection===null)continue;
   const hl=lows.find(p=>p.index>rejection&&p.label==="higher_low"&&p.price>resistance.price);if(!hl)continue;
   let trigger=null;for(let i=hl.confirmationIndex+1;i<bars.length;i++)if(bars[i].close>bars[rejection].high){trigger=i;break;}if(trigger===null)continue;
   let invalid=false;for(let i=rejection+1;i<trigger;i++)if(bars[i].close<resistance.price){invalid=true;break;}if(invalid)continue;
   out.push({setup:SETUPS.BREAKOUT_RETEST,level:bars[rejection].high,triggerIndex:trigger,triggerClose:bars[trigger].close,confirmedIndex:rejection,higherLowIndex:hl.index,higherLowPrice:hl.price});
  }return out.sort((a,b)=>a.triggerIndex-b.triggerIndex);
 }
 function detectBreakoutRetestAtIndex(bars,analysis,index){
  const out=[],highs=confirmed(analysis.highs,index),lows=confirmed(analysis.lows,index);
  for(const resistance of highs){
   let breakout=null;
   for(let i=resistance.confirmationIndex+1;i<=index;i++)if(bars[i].close>resistance.price){breakout=i;break;}
   if(breakout===null)continue;
   let rejection=null;
   for(let i=breakout+1;i<=index;i++){
    const b=bars[i];
    if(b.close<resistance.price)break;
    if(b.low<=resistance.price&&b.close>resistance.price){rejection=i;break;}
   }
   if(rejection===null)continue;
   const hl=lows.find(p=>p.index>rejection&&p.label==="higher_low"&&p.price>resistance.price);
   if(!hl)continue;
   let trigger=null;
   for(let i=hl.confirmationIndex+1;i<=index;i++)if(bars[i].close>bars[rejection].high){trigger=i;break;}
   if(trigger===null||trigger!==index)continue;
   let invalid=false;
   for(let i=rejection+1;i<trigger;i++)if(bars[i].close<resistance.price){invalid=true;break;}
   if(invalid)continue;
   out.push({setup:SETUPS.BREAKOUT_RETEST,level:bars[rejection].high,triggerIndex:trigger,triggerClose:bars[trigger].close,confirmedIndex:rejection,higherLowIndex:hl.index,higherLowPrice:hl.price});
  }
  return out;
 }
 function uniqueSessionTriggers(items){
  const seen=new Set(),out=[];
  for(const t of items){
   const key=t.setup+":"+t.triggerIndex;
   if(seen.has(key))continue;
   seen.add(key);out.push(t);
  }
  return out.sort((a,b)=>a.triggerIndex-b.triggerIndex||a.setup.localeCompare(b.setup)||a.confirmedIndex-b.confirmedIndex);
 }
 function uniqueTriggers(items){
  const seen=new Set(),out=[];for(const t of items){const key=t.setup+":"+t.triggerIndex;if(seen.has(key))continue;seen.add(key);out.push(t);}return out;
 }
 function decimalFraction(value,name="value"){
  if(typeof value!=="number"||!Number.isFinite(value))throw new TypeError(name+" deve ser um n\u00famero real finito.");
  const raw=Math.abs(value).toString(),match=/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(raw);
  if(!match)throw new TypeError(name+" n\u00e3o p\u00f4de ser representado como decimal.");
  const fraction=match[2]||"",digits=BigInt(match[1]+fraction),exponent=Number(match[3]||0)-fraction.length;
  let numerator=digits,denominator=1n;if(exponent>=0)numerator*=10n**BigInt(exponent);else denominator=10n**BigInt(-exponent);
  if(value<0)numerator=-numerator;return {numerator,denominator};
 }
 function roundPrice(value){
  const f=decimalFraction(value,"price"),negative=f.numerator<0n,scaled=(negative?-f.numerator:f.numerator)*100n;
  let cents=scaled/f.denominator;if((scaled%f.denominator)*2n>=f.denominator)cents+=1n;
  return Number(negative?-cents:cents)/100;
 }
 function positiveFinite(value,name){
  if(typeof value!=="number"||!Number.isFinite(value))throw new TypeError(name+" deve ser um n\u00famero real.");
  if(value<=0)throw new RangeError(name+" deve ser finito e positivo.");return value;
 }
 function nonNegativeFinite(value,name){
  if(typeof value!=="number"||!Number.isFinite(value))throw new TypeError(name+" deve ser um n\u00famero real.");
  if(value<0)throw new RangeError(name+" deve ser finito e n\u00e3o negativo.");
  return roundPrice(value);
 }
 function stopLossReference(higherLowPrice,atr){return positiveFinite(higherLowPrice,"higher_low_price")-.5*positiveFinite(atr,"atr14");}
 function floorDecimalRatio(numerator,denominator){
  const a=decimalFraction(numerator,"purchase_budget"),b=decimalFraction(denominator,"reference_price");
  if(a.numerator<0n||b.numerator<=0n)throw new RangeError("budget deve ser n\u00e3o negativo e entry deve ser positivo.");
  if(a.numerator===0n)return 0;
  return Number((a.numerator*b.denominator)/(a.denominator*b.numerator));
 }
 function buildRiskDecision({higherLowPrice,atr14:atr,referencePrice,purchaseBudget,extraUnavailable=[]}){
  const budget=nonNegativeFinite(purchaseBudget,"purchase_budget"),entry=roundPrice(positiveFinite(referencePrice,"reference_price"));
  const stop=roundPrice(stopLossReference(higherLowPrice,atr));
  if(!Number.isFinite(stop)||stop<=0){const e=new Error("O stop de refer\u00eancia deve ser finito e positivo.");e.name="InvalidSizingError";throw e;}
  const risk=roundPrice(entry-stop);
  if(!Number.isFinite(risk)||risk<=0){const e=new Error("O pre\u00e7o de refer\u00eancia deve ficar acima do stop de refer\u00eancia.");e.name="InvalidSizingError";throw e;}
  const stopGain=roundPrice(entry+risk),quantityRaw=floorDecimalRatio(budget,entry),executable=quantityRaw>=1;
  const grossValue=executable?roundPrice(quantityRaw*entry):null,unusedBalance=executable?roundPrice(budget-grossValue):null;
  const lossAmount=executable?roundPrice(quantityRaw*risk):null,gainAmount=executable?roundPrice(quantityRaw*(stopGain-entry)):null;
  if(!Array.isArray(extraUnavailable))throw new TypeError("unavailable deve ser uma lista de campos.");
  for(const item of extraUnavailable)if(!item||typeof item.field!=="string"||typeof item.reason!=="string")throw new TypeError("unavailable deve conter objetos field/reason.");
  const known=new Set(UNAVAILABLE_FIELDS.map(x=>x.field));
  if(extraUnavailable.some(x=>known.has(x.field))){const e=new Error("unavailable n\u00e3o pode repetir um campo j\u00e1 marcado.");e.name="InvalidSizingError";throw e;}
  const names=extraUnavailable.map(x=>x.field);
  if(new Set(names).size!==names.length){const e=new Error("unavailable n\u00e3o pode conter campos repetidos entre si.");e.name="InvalidSizingError";throw e;}
  const unavailable=[...(executable?[]:[{field:"quantity",reason:"Nem uma a\u00e7\u00e3o cabe no or\u00e7amento de compra com este pre\u00e7o."}]),...UNAVAILABLE_FIELDS.map(x=>({...x})),...extraUnavailable.map(x=>({...x}))];
  return Object.freeze({referencePrice:entry,stopPrice:stop,riskPerShare:risk,budget,quantity:executable?quantityRaw:null,grossValue,unusedBalance,stopGainPrice:stopGain,stopLossPercent:(stop-entry)/entry*100,stopGainPercent:(stopGain-entry)/entry*100,lossAmount,gainAmount,executable,unavailable:Object.freeze(unavailable)});
 }
 function rsi14(bars){
  const closes=bars.map(x=>x.close),out=Array(closes.length).fill(null);if(closes.length<=14)return out;
  const gains=[],losses=[];for(let i=1;i<closes.length;i++){const delta=closes[i]-closes[i-1];gains.push(Math.max(delta,0));losses.push(Math.max(-delta,0));}
  let avgGain=gains.slice(0,14).reduce((a,b)=>a+b,0)/14,avgLoss=losses.slice(0,14).reduce((a,b)=>a+b,0)/14;
  const calc=(g,l)=>g===0&&l===0?50:l===0?100:g===0?0:100-100/(1+g/l);
  out[14]=calc(avgGain,avgLoss);
  for(let i=15;i<closes.length;i++){const move=i-1;avgGain=(avgGain*13+gains[move])/14;avgLoss=(avgLoss*13+losses[move])/14;out[i]=calc(avgGain,avgLoss);}return out;
 }
 function stochasticSlow(bars){
  const n=bars.length,raw=Array(n).fill(null),slow=Array(n).fill(null),slowD=Array(n).fill(null);
  for(let i=13;i<n;i++){const w=bars.slice(i-13,i+1),high=Math.max(...w.map(x=>x.high)),low=Math.min(...w.map(x=>x.low));raw[i]=high===low?null:100*(bars[i].close-low)/(high-low);}
  const average=w=>w.some(x=>x===null)?null:w.reduce((a,b)=>a+b,0)/w.length;
  for(let i=14;i<n;i++)slow[i]=average(raw.slice(i-2,i+1));
  for(let i=15;i<n;i++)slowD[i]=average(slow.slice(i-2,i+1));
  return {raw,slow,slowD};
 }
 function isoUtc(timestamp){return new Date(timestamp).toISOString().replace(".000Z","+00:00");}
 function compactUtc(timestamp){return new Date(timestamp).toISOString().replace(/[-:]/g,"").replace(".000Z","Z").replace(/\.\d{3}Z$/,"Z");}
 function captureSnapshot(d1,h1,index,trigger,filterState,signalId,atrValue){
  const bar=h1.bars[index],prefix=h1.bars.slice(0,index+1),previousD1=d1.bars.filter(x=>x.complete&&x.sessionDate<bar.sessionDate);
  const eligible=[];for(let i=0;i<previousD1.length;i++)if(previousD1[i].sessionDate<bar.sessionDate&&previousD1[i].endAt<=bar.startAt)eligible.push(i);
  const ema9=ema(previousD1.map(x=>x.close),9),ema21=ema(previousD1.map(x=>x.close),21),ema50=ema(previousD1.map(x=>x.close),50);
  const last=eligible.length?eligible[eligible.length-1]:null,slope=last!==null&&last>0&&ema9[last]!==null&&ema9[last-1]!==null?ema9[last]-ema9[last-1]:null;
  const d1View={session:last===null?null:previousD1[last].sessionDate,close:last===null?null:previousD1[last].close,ema9:last===null?null:ema9[last],ema21:last===null?null:ema21[last],ema50:last===null?null:ema50[last],ema9_slope:slope,filter_state:filterState};
  const rsi=rsi14(prefix).at(-1),stoch=stochasticSlow(prefix),slowK=stoch.slow.at(-1),slowD=stoch.slowD.at(-1),insufficient=rsi===null||slowK===null;
  const rsiView={rsi14:rsi,stochastic_k_slow:slowK,stochastic_d:slowD,oversold_factor:insufficient?null:rsi<30&&slowK<20,reason:insufficient?"Indicador sem aquecimento suficiente no candle de confirma\u00e7\u00e3o.":null};
  const confirmedAt=trigger.confirmedIndex>=0&&trigger.confirmedIndex<h1.bars.length?h1.bars[trigger.confirmedIndex].sessionDate:null;
  const higherLowAt=trigger.higherLowIndex>=0&&trigger.higherLowIndex<h1.bars.length?h1.bars[trigger.higherLowIndex].sessionDate:null;
  const snapshotAtr=Number.isFinite(atrValue)?atrValue:(atr14(prefix).at(-1)||0);
  const structure={level:trigger.level,trigger_close:trigger.triggerClose,higher_low_price:trigger.higherLowPrice,atr14:snapshotAtr,confirmed_at:confirmedAt,higher_low_at:higherLowAt,condition:SETUP_CONDITIONS[trigger.setup]};
  return Object.freeze({asset:d1.symbol,signal_id:signalId,captured_at:isoUtc(bar.endAt),version:"d081-v1",source_id:bar.sourceId,price_adjustment:bar.priceAdjustment,d1:Object.freeze(d1View),rsi_stochastic:Object.freeze(rsiView),setup:Object.freeze({kind:SETUP_NAMES[trigger.setup],conditions:SETUP_CONDITIONS[trigger.setup]}),structure:Object.freeze(structure)});
 }
 function buildSignalTemplate(d1,h1,index,trigger,filterState,atrValue){
  const bar=h1.bars[index],signalId=d1.symbol+"-"+trigger.setup+"-"+compactUtc(bar.startAt),snapshot=captureSnapshot(d1,h1,index,trigger,filterState,signalId,atrValue);
  const rawStopPrice=trigger.higherLowPrice-.5*snapshot.structure.atr14,rawRiskPerShare=bar.close-rawStopPrice;
  return Object.freeze({signalId,asset:bar.symbol,setup:trigger.setup,timeframe:"H1",confirmationStartAt:bar.startAt,confirmationEndAt:bar.endAt,d1FilterState:filterState,referencePrice:bar.close,qualityLabel:QUALITY_PENDING,criteria:Object.freeze([]),snapshot,triggerIndex:index,triggerStartAt:bar.startAt,level:trigger.level,triggerClose:trigger.triggerClose,confirmedIndex:trigger.confirmedIndex,higherLowIndex:trigger.higherLowIndex,higherLowPrice:trigger.higherLowPrice,atr14:atrValue,rawStopPrice,rawRiskPerShare,priceAdjustment:h1.priceAdjustment,sourceId:h1.sourceId});
 }
 function sizeSignalTemplate(template,purchaseBudget){
  const decision=buildRiskDecision({higherLowPrice:template.higherLowPrice,atr14:template.snapshot.structure.atr14,referencePrice:template.referencePrice,purchaseBudget});
  return Object.freeze({...template,referencePrice:decision.referencePrice,stopPrice:decision.stopPrice,riskPerShare:decision.riskPerShare,budget:decision.budget,quantity:decision.quantity,grossValue:decision.grossValue,unusedBalance:decision.unusedBalance,stopGainPrice:decision.stopGainPrice,stopLossPercent:decision.stopLossPercent,stopGainPercent:decision.stopGainPercent,lossAmount:decision.lossAmount,gainAmount:decision.gainAmount,executable:decision.executable,unavailable:decision.unavailable});
 }
 function buildSignalDraft(d1,h1,index,trigger,filterState,options={}){
  const atrValue=atr14(h1.bars)[index],template=buildSignalTemplate(d1,h1,index,trigger,filterState,atrValue);
  return sizeSignalTemplate(template,options.purchaseBudget);
 }
 function detectLastPullback(bars,analysis){
  const index=bars.length-1,lh=lastConfirmed(analysis.highs,"lower_high",index);
  if(!lh)return [];
  const hl=lastConfirmed(analysis.lows,"higher_low",index,{beforeIndex:lh.index});
  if(!hl||index<=lh.confirmationIndex||bars[index].close<=lh.price)return [];
  const firstEligible=Math.max(lh.confirmationIndex,hl.confirmationIndex)+1;
  for(let i=firstEligible;i<index;i++)if(bars[i].close>lh.price)return [];
  return [{setup:SETUPS.PULLBACK,level:lh.price,triggerIndex:index,triggerClose:bars[index].close,confirmedIndex:lh.index,higherLowIndex:hl.index,higherLowPrice:hl.price}];
 }
 function detectLastBreakout(bars,analysis){
  const index=bars.length-1,resistance=analysis.highs.at(-1);
  if(!resistance)return [];
  const hl=lastConfirmed(analysis.lows,"higher_low",index,{afterIndex:resistance.confirmationIndex});
  if(!hl||index<=hl.confirmationIndex||bars[index].close<=resistance.price)return [];
  const firstEligible=Math.max(resistance.confirmationIndex,hl.confirmationIndex)+1;
  for(let i=firstEligible;i<index;i++)if(bars[i].close>resistance.price)return [];
  return [{setup:SETUPS.BREAKOUT,level:resistance.price,triggerIndex:index,triggerClose:bars[index].close,confirmedIndex:resistance.index,higherLowIndex:hl.index,higherLowPrice:hl.price}];
 }
 function prepareLastClosed(d1Dataset,h1Dataset){
  const canCache=!!d1Dataset&&!!h1Dataset&&Object.isFrozen(d1Dataset)&&Object.isFrozen(d1Dataset.bars)&&Object.isFrozen(h1Dataset)&&Object.isFrozen(h1Dataset.bars);
  let byH1=canCache?preparedLastClosedCache.get(d1Dataset):null;
  if(byH1&&byH1.has(h1Dataset))return byH1.get(h1Dataset);
  const d1=normalizeDataset(d1Dataset,TIMEFRAMES.D1),h1=normalizeDataset(h1Dataset,TIMEFRAMES.H1);
  if(d1.symbol!==h1.symbol)fail("D1 e H1 devem pertencer ao mesmo ativo.");
  if(d1.sourceId!==h1.sourceId||d1.priceAdjustment!==h1.priceAdjustment)fail("D1 e H1 precisam ter a mesma origem e o mesmo ajuste de pre\u00e7os.");
  const bars=h1.bars,index=bars.length-1,filterState=evaluateD1Filter(d1.bars,bars[index]),atrValues=atr14(bars),atrValue=atrValues[index];
  let templates=[];
  if(atrValue!==null){
   const structure=analyzeStructure(bars);
   const current=uniqueTriggers([...detectLastPullback(bars,structure),...detectLastBreakout(bars,structure),...detectBreakoutRetest(bars,structure).filter(t=>t.triggerIndex===index)]);
   if(filterState==="aprovado")templates=current.filter(t=>bars[index].close-(t.higherLowPrice-.5*atrValue)>0).map(t=>buildSignalTemplate(d1,h1,index,t,filterState,atrValue));
  }
  const prepared=Object.freeze({filterState,templates:Object.freeze(templates)});
  if(canCache){if(!byH1){byH1=new WeakMap();preparedLastClosedCache.set(d1Dataset,byH1);}byH1.set(h1Dataset,prepared);}
  return prepared;
 }
 function analyzeLastClosed(d1Dataset,h1Dataset,options={}){
  const prepared=prepareLastClosed(d1Dataset,h1Dataset),purchaseBudget=nonNegativeFinite(options.purchaseBudget,"purchase_budget");
  return Object.freeze({filterState:prepared.filterState,signals:Object.freeze(prepared.templates.map(t=>sizeSignalTemplate(t,purchaseBudget)))});
 }
 function scanLastClosed(d1Dataset,h1Dataset,options={}){
  return analyzeLastClosed(d1Dataset,h1Dataset,options).signals;
 }
 function prepareLastSession(d1Dataset,h1Dataset,requestedSessionDate){
  const canCache=!!d1Dataset&&!!h1Dataset&&Object.isFrozen(d1Dataset)&&Object.isFrozen(d1Dataset.bars)&&Object.isFrozen(h1Dataset)&&Object.isFrozen(h1Dataset.bars);
  let byH1=canCache?preparedLastSessionCache.get(d1Dataset):null;
  let byDate=byH1&&byH1.get(h1Dataset);
  const d1=normalizeDataset(d1Dataset,TIMEFRAMES.D1),h1=normalizeDataset(h1Dataset,TIMEFRAMES.H1);
  if(d1.symbol!==h1.symbol)fail("D1 e H1 devem pertencer ao mesmo ativo.");
  if(d1.sourceId!==h1.sourceId||d1.priceAdjustment!==h1.priceAdjustment)fail("D1 e H1 precisam ter a mesma origem e o mesmo ajuste de preços.");
  const bars=h1.bars,latestDate=bars.reduce((latest,b)=>!latest||b.sessionDate>latest?b.sessionDate:latest,null);
  const sessionDate=requestedSessionDate===undefined||requestedSessionDate===null?latestDate:requestedSessionDate;
  if(typeof sessionDate!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate))fail("A data do pregão do relatório deve usar o formato AAAA-MM-DD.");
  if(byDate&&byDate.has(sessionDate))return byDate.get(sessionDate);
  const sessionIndexes=[];
  for(let i=0;i<bars.length;i++)if(bars[i].sessionDate===sessionDate)sessionIndexes.push(i);
  if(!sessionIndexes.length){
   const unavailable=Object.freeze({sessionDate,available:false,filterState:"indisponivel",technicalTriggerCount:0,blockedByFilterCount:0,unavailableAtrCount:0,invalidRiskCount:0,templates:Object.freeze([])});
   if(canCache){if(!byH1){byH1=new WeakMap();preparedLastSessionCache.set(d1Dataset,byH1);}if(!byDate){byDate=new Map();byH1.set(h1Dataset,byDate);}byDate.set(sessionDate,unavailable);}
   return unavailable;
  }
  const structure=analyzeStructure(bars),atrValues=atr14(bars),sessionSet=new Set(sessionIndexes);
  const candidates=uniqueSessionTriggers([
   ...detectPullback(bars,structure).filter(t=>sessionSet.has(t.triggerIndex)),
   ...detectBreakout(bars,structure).filter(t=>sessionSet.has(t.triggerIndex)),
   ...detectBreakoutRetest(bars,structure).filter(t=>sessionSet.has(t.triggerIndex))
  ]);
  let filterState=evaluateD1Filter(d1.bars,bars[sessionIndexes[0]]);
  let blockedByFilterCount=0,unavailableAtrCount=0,invalidRiskCount=0;
  const templates=[];
  for(const trigger of candidates){
   const index=trigger.triggerIndex,bar=bars[index],eventFilter=evaluateD1Filter(d1.bars,bar);
   if(eventFilter!=="aprovado"){blockedByFilterCount++;if(filterState==="aprovado")filterState=eventFilter;continue;}
   const atrValue=atrValues[index];
   if(atrValue===null){unavailableAtrCount++;continue;}
   const stop=trigger.higherLowPrice-.5*atrValue;
   if(!Number.isFinite(stop)||stop<=0||bar.close-stop<=0){invalidRiskCount++;continue;}
   templates.push(buildSignalTemplate(d1,h1,index,trigger,eventFilter,atrValue));
  }
  const prepared=Object.freeze({sessionDate,available:true,filterState,technicalTriggerCount:candidates.length,blockedByFilterCount,unavailableAtrCount,invalidRiskCount,templates:Object.freeze(templates)});
  if(canCache){if(!byH1){byH1=new WeakMap();preparedLastSessionCache.set(d1Dataset,byH1);}if(!byDate){byDate=new Map();byH1.set(h1Dataset,byDate);}byDate.set(sessionDate,prepared);}
  return prepared;
 }
 function analyzeLastSession(d1Dataset,h1Dataset,options={}){
  const prepared=prepareLastSession(d1Dataset,h1Dataset,options.sessionDate),purchaseBudget=nonNegativeFinite(options.purchaseBudget,"purchase_budget");
  return Object.freeze({sessionDate:prepared.sessionDate,available:prepared.available,filterState:prepared.filterState,technicalTriggerCount:prepared.technicalTriggerCount,blockedByFilterCount:prepared.blockedByFilterCount,unavailableAtrCount:prepared.unavailableAtrCount,invalidRiskCount:prepared.invalidRiskCount,signals:Object.freeze(prepared.templates.map(t=>sizeSignalTemplate(t,purchaseBudget)))});
 }
 function scanLastSession(d1Dataset,h1Dataset,options={}){
  return analyzeLastSession(d1Dataset,h1Dataset,options).signals;
 }
 root.SinaisD061Engine=Object.freeze({mapPriceAdjustment,normalizeDataset,evaluateD1Filter,atr14,analyzeStructure,detectPullback,detectBreakout,detectBreakoutRetest,roundPrice,stopLossReference,buildRiskDecision,captureSnapshot,buildSignalDraft,analyzeLastClosed,scanLastClosed,analyzeLastSession,scanLastSession,SETUPS,QUALITY_PENDING});
})(typeof globalThis!=="undefined"?globalThis:this);
if(typeof module!=="undefined"&&module.exports)module.exports=globalThis.SinaisD061Engine;

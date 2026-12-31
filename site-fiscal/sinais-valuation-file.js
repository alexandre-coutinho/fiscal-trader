(function(root){
 "use strict";
 function positiveNumber(value,label){
  if(value===null||value===undefined)return null;
  if(typeof value!=="number"||!Number.isFinite(value))throw new Error(label+" deve ser número ou nulo.");
  return value>0?value:null;
 }
 function finiteNumber(value,label){
  if(value===null||value===undefined)return null;
  if(typeof value!=="number"||!Number.isFinite(value))throw new Error(label+" deve ser número finito ou nulo.");
  return value;
 }
 function optionalText(value){
  if(value===null||value===undefined||value==="")return null;
  if(typeof value!=="string")throw new Error("Período e data de referência devem ser textos.");
  return value.slice(0,40);
 }
 function parseProfitHistory(value,ticker){
  if(value===null||value===undefined)return Object.freeze([]);
  if(!Array.isArray(value))throw new Error("Histórico de lucro inválido para "+ticker+".");
  const byYear=new Map();
  for(const row of value){
   if(!row||typeof row!=="object")throw new Error("Registro de lucro inválido para "+ticker+".");
   const year=Number(row.year);
   const netIncome=finiteNumber(row.net_income,"Lucro líquido anual");
   if(!Number.isInteger(year)||year<1900||year>2200)throw new Error("Ano inválido no histórico de lucro para "+ticker+".");
   if(netIncome===null)continue;
   if(byYear.has(year))throw new Error("Ano duplicado no histórico de lucro para "+ticker+".");
   byYear.set(year,Object.freeze({
    year,
    netIncome,
    period:optionalText(row.period)
   }));
  }
  return Object.freeze([...byYear.values()].sort((a,b)=>a.year-b.year).slice(-10));
 }
 function classifyProfitTrend(history){
  if(!Array.isArray(history)||history.length<3){
   return Object.freeze({key:"indefinida",label:"Indefinida",detail:"São necessários três exercícios anuais válidos.",years:[]});
  }
  const periods=history.slice().sort((a,b)=>a.year-b.year).slice(-3);
  if(periods.some((item,index)=>!item||!Number.isInteger(item.year)||typeof item.netIncome!=="number"||!Number.isFinite(item.netIncome)||(index>0&&item.year-periods[index-1].year!==1))){
   return Object.freeze({key:"indefinida",label:"Indefinida",detail:"Os três exercícios mais recentes não são consecutivos ou contêm dados inválidos.",years:periods.map(item=>item&&item.year).filter(Number.isInteger)});
  }
  const variations=[];
  for(let index=1;index<periods.length;index++){
   const previous=periods[index-1].netIncome;
   const current=periods[index].netIncome;
   const denominator=Math.max(Math.abs(previous),Math.abs(current),1);
   variations.push((current-previous)/denominator);
  }
  const threshold=0.03;
  const years=periods.map(item=>item.year);
  const variationText=variations.map((value,index)=>(value>0?"+":"")+new Intl.NumberFormat("pt-BR",{style:"percent",maximumFractionDigits:1}).format(value)+" ("+years[index]+"→"+years[index+1]+")").join("; ");
  if(variations.every(value=>value>threshold)){
   return Object.freeze({key:"ascendente",label:"Ascendente",detail:"Lucro líquido dos controladores em crescimento nos dois intervalos: "+variationText+".",years});
  }
  if(variations.every(value=>value< -threshold)){
   return Object.freeze({key:"descendente",label:"Descendente",detail:"Lucro líquido dos controladores em redução nos dois intervalos: "+variationText+".",years});
  }
  if(variations.every(value=>Math.abs(value)<=threshold)){
   return Object.freeze({key:"estavel",label:"Estável",detail:"Variações anuais dentro da faixa de ±3%: "+variationText+".",years});
  }
  return Object.freeze({key:"indefinida",label:"Indefinida",detail:"A direção do lucro não foi consistente nos dois intervalos: "+variationText+".",years});
 }
 function parse(source){
  if(typeof source!=="string")throw new Error("Conteúdo do arquivo inválido.");
  let payload;
  try{payload=JSON.parse(source);}catch(e){throw new Error("O arquivo não contém JSON válido.");}
  if(!payload||payload.schema_version!==1||payload.source!=="Lummios"||!Array.isArray(payload.tickers)){
   throw new Error("Formato incompatível. É esperado um arquivo Lummios schema_version 1.");
  }
  const byTicker=new Map();
  for(const row of payload.tickers){
   if(!row||typeof row.ticker!=="string")throw new Error("Existe um registro sem ticker válido.");
   const ticker=row.ticker.trim().toUpperCase();
   if(!/^[A-Z0-9]{4,6}$/.test(ticker))throw new Error("Ticker inválido no arquivo: "+ticker+".");
   if(byTicker.has(ticker))throw new Error("Ticker duplicado no arquivo: "+ticker+".");
   const current=positiveNumber(row.pl_current,"P/L atual");
   const roe=finiteNumber(row.roe_current,"ROE atual");
   const minimum=positiveNumber(row.pl_min,"P/L mínimo");
   const maximum=positiveNumber(row.pl_max,"P/L máximo");
   if(minimum!==null&&maximum!==null&&minimum>maximum)throw new Error("P/L mínimo maior que o máximo para "+ticker+".");
   const profitHistory=parseProfitHistory(row.profit_history,ticker);
   byTicker.set(ticker,Object.freeze({
    current,
    roe,
    currentPeriod:optionalText(row.current_period),
    currentReferenceDate:optionalText(row.current_reference_date),
    minimum,
    minimumPeriod:optionalText(row.min_period),
    maximum,
    maximumPeriod:optionalText(row.max_period),
    profitHistory,
    profitTrend:classifyProfitTrend(profitHistory),
    profitHistoryError:optionalText(row.profit_history_error),
    error:optionalText(row.error)
   }));
  }
  if(!byTicker.size)throw new Error("O arquivo não contém tickers.");
  return Object.freeze({
   generatedAt:optionalText(payload.generated_at),
   byTicker
  });
 }
 const api=Object.freeze({parse,parseProfitHistory,classifyProfitTrend});
 if(typeof module!=="undefined"&&module.exports)module.exports=api;
 if(root)root.SinaisValuationFile=api;
})(typeof globalThis!=="undefined"?globalThis:this);

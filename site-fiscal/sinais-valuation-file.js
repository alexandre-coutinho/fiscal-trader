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
   byTicker.set(ticker,Object.freeze({
    current,
    roe,
    currentPeriod:optionalText(row.current_period),
    currentReferenceDate:optionalText(row.current_reference_date),
    minimum,
    minimumPeriod:optionalText(row.min_period),
    maximum,
    maximumPeriod:optionalText(row.max_period),
    error:optionalText(row.error)
   }));
  }
  if(!byTicker.size)throw new Error("O arquivo não contém tickers.");
  return Object.freeze({
   generatedAt:optionalText(payload.generated_at),
   byTicker
  });
 }
 const api=Object.freeze({parse});
 if(typeof module!=="undefined"&&module.exports)module.exports=api;
 if(root)root.SinaisValuationFile=api;
})(typeof globalThis!=="undefined"?globalThis:this);

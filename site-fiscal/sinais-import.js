/* Importador local dos CSVs nativos do Profit Pro. Sem rede ou persistência. */
const TIMEFRAMES=Object.freeze({D1:8,H1:9,M30:9});
const SOURCE_ID="profit-pro-windows-csv-v1", BRT="America/Sao_Paulo";
const BRT_PARTS_FORMATTER=new Intl.DateTimeFormat("en-CA",{timeZone:BRT,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const BRT_DATE_FORMATTER=new Intl.DateTimeFormat("en-CA",{timeZone:BRT,year:"numeric",month:"2-digit",day:"2-digit"});
const NUMBER_PATTERN=/^-?(?:(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?|\d+(?:\.\d+)?)(?:[eE][+-]?\d+)?$/;
const DATE_PATTERN=/^(\d{2})\/(\d{2})\/(\d{4})$/;
const TIME_PATTERN=/^(\d{2}):(\d{2}):(\d{2})$/;
// Caches transitórios de metadados repetidos; nenhum dado de negociação é armazenado.
const BRT_INSTANT_CACHE=new Map(),DATE_PARSE_CACHE=new Map(),TIME_PARSE_CACHE=new Map();
function fail(message,line){const e=new Error(line?`Linha ${line}: ${message}`:message);e.name="ProfitProCsvError";e.line=line||null;throw e;}
function parseNumber(raw,field,line,optional=false){
 const value=String(raw??"").trim();if(!value){if(optional)return null;fail(`${field} ausente.`,line);}
 if(!NUMBER_PATTERN.test(value))fail(`${field} inválido: "${value}".`,line); const normalized=value.includes(",")?value.replace(/\./g,"").replace(",","."):value; const n=Number(normalized);if(!Number.isFinite(n))fail(`${field} não finito.`,line);return n;
}
function parseDate(value,line){
 const raw=String(value).trim(),cached=DATE_PARSE_CACHE.get(raw);
 if(cached)return cached;
 const m=DATE_PATTERN.exec(raw);if(!m)fail("data deve estar no formato DD/MM/AAAA.",line);
 const [,dd,mm,yyyy]=m,d=new Date(Date.UTC(+yyyy,+mm-1,+dd));
 if(d.getUTCFullYear()!==+yyyy||d.getUTCMonth()!==+mm-1||d.getUTCDate()!==+dd)fail("data inexistente.",line);
 const parsed=Object.freeze({year:+yyyy,month:+mm,day:+dd,iso:`${yyyy}-${mm}-${dd}`});
 if(DATE_PARSE_CACHE.size>=4096)DATE_PARSE_CACHE.clear();
 DATE_PARSE_CACHE.set(raw,parsed);
 return parsed;
}
function brtInstant(date,time="00:00:00"){
 const key=date.iso+"T"+time,cached=BRT_INSTANT_CACHE.get(key);
 if(cached!==undefined){BRT_INSTANT_CACHE.delete(key);BRT_INSTANT_CACHE.set(key,cached);return cached;}
 const [h,m,s]=time.split(":").map(Number),guess=Date.UTC(date.year,date.month-1,date.day,h,m,s);
 const fmt=BRT_PARTS_FORMATTER;let candidate=guess;
 for(let i=0;i<2;i++){const p=Object.fromEntries(fmt.formatToParts(new Date(candidate)).filter(x=>x.type!=="literal").map(x=>[x.type,Number(x.value)]));candidate+=guess-Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);}
 if(BRT_INSTANT_CACHE.size>=16000)BRT_INSTANT_CACHE.clear();
 BRT_INSTANT_CACHE.set(key,candidate);
 return candidate;
}
function parseTime(value,line){
 const raw=String(value).trim(),cached=TIME_PARSE_CACHE.get(raw);
 if(cached)return cached;
 const m=TIME_PATTERN.exec(raw);
 if(!m||+m[1]>23||+m[2]>59||+m[3]>59)fail("hora inválida; esperado HH:MM:SS.",line);
 const parsed=`${m[1]}:${m[2]}:${m[3]}`;
 if(TIME_PARSE_CACHE.size>=128)TIME_PARSE_CACHE.clear();
 TIME_PARSE_CACHE.set(raw,parsed);
 return parsed;
}
function todayBrt(ts){return BRT_DATE_FORMATTER.format(new Date(ts));}
function normalizeAdjustments(value){
 if(!value||typeof value.dividendsInterestBonifications!=="boolean"||typeof value.splitsReverseSplits!=="boolean")fail("informe separadamente as duas opções de ajustes corporativos do Profit Pro.");
 return Object.freeze({dividendsInterestBonifications:value.dividendsInterestBonifications,splitsReverseSplits:value.splitsReverseSplits});
}
function parseProfitProCsv(text,options={}){
 if(typeof text!=="string"||!text.trim())fail("arquivo vazio.");
 const timeframe=options.timeframe;if(!Object.hasOwn(TIMEFRAMES,timeframe))fail("selecione explicitamente D1, H1/60min ou M30.");
 const adjustments=normalizeAdjustments(options.adjustments),asOf=options.asOf instanceof Date?options.asOf.getTime():Date.now();if(!Number.isFinite(asOf))fail("instante de referência inválido.");
 const rows=[],seen=new Set();let symbol=null;const today=todayBrt(asOf);
 const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/);
 for(let i=0;i<lines.length;i++){
  const raw=lines[i].trim();if(!raw)continue;const line=i+1,cells=raw.split(";");
  if(cells.length!==TIMEFRAMES[timeframe])fail(`esperadas ${TIMEFRAMES[timeframe]} colunas para ${timeframe}; recebidas ${cells.length}.`,line);
  const ticker=cells[0].trim().toUpperCase();if(!/^[A-Z0-9]{3,12}$/.test(ticker))fail("ticker inválido.",line);
  if(symbol&&symbol!==ticker)fail("o arquivo contém mais de um ativo.",line);symbol=ticker;
  const date=parseDate(cells[1],line),time=timeframe==="D1"?"00:00:00":parseTime(cells[2],line),offset=timeframe==="D1"?2:3;
  if(date.iso>today)fail("data futura na exportação.",line);
  const startAt=brtInstant(date,time),duration=timeframe==="D1"?86400000:timeframe==="H1"?3600000:1800000,endAt=startAt+duration;
  if(startAt>asOf)fail("candle com início futuro.",line);if(seen.has(startAt))fail("candle duplicado.",line);seen.add(startAt);
  const open=parseNumber(cells[offset],"abertura",line),high=parseNumber(cells[offset+1],"máxima",line),low=parseNumber(cells[offset+2],"mínima",line),close=parseNumber(cells[offset+3],"fechamento",line);
  const financialVolume=parseNumber(cells[offset+4],"volume financeiro",line,true),quantity=parseNumber(cells[offset+5],"quantidade",line,true);
  if([open,high,low,close].some(v=>v<=0))fail("preços OHLC devem ser maiores que zero.",line);
  if(high<Math.max(open,close,low)||low>Math.min(open,close,high))fail("OHLC inconsistente.",line);
  if(financialVolume!==null&&financialVolume<0)fail("volume financeiro negativo.",line);
  if(quantity!==null&&(!Number.isSafeInteger(quantity)||quantity<0))fail("quantidade deve ser inteiro não negativo.",line);
  const complete=timeframe==="D1"?date.iso<today:endAt<=asOf;
  rows.push({symbol,timeframe,sessionDate:date.iso,startAt,endAt,open,high,low,close,financialVolumeBrl:financialVolume,quantityVolumeShares:quantity,sourceId:SOURCE_ID,adjustments,complete});
 }
 if(!rows.length)fail("nenhum candle encontrado.");rows.sort((a,b)=>a.startAt-b.startAt);
 const incomplete=rows.filter(x=>!x.complete);if(incomplete.length){const latest=rows[rows.length-1];if(incomplete.some(x=>x!==latest))fail("há candle incompleto fora da posição mais recente; confira a exportação.");rows.pop();}
 if(!rows.length)fail("o arquivo não contém candles fechados.");
 return Object.freeze({symbol,timeframe,sourceId:SOURCE_ID,adjustments,count:rows.length,firstSessionDate:rows[0].sessionDate,lastSessionDate:rows.at(-1).sessionDate,bars:Object.freeze(rows.map(Object.freeze))});
}
function createProfitProImportSession(){
 const datasets=new Map();return Object.freeze({
  add(result){const key=`${result.symbol}:${result.timeframe}`;if(datasets.has(key))fail(`já existe uma série ${result.timeframe} para ${result.symbol} nesta sessão.`);datasets.set(key,result);return datasets.size;},
  list(){return Array.from(datasets.values());},clear(){datasets.clear();},get size(){return datasets.size;}
 });
}
const api=Object.freeze({parseProfitProCsv,createProfitProImportSession,SOURCE_ID});
if(typeof globalThis!=="undefined")globalThis.SinaisProfitProImport=api;
if(typeof module!=="undefined"&&module.exports)module.exports=api;

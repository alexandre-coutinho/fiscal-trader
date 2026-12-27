const test=require('node:test');
const assert=require('node:assert/strict');
const engine=require('../site-fiscal/sinais-engine.js');

function confirmed(pivots,index){return pivots.filter(p=>p.confirmationIndex<=index);}
function lastConfirmed(pivots,label,index,{beforeIndex=null,afterIndex=null}={}){
 let selected=null;
 for(const p of pivots){
  if(p.confirmationIndex>index)break;
  if(p.label!==label)continue;
  if(beforeIndex!==null&&p.index>=beforeIndex)continue;
  if(afterIndex!==null&&p.index<=afterIndex)continue;
  selected=p;
 }
 return selected;
}
function legacyPullback(bars,analysis){
 const out=[],emitted=new Set();
 for(let i=0;i<bars.length;i++){
  const highs=confirmed(analysis.highs,i),lows=confirmed(analysis.lows,i),lh=lastConfirmed(highs,'lower_high',i);
  if(!lh)continue;
  const hl=lastConfirmed(lows,'higher_low',i,{beforeIndex:lh.index});
  if(!hl||i<=lh.confirmationIndex||bars[i].close<=lh.price)continue;
  const key=hl.index+':'+lh.index;
  if(emitted.has(key))continue;
  emitted.add(key);
  out.push({setup:'pullback',level:lh.price,triggerIndex:i,triggerClose:bars[i].close,confirmedIndex:lh.index,higherLowIndex:hl.index,higherLowPrice:hl.price});
 }
 return out;
}
function legacyBreakout(bars,analysis){
 const out=[],emitted=new Set();
 for(let i=0;i<bars.length;i++){
  const highs=confirmed(analysis.highs,i),lows=confirmed(analysis.lows,i);
  if(!highs.length)continue;
  const resistance=highs.at(-1),hl=lastConfirmed(lows,'higher_low',i,{afterIndex:resistance.confirmationIndex});
  if(!hl||i<=hl.confirmationIndex||bars[i].close<=resistance.price)continue;
  const key=resistance.index+':'+hl.index;
  if(emitted.has(key))continue;
  emitted.add(key);
  out.push({setup:'breakout',level:resistance.price,triggerIndex:i,triggerClose:bars[i].close,confirmedIndex:resistance.index,higherLowIndex:hl.index,higherLowPrice:hl.price});
 }
 return out;
}
function legacyRetestAtIndex(bars,analysis,index){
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
  const hl=lows.find(p=>p.index>rejection&&p.label==='higher_low'&&p.price>resistance.price);
  if(!hl)continue;
  let trigger=null;
  for(let i=hl.confirmationIndex+1;i<=index;i++)if(bars[i].close>bars[rejection].high){trigger=i;break;}
  if(trigger===null||trigger!==index)continue;
  let invalid=false;
  for(let i=rejection+1;i<trigger;i++)if(bars[i].close<resistance.price){invalid=true;break;}
  if(invalid)continue;
  out.push({setup:'breakout_retest',level:bars[rejection].high,triggerIndex:trigger,triggerClose:bars[trigger].close,confirmedIndex:rejection,higherLowIndex:hl.index,higherLowPrice:hl.price});
 }
 return out;
}
function unique(items){
 const seen=new Set(),out=[];
 for(const item of items){
  const key=item.setup+':'+item.triggerIndex;
  if(!seen.has(key)){seen.add(key);out.push(item);}
 }
 return out.sort((a,b)=>a.triggerIndex-b.triggerIndex||a.setup.localeCompare(b.setup)||a.confirmedIndex-b.confirmedIndex);
}
function makeBars(seed,count=420){
 let state=seed>>>0,close=35;
 const random=()=>{state=(1664525*state+1013904223)>>>0;return state/4294967296;};
 const bars=[];
 for(let i=0;i<count;i++){
  const open=close+(random()-.5)*.25;
  close=Math.max(2,close+(random()-.5)*1.4+Math.sin(i/17)*.08);
  const high=Math.max(open,close)+.08+random()*.7;
  const low=Math.min(open,close)-.08-random()*.7;
  const session=Math.floor(i/7),date=new Date(Date.UTC(2026,0,1+session)).toISOString().slice(0,10);
  bars.push({symbol:'TEST3',timeframe:'H1',sessionDate:date,startAt:Date.UTC(2026,0,1+session,13+i%7),endAt:Date.UTC(2026,0,1+session,14+i%7),open,high,low,close,sourceId:'profit-pro-windows-csv-v1',complete:true});
 }
 return bars;
}

test('detectores incrementais preservam os resultados anteriores em séries variadas',()=>{
 for(let seed=1;seed<=12;seed++){
  const bars=makeBars(seed),structure=engine.analyzeStructure(bars);
  assert.deepEqual(engine.detectPullback(bars,structure),legacyPullback(bars,structure),'pullback seed '+seed);
  assert.deepEqual(engine.detectBreakout(bars,structure),legacyBreakout(bars,structure),'breakout seed '+seed);
 }
});

test('reteste calculado uma vez por série equivale à varredura candle a candle',()=>{
 for(let seed=1;seed<=12;seed++){
  const bars=makeBars(seed+100),structure=engine.analyzeStructure(bars);
  const sessionDate=bars.at(-1).sessionDate;
  const indexes=[];
  for(let i=0;i<bars.length;i++)if(bars[i].sessionDate===sessionDate)indexes.push(i);
  const indexSet=new Set(indexes);
  const previous=indexes.flatMap(index=>legacyRetestAtIndex(bars,structure,index));
  const optimized=engine.detectBreakoutRetest(bars,structure).filter(item=>indexSet.has(item.triggerIndex));
  assert.deepEqual(unique(optimized),unique(previous),'reteste seed '+seed);
 }
});

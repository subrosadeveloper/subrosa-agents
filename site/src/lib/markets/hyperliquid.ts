'use client';

import { useEffect, useRef, useState } from 'react';

/** Public trade[XYZ] HIP-3 perpetual markets, not tokenized spot shares. */
export const MARKETS = [
  { symbol:'AAPL', coin:'xyz:AAPL', name:'Apple', units:25.68 },
  { symbol:'NVDA', coin:'xyz:NVDA', name:'NVIDIA', units:45.37 },
  { symbol:'TSLA', coin:'xyz:TSLA', name:'Tesla', units:12.6 },
  { symbol:'SP500', coin:'xyz:SP500', name:'S&P 500', units:0.225 },
  { symbol:'GOOGL', coin:'xyz:GOOGL', name:'Alphabet', units:0 },
  { symbol:'META', coin:'xyz:META', name:'Meta', units:0 },
  { symbol:'AMD', coin:'xyz:AMD', name:'AMD', units:0 },
] as const;
export type Symbol = typeof MARKETS[number]['symbol'];
export type Range = 'Live · seconds'|'1 hour'|'1 day'|'1 week'|'1 month'|'1 year';
export type Point={time:number;price:number;volume?:number};
type Candle={t:number;c:string|number;v:string|number};
type Quote={mid:number; previousClose:number|null;updatedAt:number};
type Snapshot={quote:Partial<Record<Symbol,Quote>>;status:'connecting'|'live'|'reconnecting'|'unavailable'|'stale'};
const API='https://api.hyperliquid.xyz/info';
const WS='wss://api.hyperliquid.xyz/ws';
const ranges:Record<Exclude<Range,'Live · seconds'>,{interval:string;ms:number}>={
  '1 hour':{interval:'1m',ms:60*60*1000},
  '1 day':{interval:'15m',ms:24*60*60*1000},
  '1 week':{interval:'1h',ms:7*24*60*60*1000},
  '1 month':{interval:'4h',ms:30*24*60*60*1000},
  '1 year':{interval:'1d',ms:365*24*60*60*1000},
};
async function info(payload:unknown,signal?:AbortSignal){const r=await fetch(API,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal});if(!r.ok)throw new Error(`Market data error ${r.status}`);return r.json()}
function asPoint(c:Candle):Point|null{const price=Number(c.c),volume=Number(c.v),time=Number(c.t);return Number.isFinite(price)&&price>0&&Number.isFinite(time)?{time,price,volume:Number.isFinite(volume)?volume:0}:null}
function applyCandle(points:Point[],point:Point){const previous=points[points.length-1];if(previous&&point.time<previous.time)return points;if(previous?.time===point.time)return [...points.slice(0,-1),point];return [...points,point].slice(-5000)}

// Shared in-memory requests keep recent charts ready when a user switches markets.
// A short TTL keeps the cached candle history bounded and fresh; data is never fabricated.
type HistoricalRange=Exclude<Range,'Live · seconds'>;
type CacheEntry={at:number;promise:Promise<Point[]>};
const historyCache=new Map<string,CacheEntry>();
function historyFor(coin:string,range:HistoricalRange):Promise<Point[]>{
 const key=`${coin}:${range}`,now=Date.now(),existing=historyCache.get(key);
 if(existing&&now-existing.at<60_000)return existing.promise;
 const spec=ranges[range];
 const promise=info({type:'candleSnapshot',req:{coin,interval:spec.interval,startTime:now-spec.ms,endTime:now}},AbortSignal.timeout(12_000))
  .then((rows:Candle[])=>Array.isArray(rows)?rows.map(asPoint).filter((p):p is Point=>p!==null):[])
  .catch(error=>{historyCache.delete(key);throw error});
 historyCache.set(key,{at:now,promise});return promise;
}

export function useMarketData(selected:Symbol,range:Range){
 const [snapshot,setSnapshot]=useState<Snapshot>({quote:{},status:'connecting'});
 const [history,setHistory]=useState<Point[]>([]);const [indexHistory,setIndexHistory]=useState<Point[]>([]);const [historyKey,setHistoryKey]=useState('');
 const [historyStatus,setHistoryStatus]=useState<'loading'|'ready'|'unavailable'>('loading');
 const [livePoints,setLivePoints]=useState<Point[]>([]);
 const [sparks,setSparks]=useState<Partial<Record<Symbol,Point[]>>>({});
 const activeSymbol=useRef(selected);
 useEffect(()=>{activeSymbol.current=selected},[selected]);
 const previous=useRef<Partial<Record<Symbol,number>>>({});
 useEffect(()=>{
  let closed=false,timer:ReturnType<typeof setTimeout>,socket:WebSocket|undefined,ping:ReturnType<typeof setInterval>,lastUpdate=0;
  const freshness=setInterval(()=>{if(lastUpdate && Date.now()-lastUpdate>30000)setSnapshot(s=>s.status==='live'?{...s,status:'stale'}:s)},5000);
  const ctrl=new AbortController();
  info({type:'metaAndAssetCtxs',dex:'xyz'},ctrl.signal).then((data:[{universe:{name:string}[]},{prevDayPx:string;midPx:string;markPx:string}[]])=>{
   if(!Array.isArray(data)||!Array.isArray(data[0]?.universe)||!Array.isArray(data[1]))return;
   const next:Partial<Record<Symbol,Quote>>={};
   for(const m of MARKETS){const i=data[0].universe.findIndex(x=>x.name===m.coin);const c=data[1][i];if(!c)continue;const prev=Number(c.prevDayPx);const mid=Number(c.midPx||c.markPx);if(Number.isFinite(prev)&&prev>0)previous.current[m.symbol]=prev;if(Number.isFinite(mid)&&mid>0)next[m.symbol]={mid,previousClose:previous.current[m.symbol]||null,updatedAt:Date.now()};}
   setSnapshot(x=>({...x,quote:{...next,...x.quote}}));
  }).catch(()=>{});
  // Candles used for the small per-market trend lines are actual hourly venue candles.
  for(const m of MARKETS){const end=Date.now();info({type:'candleSnapshot',req:{coin:m.coin,interval:'1h',startTime:end-24*60*60*1000,endTime:end}},ctrl.signal).then((rows:Candle[])=>{if(Array.isArray(rows))setSparks(x=>({...x,[m.symbol]:rows.map(asPoint).filter((p):p is Point=>p!==null)}))}).catch(()=>{});}
  function connect(){if(closed)return;setSnapshot(s=>({...s,status:s.status==='connecting'?'connecting':'reconnecting'}));socket=new WebSocket(WS);
   socket.onopen=()=>{socket?.send(JSON.stringify({method:'subscribe',subscription:{type:'allMids',dex:'xyz'}}));ping=setInterval(()=>{if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({method:'ping'}));},50000)};
   socket.onmessage=e=>{let msg;try{msg=JSON.parse(e.data)}catch{return}if(msg.channel!=='allMids'||!msg.data?.mids)return;const receivedAt=Date.now();lastUpdate=receivedAt;const mids=msg.data.mids as Record<string,string>;const next:Partial<Record<Symbol,Quote>>={};for(const m of MARKETS){const mid=Number(mids[m.coin]);if(Number.isFinite(mid)&&mid>0)next[m.symbol]={mid,previousClose:previous.current[m.symbol]||null,updatedAt:receivedAt}}if(!Object.keys(next).length)return;
    setSnapshot(old=>({quote:{...old.quote,...next},status:'live'}));const current=next[activeSymbol.current];if(current){const second=Math.floor(receivedAt/1000)*1000;setLivePoints(old=>{const p={time:second,price:current.mid};return old.at(-1)?.time===second?[...old.slice(0,-1),p]:[...old,p].slice(-120)})}
   };
   socket.onerror=()=>socket?.close();socket.onclose=()=>{clearInterval(ping);if(!closed){setSnapshot(s=>({...s,status:'reconnecting'}));timer=setTimeout(connect,3000)}};
  }
  connect();return()=>{closed=true;ctrl.abort();clearTimeout(timer);clearInterval(ping);clearInterval(freshness);socket?.close()};
 },[]);
 useEffect(()=>{setLivePoints([])},[selected,range]);
 useEffect(()=>{
  if(range==='Live · seconds'){setHistoryKey(`${selected}:${range}`);setHistoryStatus('ready');return}
  setHistoryStatus('loading');setHistory([]);setIndexHistory([]);
  let closed=false;const market=MARKETS.find(x=>x.symbol===selected)!;const spec=ranges[range];let socket:WebSocket|undefined;let retry:ReturnType<typeof setTimeout>;let heartbeat:ReturnType<typeof setInterval>;
  // The comparison never blocks the selected chart.
  if(selected!=='SP500')historyFor('xyz:SP500',range).then(index=>{if(!closed)setIndexHistory(index)}).catch(()=>{});
  historyFor(market.coin,range).then(data=>{if(closed)return;setHistory(data);setHistoryKey(`${selected}:${range}`);setHistoryStatus(data.length?'ready':'unavailable');
   function connectCandle(){if(closed)return;socket=new WebSocket(WS);socket.onopen=()=>{socket?.send(JSON.stringify({method:'subscribe',subscription:{type:'candle',coin:market.coin,interval:spec.interval}}));heartbeat=setInterval(()=>{if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({method:'ping'}))},50000)};socket.onmessage=e=>{let msg;try{msg=JSON.parse(e.data)}catch{return}if(msg.channel!=='candle'||!msg.data)return;const p=asPoint(msg.data);if(p)setHistory(old=>applyCandle(old,p))};socket.onerror=()=>socket?.close();socket.onclose=()=>{clearInterval(heartbeat);if(!closed)retry=setTimeout(connectCandle,3000)}}connectCandle();
  }).catch(()=>{if(!closed){setHistoryKey(`${selected}:${range}`);setHistoryStatus('unavailable')}});
  return()=>{closed=true;clearTimeout(retry);clearInterval(heartbeat);socket?.close()};
 },[selected,range]);
 // Warm the remaining default-range histories gently, after the main chart resolves.
 useEffect(()=>{
  if(range!=='1 month'||historyStatus!=='ready')return;
  let cancelled=false;let timer:ReturnType<typeof setTimeout>;
  const others=MARKETS.filter(m=>m.symbol!==selected);let i=0;
  const next=()=>{if(cancelled||i>=others.length)return;historyFor(others[i++].coin,'1 month').catch(()=>{}).finally(()=>{if(!cancelled)timer=setTimeout(next,250)})};
  timer=setTimeout(next,350);return()=>{cancelled=true;clearTimeout(timer)};
 },[range,historyStatus,selected]);

 return {...snapshot,history:range==='Live · seconds'?livePoints:historyKey===`${selected}:${range}`?history:[],indexHistory:historyKey===`${selected}:${range}`?indexHistory:[],historyStatus:range==='Live · seconds'?historyStatus:historyKey===`${selected}:${range}`?historyStatus:'loading',sparks};
}

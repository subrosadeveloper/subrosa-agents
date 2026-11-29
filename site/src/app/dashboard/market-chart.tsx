'use client';
import { useMemo, useState } from 'react';
import type { Point, Range, Symbol } from '@/lib/markets/hyperliquid';

const WIDTH=740,HEIGHT=310, PLOT=260;
const dollars=(v:number)=>'$'+v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
function timeLabel(ms:number,range:Range){const date=new Date(ms);return range==='Live · seconds'?date.toLocaleTimeString('en-US',{minute:'2-digit',second:'2-digit'}):range==='1 hour'||range==='1 day'?date.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}):date.toLocaleDateString('en-US',{month:'short',day:'numeric'})}
function path(points:Point[],lo:number,hi:number,start:number,end:number){return points.map(p=>`${((p.time-start)*WIDTH/Math.max(1,end-start)).toFixed(2)},${(8+PLOT-(p.price-lo)/(hi-lo)*PLOT).toFixed(2)}`).join(' ')}
export function MarketChart({range,symbol,data,indexData,status}:{range:Range;symbol:Symbol;data:Point[];indexData:Point[];status:'loading'|'ready'|'unavailable'}){
 const [hover,setHover]=useState<number|null>(null);
 const prepared=useMemo(()=>{
   const indexMap=new Map(indexData.map(p=>[p.time,p.price]));
   const aligned=data.map(p=>({time:p.time,price:indexMap.get(p.time)})).filter((p):p is {time:number;price:number}=>p.price!==undefined);
   const first=aligned[0];const base=data.find(p=>p.time===first?.time)?.price;
   const rebased=first&&base?aligned.map(p=>({time:p.time,price:p.price/first.price*base})):[];
   const vals=[...data.map(p=>p.price),...rebased.map(p=>p.price)];
   const min=vals.length?Math.min(...vals):0,max=vals.length?Math.max(...vals):1,pad=Math.max((max-min)*.1,max*.001,0.01);
   return {lo:min-pad,hi:max+pad,rebased,maxVolume:Math.max(0,...data.map(p=>p.volume||0))};
 },[data,indexData]);
 const {lo,hi,rebased,maxVolume}=prepared;
 if(status==='loading')return <div className="chart-message" role="status">Loading market history…</div>;
 if(status==='unavailable')return <div className="chart-message" role="status">Market history is unavailable. Check your connection.</div>;
 if(data.length<2)return <div className="chart-message" role="status">Waiting for live market updates…</div>;
 const start=data[0].time,end=data[data.length-1].time;const xpos=(t:number)=>(t-start)*WIDTH/Math.max(1,end-start);const plot=path(data,lo,hi,start,end);const compare=rebased.length>1?path(rebased,lo,hi,start,end):'';
 const ticks=[0,1,2,3,4].map(i=>hi-(hi-lo)*i/4);
 const labels=[0,.25,.5,.75,1].map(n=>data[Math.min(data.length-1,Math.round((data.length-1)*n))]);
 const current=hover===null?null:data[Math.min(hover,data.length-1)];
 return <div className="chart-wrap" onMouseLeave={()=>setHover(null)}>
  <div className="chart-axis">{ticks.map((n,i)=><span key={i}>{dollars(n)}</span>)}</div>
  <svg className="main-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`${symbol} perpetual market prices for ${range}`} onMouseMove={e=>{const b=e.currentTarget.getBoundingClientRect();setHover(Math.max(0,Math.min(data.length-1,Math.round((e.clientX-b.left)/b.width*(data.length-1)))));}}>
    <defs><linearGradient id="market-area" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#ff750d" stopOpacity=".2"/><stop offset="1" stopColor="#ff750d" stopOpacity="0"/></linearGradient></defs>
    {[0,1,2,3,4,5,6,7,8,9,10,11].map(i=><line key={i} x1={i*WIDTH/11} x2={i*WIDTH/11} y1="4" y2="307" stroke="#393633" strokeWidth="1"/>)}
    {maxVolume>0&&data.map((p,i)=>{const height=Math.max(0,(p.volume||0)/maxVolume*38);return <rect key={p.time} x={xpos(p.time)} y={307-height} width={Math.max(1,Math.min(5,WIDTH/data.length*.45))} height={height} fill="#e9bf45" opacity=".8"/>})}
    <polygon points={`0,268 ${plot} ${WIDTH},268`} fill="url(#market-area)"/><polyline points={plot} fill="none" stroke="#ff6900" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round"/>
    {compare&&<polyline points={compare} fill="none" stroke="#ff9b47" strokeWidth="3" strokeDasharray="0 9" strokeLinecap="round"/>}
    {current&&hover!==null&&<><line x1={xpos(current.time)} x2={xpos(current.time)} y1="0" y2="307" stroke="#ffffff55"/><circle cx={xpos(current.time)} cy={8+PLOT-(current.price-lo)/(hi-lo)*PLOT} r="5" fill="#ff6900" stroke="#fff" strokeWidth="2"/></>}
  </svg>
  {current&&hover!==null&&<div className="chart-tip" style={{left:`${Math.max(12,Math.min(72,hover/(data.length-1)*85))}%`}}><span>{new Date(current.time).toLocaleString()}</span><b>{dollars(current.price)}</b></div>}
  <div className="chart-months">{labels.map((p,i)=><span key={i}>{timeLabel(p.time,range)}</span>)}</div>
 </div>
}
export function Spark({points}:{points?:Point[]}){
 if(!points||points.length<2)return <span className="spark-empty">—</span>;
 const values=points.map(p=>p.price),min=Math.min(...values),max=Math.max(...values),delta=max-min||1;
 const coords=values.map((v,i)=>`${(i*100/(values.length-1)).toFixed(2)},${(31-(v-min)/delta*27).toFixed(2)}`).join(' ');
 return <svg viewBox="0 0 100 35" aria-label="24 hour price history"><polyline points={coords} fill="none" stroke={values.at(-1)!>=values[0]?'#65c49a':'#ee7262'} strokeWidth="2"/></svg>
}

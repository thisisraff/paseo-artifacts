// Touch picking adapted from paseo-design-canvas 0.6.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
import { z } from "zod";
import { anchor } from "../shared/feedback";
import type { ReaderComments } from "../shared/board-view";
import { describe } from "./describe";

export type Picked = z.infer<typeof anchor>;
const coordinate = z.number().min(0).max(1);
const tip = z.object({ pin: z.number().int().positive(), x: coordinate, y: coordinate });
export type Tip = z.infer<typeof tip>;
const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pick"), frame: z.number(), target: anchor.nullable() }),
  z.object({ type: z.literal("tips"), frame: z.number(), tips: z.array(tip) }),
]);
export function readPick(message: unknown, frame: number, board: string) {
  const data = event.safeParse(message).data;
  if (!data || data.frame !== frame) return;
  if (data.type === "pick" && data.target && data.target.board !== board) return;
  return data;
}

// Keep comment text, chat IDs, save and send outside HtmlFrame. Send only
// geometry and taps. The host verifies the frame and the daemon checks IDs.
export function readerPicks(data: ReaderComments, frame: number) {
  const { board, sourceIds, app } = data;
  const pins = data.pins
    .filter((p) => p.board === board)
    .map(({ pin, element, u, v }) => ({ pin, element, u, v }));
  const config = JSON.stringify({ board, sourceIds, app, pins }).replaceAll("<", "\\u003c");
  return `<style>html body :is(a,button,input,select,textarea,summary,label,[tabindex],[contenteditable],audio,video){interactivity:auto!important;pointer-events:auto!important}</style>
<script>(function(){
 const root=document.documentElement, config=${config}, frame=${frame};
 const ids=config.sourceIds && new Set(config.sourceIds);
 ${describe}
 const post=data=>window.parent.postMessage(data,"*");
 const clamp=n=>Math.max(0,Math.min(1,n));
 // Some WebKit versions report boxes in local CSS pixels but subtract
 // the visual scroll offset. Convert page coordinates before subtracting it
 // again. A fixed bar can undo the page zoom, and its list can reapply it.
 function bounds(el){
   const r=el.getBoundingClientRect();
   if(!root.hasAttribute("data-reader-zoom")||Math.abs(root.getBoundingClientRect().width-root.offsetWidth)>1)return r;
   let scale=1;
   for(let node=el;node;node=node.parentElement)scale*=parseFloat(getComputedStyle(node).zoom)||1;
   return {left:(r.left+scrollX)*scale-scrollX,top:(r.top+scrollY)*scale-scrollY,
     width:r.width*scale,height:r.height*scale};
 }
 function element(el){
   let id=el.getAttribute("data-art-id");
   if(id||!ids)return id;
   const nodes=root.querySelectorAll("body[data-art-id],body *");
   const index=Array.prototype.indexOf.call(nodes,el);
   if(index<0)return;
   id="generated-"+index;
   while(ids.has(id))id="_"+id;
   return id;
 }
 // Leave touchstart alone. A swipe or a pinch must never pick anything.
 function cancel(e){e.preventDefault()}
 window.addEventListener("submit",cancel,true);
 window.addEventListener("mousedown",cancel,true);
 window.addEventListener("focusin",e=>e.target.blur?.(),true);
 window.addEventListener("click",function(e){
   e.preventDefault();
   let el=e.target;
   if(!ids)el=el.closest("[data-art-id]");
   else if(el instanceof SVGElement)el=el.closest("[data-art-id],svg");
   const id=el&&element(el), rect=el&&bounds(el);
   if(!id||!rect.width||!rect.height)return post({frame,type:"pick",target:null});
   const target={board:config.board,element:id,u:clamp((e.clientX-rect.left)/rect.width),v:clamp((e.clientY-rect.top)/rect.height)};
   if(ids&&!ids.has(id))target.descriptor=describe(el,el.getAttribute("data-art-id"));
   if(config.app)target.seen=(el.innerText||"").trim().slice(0,180);
   post({frame,type:"pick",target});
 },true);
 if(!config.pins.length)return;
 let scheduled=false;
 const nodes=new Map();
 function measure(){
   scheduled=false;
   const tips=[], view=window.visualViewport;
   const width=view?view.width:innerWidth,height=view?view.height:innerHeight;
   for(const p of config.pins){
     const el=nodes.get(p.element);
     if(!el)continue;
     const r=bounds(el);
     const x=(r.left+p.u*r.width-(view?view.offsetLeft:0))/width;
     const y=(r.top+p.v*r.height-(view?view.offsetTop:0))/height;
     if(r.width&&r.height&&x>=0&&x<=1&&y>=0&&y<=1)tips.push({pin:p.pin,x,y});
   }
   post({type:"tips",frame,tips});
 }
 function schedule(){if(!scheduled){scheduled=true;requestAnimationFrame(measure)}}
 document.addEventListener("DOMContentLoaded",function(){
   const wanted=new Set(config.pins.map(p=>p.element));
   root.querySelectorAll(ids?"body[data-art-id],body *":"[data-art-id]").forEach(function(el,i){
     let id=el.getAttribute("data-art-id");
     if(!id&&ids){id="generated-"+i;while(ids.has(id))id="_"+id}
     if(wanted.has(id))nodes.set(id,el);
   });
   new ResizeObserver(schedule).observe(root);
   schedule();
 },{once:true});
 for(const type of ["load","scroll","resize","touchmove","touchend"])window.addEventListener(type,schedule,{capture:true,passive:true});
})();</script>`;
}

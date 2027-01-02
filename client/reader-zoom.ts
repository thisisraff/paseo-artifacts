import { freezeUnits } from "./reader-units";
import type { ReaderPage } from "./fit-board";

// HtmlFrame disables built-in Android zoom. Keep ordinary one-finger scrolling
// native. A pinch scales the inert document around the two fingers' midpoint.
// Only trusted layout numbers are interpolated, never markup or page data.
export function readerZoom(scale: number, ios: boolean, page: ReaderPage, freeze: boolean) {
  const { android = false, frame = 0, deviceWidth } = page;
  const viewportScaled = ios && !deviceWidth;
  // Keep the Android WebView at device scale while the document paints the zoom.
  const viewport = android
    ? '<meta name="viewport" content="width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=1">'
    : "";
  return `${viewport}<style>html:root,body,body *{touch-action:pan-x pan-y!important}
html:root[data-reader-zoom],html[data-reader-zoom] body,html[data-reader-zoom] body *{touch-action:pan-y!important}</style>
<script>(function(){
 const root = document.documentElement;
 const fit = ${scale}, viewport = ${viewportScaled ? scale : 1};
 let tapTimer, base, width, previous, level = 1, pair, down, last;
 const nativePan=${android}, responsive=${deviceWidth};
 function point(t){return {x:t.clientX,y:t.clientY};}
 function distance(a,b){ return Math.hypot(a.x-b.x,a.y-b.y); }
 function fingers(t){
   const a=point(t[0]), b=point(t[1]);
   return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,distance(a,b))};
 }
 // Hold viewport bars at fit so their labels stay visible and leave room
 // for the page in landscape. In a fixed shell, zoom its scrolling pane.
 const pinned=[],undo=[];
 const webkit=CSS.supports("-webkit-touch-callout","none");
 ${freeze ? freezeUnits : ""}
 function remember(el,keys){
   return keys.map(key=>[key,el.style.getPropertyValue(key),el.style.getPropertyPriority(key)]);
 }
 function restore(el,values){
   for(const [key,value,priority] of values)el.style.setProperty(key,value,priority);
 }
 let header=0, empty=false;
 function pin(el,kind){
   const css=getComputedStyle(el);
   pinned.push({el,kind,width:css.width,old:remember(el,["width","zoom","translate","-webkit-text-size-adjust"])});
 }
 function findBars(){
   for(const el of root.querySelectorAll("body,body *")){
     const css=getComputedStyle(el);
     if(css.position!=="fixed"&&css.position!=="sticky")continue;
     const r=el.getBoundingClientRect();
     const full=Math.abs(r.left)<=1&&Math.abs(r.right-innerWidth)<=1;
     // Include wide floating bars near an edge, but leave small buttons alone.
     const inset=css.position==="fixed"&&r.left>0&&r.right<innerWidth&&r.width>innerWidth/2&&
       r.height<innerHeight/2&&Math.min(r.top,innerHeight-r.bottom)<=r.height;
     if(!r.height||(!full&&!inset))continue;
     if(css.position==="sticky"){
       if(css.top==="auto"&&css.bottom==="auto")continue;
       if(css.top!=="auto")header+=r.height;
       pin(el,"sticky");
     }else if(!el.offsetParent){
       if(r.height>=innerHeight-1){
         const lists=Array.from(el.querySelectorAll("*")).filter(child=>
           /^(auto|scroll)$/.test(getComputedStyle(child).overflowY)&&child.clientWidth>=r.width-1);
         if(!lists.length)continue;
         for(const list of lists)pin(list,"list");
       }
       pin(el,"fixed");
     }
   }
 }
 function panFixed(){
   if(level>1)for(const {el,kind} of pinned){
     if(kind==="fixed")continue;
     const x=kind==="list"?-scrollX/level:scrollX;
     el.style.setProperty("translate",x+"px","important");
   }
 }
 window.addEventListener("scroll",panFixed,{passive:true});
 // WebKit returns a zoomed list's top in its local CSS pixels.
 function listTop(el){
   return el.getBoundingClientRect().top*(webkit?(base||1)*level:1);
 }
 function anchor(p){
   // A full-screen shell can scroll its own list while the page never
   // scrolls vertically. Track the list coordinate under the midpoint too.
   let inner;
   for(let el=document.elementFromPoint(p.x,p.y);el&&el!==root;el=el.parentElement){
     if(el.scrollHeight<=el.clientHeight||!/^(auto|scroll)$/.test(getComputedStyle(el).overflowY))continue;
     const y=el.scrollTop+(p.y-listTop(el))/((base||1)*level);
     inner={el,y,top:scrollY};
     break;
   }
   return {x:(scrollX+p.x)/level,y:(scrollY+p.y)/level,inner,level,d:p.d};
 }
 if(nativePan)window.addEventListener("message",function(e){
   const m=e.data;
   if(!pair&&m&&m.type==="reader-pan"&&m.frame===${frame}&&Number.isFinite(m.left))
     window.scrollTo(m.left,scrollY);
 });
 function zoom(next, p, origin){
   if(!base) {
     base=parseFloat(getComputedStyle(root).zoom)||1;
     width=root.getBoundingClientRect().width/base;
     const keys=["zoom","width","min-height","-webkit-text-size-adjust"];
     previous=remember(root,keys);
     if(responsive){
       empty=!root.offsetHeight;
       findBars();
     }
   }
   const before=level;
   level=Math.max(1,Math.min(Math.max(5,1/(base*viewport)),next));
   ${freeze ? `if(webkit&&before===1&&level>1)freezeUnits(root,innerWidth/base,innerHeight/base,undo);` : ""}
   root.toggleAttribute("data-reader-zoom",level>1);
   if(level===1) {
     for(const reset of undo.splice(0))reset();
     restore(root,previous);
     for(const {el,old} of pinned)restore(el,old);
   } else {
     if(responsive)root.style.setProperty("width",width+"px","important");
     // An all-fixed page can have no flow height. Give WebKit a horizontal
     // scroll range without overriding an authored minimum on other pages.
     if(empty&&pinned.length)root.style.setProperty("min-height","1px","important");
     for(const {el,kind,width} of pinned){
       const list=kind==="list";
       if(kind!=="fixed")el.style.setProperty("width",width,"important");
       el.style.setProperty("zoom",String(list?level:1/level),"important");
       if(webkit)el.style.setProperty("-webkit-text-size-adjust",list?(level*100)+"%":"100%","important");
     }
     root.style.setProperty("zoom",String(base*level),"important");
     // The host fixes text size in WebKit, so match it to the zoom explicitly.
     if(webkit)root.style.setProperty("-webkit-text-size-adjust",responsive?(level*100)+"%":"auto","important");
   }
   window.dispatchEvent(new CustomEvent("reader-zoom",{detail:level}));
   // A sticky header occupies the same screen space at both scales.
   const y=origin.y*level-p.y+header*(1-level/origin.level);
   window.scrollTo(origin.x*level-p.x,origin.inner?origin.inner.top:y);
   panFixed();
   if(origin.inner){
     const {el,y}=origin.inner;
     el.scrollTop=y-(p.y-listTop(el))/(base*level);
   }
   if(nativePan)window.parent.postMessage({type:"reader-zoom",frame:${frame},level,left:scrollX},"*");
 }
 // Rebuild the same zoom and Android pan track before restoring scroll.
 window.addEventListener("reader-resume",function(e){
   const {level,left}=e.detail;
   zoom(level,{x:0,y:0},{x:left/level,y:0,level});
 },{once:true});
 window.addEventListener("touchstart",function(e){
   if(e.touches.length===1){down=point(e.touches[0]);down.time=Date.now();down.left=scrollX;return}
   clearTimeout(tapTimer);last=down=null;
   if(e.touches.length===2){
     pair=anchor(fingers(e.touches));
     if(e.cancelable)e.preventDefault();
   }
 },{passive:false});
 function drag(p){
   const dx=p.clientX-down.x, dy=p.clientY-down.y;
   if(!down.pan&&Math.hypot(dx,dy)<=5)return;
   last=null;
   if(!down.pan&&(level<=1||Math.abs(dx)<=Math.abs(dy))){down=null;return}
   down.pan=true;
   if(!nativePan)window.scrollTo(down.left-dx,scrollY);
 }
 window.addEventListener("touchmove",function(e){
   if(pair&&e.touches.length===2){
     if(e.cancelable)e.preventDefault();
     const p=fingers(e.touches);
     zoom(pair.level*p.d/pair.d,p,pair);
   } else if(down&&e.touches.length===1){
     drag(e.touches[0]);
     if(!nativePan&&down&&down.pan&&e.cancelable)e.preventDefault();
   }
 },{passive:false});
 window.addEventListener("touchend",function(e){
   if(pair){if(e.touches.length<2)pair=null;down=last=null;return}
   const p=down;
   down=null;
   if(!p||p.pan||e.touches.length||Date.now()-p.time>300)return;
   if(last&&p.time-last.time<340&&distance(p,last)<30){
     if(e.cancelable)e.preventDefault();
     clearTimeout(tapTimer);
     const actual=1/((base||parseFloat(getComputedStyle(root).zoom)||fit)*viewport);
     zoom(level>1.001?1:actual,p,anchor(p));
     last=null;
   } else {
     last=p;
     ${page.comments ? "" : `tapTimer=setTimeout(()=>window.parent.postMessage({type:"reader-tap",frame:${frame}},"*"),350);`}
   }
 },{passive:false});
 window.addEventListener("touchcancel",function(){pair=last=down=null});
})();</script>`;
}

// Adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
// Shared between the desktop inspector and the phone picker.
export const describe = ` function describe(el,id){
   var parent=el.parentElement, path=[], ancestor;
   for(var node=el;parent&&path.length<64;node=parent,parent=parent.parentElement){
     path.unshift(Array.prototype.indexOf.call(parent.children,node));
     ancestor=parent.getAttribute("data-art-id");
     if(ancestor||parent===document.body)break;
   }
   var implicit={button:"button",textarea:"textbox",input:"textbox",select:"combobox",li:"listitem",img:"img",nav:"navigation",table:"table",tr:"row",td:"cell",main:"main"};
   var role=el.getAttribute("role")||(Object.hasOwn(implicit,el.localName)&&implicit[el.localName])||(/^h[1-6]$/.test(el.localName)?"heading":"generic");
   return {tag:el.localName.slice(0,64),role:role.slice(0,80),text:(el.innerText||el.textContent||el.getAttribute("aria-label")||el.getAttribute("alt")||"").replace(/\\s+/g," ").trim().slice(0,180),ancestor:ancestor||undefined,renderedId:id||undefined,path:path};
 }
`;

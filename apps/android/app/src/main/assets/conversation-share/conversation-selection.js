(() => {
 const rows=[...document.querySelectorAll('.selection-row')];
 function center(node) {
   if(node.nodeType===Node.TEXT_NODE) {
     const i=node.textContent.search(/\S/);if(i<0)return null;
     const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+1);
     const r=[...range.getClientRects()].find(r=>r.width>0&&r.height>0);return r?r.top+r.height/2:null;
   }
   if(node.nodeType!==Node.ELEMENT_NODE)return null;
   const style=getComputedStyle(node);if(style.display==='none'||style.visibility==='hidden'||node.classList.contains('katex-mathml'))return null;
   if(node.matches('.katex-html,img,hr')){const r=node.getBoundingClientRect();return r.top+r.height/2;}
   for(const child of node.childNodes){const result=center(child);if(result!==null)return result;}return null;
 }
 let mathLayouts=new WeakMap();
 function align(){
   document.querySelectorAll('.math-source').forEach(el=>{
     if(!el.querySelector('.katex') || !el.getClientRects().length)return;
     const key=el.parentElement.clientWidth+':'+getComputedStyle(el.parentElement).fontSize;
     if(mathLayouts.get(el)===key)return;
     window.fitConversationMath(el);mathLayouts.set(el,key);
   });
   rows.forEach(row=>{const value=center(row.querySelector('.message'));if(value!==null)row.querySelector('.check').style.top=(value-row.getBoundingClientRect().top-12)+'px';});}
 function toggle(row){if(row.getAttribute('aria-disabled')==='true')return;location.href='lobster-share://toggle/'+encodeURIComponent(row.dataset.id);}
 rows.forEach(row=>{row.addEventListener('click',e=>{e.preventDefault();toggle(row);});row.addEventListener('keydown',e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();toggle(row);}});});
 // Replace only a decoded thumbnail; failed previews retain the filename and selection.
 window.updateAttachmentPreview=(id,src)=>{
   const block=[...document.querySelectorAll('[data-share-block]')].find(el=>el.dataset.shareBlock===id);
   if(!block || block.querySelector('img'))return;
   const img=new Image();img.className='attachment';img.alt=block.textContent;
   img.onload=()=>{if(img.naturalWidth && img.naturalHeight){block.replaceChildren(img);align();}};
   img.src=src;
 };
 window.updateSelection=ids=>{rows.forEach(row=>row.setAttribute('aria-checked',ids.includes(row.dataset.id)));};
 window.selectionAlignment=()=>rows.map(row=>({id:row.dataset.id,center:center(row.querySelector('.message')),check:row.querySelector('.check').getBoundingClientRect().top+12}));
 const resize=new ResizeObserver(align);rows.forEach(row=>resize.observe(row));document.fonts.ready.then(()=>{mathLayouts=new WeakMap();align();});
 window.addEventListener('resize',align);
 const timer=setInterval(()=>{align();const state=window.conversationShare.state();if(state.prepared||state.error){clearInterval(timer);rows.find(row=>row.getAttribute('aria-checked')==='true')?.scrollIntoView({block:'start'});}},100);
})();

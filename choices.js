// Keep form semantics, validation, names and existing input/change handlers.
(()=>{
 if(!HTMLElement.prototype.showPopover)return
 document.documentElement.classList.add('localChoices')
 let current=null
 const isSelect=e=>e instanceof HTMLSelectElement&&!e.multiple&&e.size<=1&&!e.disabled
 function close(restore=false){
 if(!current)return
 const {field,box}=current
 current=null
 box.hidePopover();box.remove()
 field.removeAttribute('aria-controls');field.removeAttribute('aria-expanded')
 if(restore&&field.isConnected)field.focus({preventScroll:true})
 }
 function open(field,letter=''){
 if(current?.field===field){close(true);return}
 close()
 const options=Array.from(field.options).filter(o=>!o.hidden&&!o.disabled)
 if(!options.length)return
 const name=field.getAttribute('aria-label')||field.labels?.[0]?.firstChild?.textContent?.trim()||'Выберите вариант'
 const box=document.createElement('div')
 box.popover='manual';box.className='choicePopup'
 box.innerHTML='<div class="pickSearch"><input type="search" aria-label="Поиск варианта" placeholder="Найти…"></div><div id="pickList" tabindex="-1" role="listbox"></div><small hidden>Ничего не найдено</small>'
 const list=box.querySelector('#pickList'),search=box.querySelector('input')
 const searchable=options.length>=9
 if(!searchable)search.parentElement.remove()
 else{
 search.setAttribute('role','combobox');search.setAttribute('aria-controls','pickList');search.setAttribute('aria-expanded','true');search.setAttribute('aria-autocomplete','list')
 }
 list.setAttribute('aria-label',name)
 const host=field.closest('dialog')||document.body
 host.append(box)
 current={field,box}
 field.setAttribute('aria-expanded','true');field.setAttribute('aria-controls','pickList')
 const focus=searchable?search:list
 let rows=[],index=0,menuHeight=0
 function highlight(i){
 index=Math.max(0,Math.min(i,rows.length-1))
 list.querySelector('.cursor')?.classList.remove('cursor')
 const el=list.children[index]
 if(!el){focus.removeAttribute('aria-activedescendant');return}
 el.classList.add('cursor')
 focus.setAttribute('aria-activedescendant',el.id)
 const top=el.offsetTop
 if(top<list.scrollTop)list.scrollTop=top
 if(top+el.offsetHeight>list.scrollTop+list.clientHeight)list.scrollTop=top+el.offsetHeight-list.clientHeight
 }
 function place(){
 if(!field.isConnected||!field.getClientRects().length){close();return}
 const r=field.getBoundingClientRect(),h=host.getBoundingClientRect(),v=window.visualViewport
 const left=Math.max(8,host===document.body?8:h.left+8),right=Math.min(document.documentElement.clientWidth-8,host===document.body?innerWidth-8:h.right-8)
 const top=Math.max((v?.offsetTop||0)+8,host===document.body?8:h.top+8),bottom=Math.min((v?.offsetTop||0)+(v?.height||innerHeight)-8,host===document.body?innerHeight-8:h.bottom-8)
 if(r.bottom<=top||r.top>=bottom){close();return}
 const w=Math.min(right-left,Math.max(r.width,searchable?295:228))
 const below=bottom-r.bottom-5,above=r.top-top-5
 box.style.width=w+'px'
 box.style.left=Math.max(left,Math.min(r.left,right-w))+'px'
 const max=Math.min(348,Math.max(0,bottom-top))
 box.style.maxHeight=max+'px'
 if(searchable){
 menuHeight=Math.max(menuHeight,box.offsetHeight)
 box.style.height=menuHeight+"px"
 }
 let height=box.offsetHeight
 const down=below>=height||below>=above
 if(Math.max(below,above)>=Math.min(height,165)){
 box.style.maxHeight=Math.min(max,down?below:above)+'px'
 height=box.offsetHeight
 box.style.top=(down?r.bottom+5:r.top-height-5)+'px'
 }else box.style.top=Math.max(top,top+(bottom-top-height)/2)+'px'
 }
 function draw(){
 const q=search.value.trim().toLocaleLowerCase('ru')
 rows=options.filter(o=>o.label.toLocaleLowerCase('ru').includes(q))
 list.replaceChildren(...rows.map((o,i)=>{
 const el=document.createElement('div')
 el.id='pickOption'+i;el.dataset.index=i;el.setAttribute('role','option');el.setAttribute('aria-selected',o.selected)
 el.textContent=o.label
 return el
 }))
 box.querySelector('small').hidden=!!rows.length
 place();highlight(q?0:rows.indexOf(field.selectedOptions[0]))
 }
 function choose(i){
 const o=rows[i];if(!o)return
 const changed=field.selectedIndex!==o.index
 close(true)
 if(!changed)return
 field.selectedIndex=o.index
 field.dispatchEvent(new Event('input',{bubbles:true}))
 field.dispatchEvent(new Event('change',{bubbles:true}))
 }
 search.oninput=draw
 list.onclick=e=>{const el=e.target.closest('[role=option]');if(el)choose(+el.dataset.index)}
 box.onkeydown=e=>{
 if(e.key==='Tab'){close(true);return}
 if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);return}
 if(['Enter','ArrowDown','ArrowUp','Home','End','PageUp','PageDown'].includes(e.key)||!searchable&&e.key===' '){
 if(searchable&&['Home','End'].includes(e.key)&&search.value)return
 e.preventDefault();e.stopPropagation()
 if(e.key==='Enter'||e.key===' ')choose(index)
 else highlight(({ArrowDown:index+1,ArrowUp:index-1,Home:0,End:rows.length-1,PageDown:index+5,PageUp:index-5})[e.key])
 }else if(!searchable&&e.key.length===1)highlight(rows.findIndex(o=>o.label.toLowerCase().startsWith(e.key.toLowerCase())))
 }
 box.showPopover()
 if(searchable)search.value=letter
 draw();if(!current)return
 focus.focus({preventScroll:true})
 current.reposition=place
 }
 document.addEventListener('pointerdown',e=>{
 if(current&&!current.box.contains(e.target)&&current.field!==e.target)close()
 },true)
 document.addEventListener('mousedown',e=>{if(isSelect(e.target)&&e.button===0)e.preventDefault()},true)
 document.addEventListener('click',e=>{if(isSelect(e.target)){e.preventDefault();open(e.target)}},true)
 document.addEventListener('keydown',e=>{
 if(!isSelect(e.target)||e.ctrlKey||e.metaKey)return
 if([' ','Enter','ArrowDown','ArrowUp','F4'].includes(e.key)){e.preventDefault();open(e.target)}
 else if(e.key.length===1&&e.target.options.length>=9){e.preventDefault();open(e.target,e.key)}
 },true)
 document.addEventListener('close',e=>{if(current&&!e.target.open&&e.target.contains(current.field))close()},true)
 document.addEventListener('scroll',e=>{if(current&&!current.box.contains(e.target))current.reposition?.()},true)
 for(const obj of [window,window.visualViewport])obj?.addEventListener('resize',()=>current?.reposition?.())
 new MutationObserver(()=>{if(current&&!current.field.isConnected)close()}).observe(document.body,{subtree:true,childList:true})
})()

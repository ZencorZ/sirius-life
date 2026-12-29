const materials=(()=>{
 paths[47]='M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2'
 paths[48]='M4 3h11l5 5v13H4zM14 3v6h6M8 13h8M8 17h5'
 paths[49]='M3 4h18v16H3zM3 17l6-7 5 6 3-3 4 4M16 8h1'
 Object.assign(colors,{47:'#14695e',48:'#88612a',49:'#8b568b'})
 const samples=['Маршрут.pdf','Смета.xlsx','Пейзаж.jpg','Эскиз.png']
 const links=p=>p.attachments??=new Map()
 function attach(p,id){
 if(!links(p).has(id))links(p).set(id,new Set())
 }
 function seed(i,category,title,body,task){
 const r=identify([category,title,body]);library.push(r);attach(projects[i],r.uid)
 const e=tasksHub.group(i).find(e=>e[2]===task)
 if(e)links(projects[i]).get(r.uid).add(e.uid)
 }
 seed(0,'Документы','План кухни','Размеры · 3,2 × 4 м')
 seed(0,'Заметки','Палитра','Шалфей и дуб')
 seed(1,'Ссылки','Маршрут · Чуйский тракт','https://maps.example/chuysky','Скачать карту')
 seed(1,'Заметки','Список вещей','Дождевик, треккинговая обувь')
 function pool(){
 const list=[]
 const add=(r,n,title,body,type,glyph,open)=>{
 if(visible(n))list.push({id:identify(r).uid,title,body,type,glyph,open,source:names[n]})
 }
 library.forEach((r,i)=>add(r,20,r[1],r[2],r.fileType||r[0],r.fileType==='Фото'?49:r[0]==='Ссылки'?47:r[0]==='Документы'?48:34,()=>openMaterial(i)))
 entries.forEach((r,i)=>{if(r[0]===34)add(r,34,r[2],format(r.day||today),'Заметка',34,()=>readEntry(i))})
 collections.data[41].forEach((r,i)=>add(r,41,r[1],format(r[2]),r[0],41,()=>collections.edit(41,i)))
 return list
 }
 const linked=p=>pool().filter(x=>links(p).has(x.id))
 const short=x=>x.length>85?x.slice(0,82)+'…':x
 function catalog(form,projectRef,taskId){
 const standalone=form.id==='resourceForm'
 const box=document.createElement(standalone?'div':'details')
 box.className='attachmentPicker'
 const selected=new Set()
 const items=pool()
 const group=x=>x.glyph===47?'Ссылки':x.glyph===49?'Фото':[41,48].includes(x.glyph)?'Документы':'Заметки'
 const filters=['Все',...new Set(items.map(group))]
 box.innerHTML=`${standalone?'':'<summary>＋ Прикрепить материалы <span></span></summary>'}
 <label class="lookupMaterial">${icon(23)}<input type="search" placeholder="Поиск по названию" aria-label="Поиск по названию"></label>
 <div class="catalogFilters">${filters.map((s,i)=>`<button type="button" aria-pressed="${!i}">${s}</button>`).join('')}</div>
 <div class="catalogList" role="group" aria-label="Материалы"></div>`
 if(standalone)form.prepend(box)
 else form.querySelector('.primary').before(box)
 const search=box.querySelector('input'),list=box.querySelector('.catalogList'),tabs=box.querySelectorAll('.catalogFilters button')
 let filter=0
 function sync(){
 const n=selected.size
 if(standalone){
 const b=form.querySelector('.primary')
 b.disabled=!n;b.textContent=n?'Прикрепить · '+n:'Прикрепить'
 }else box.querySelector('summary span').textContent=n?'· '+n:''
 }
 function draw(){
 const p=projectRef(),task=taskId(),q=search.value.toLowerCase().trim()
 box.hidden=!standalone&&form.id!=='projectForm'&&!p
 const rows=items.filter(x=>(!filter||group(x)===filters[filter])&&decode(x.title).toLowerCase().replaceAll('ё','е').includes(q.replaceAll('ё','е').replace(/([а-я]{4,})й$/,'$1')))
 list.innerHTML=rows.map(x=>{
 const assigned=p&&links(p).get(x.id)
 const locked=assigned&&(Array.isArray(task)?task.every(id=>assigned.has(id)):!task||assigned.has(task))
 if(locked)selected.delete(x.id)
 const tag=locked?'Прикреплено':assigned?'В проекте':x.type
 return `<button type="button" data-material="${x.id}" aria-pressed="${!!locked||selected.has(x.id)}" ${locked?'disabled':''}>
 ${badge(x.glyph)}<span><b>${x.title}</b><small>${x.source} · ${tag}</small></span><i>${icon(16)}</i></button>`
 }).join('')||`<p>${items.length?'Ничего не найдено':'Нет доступных материалов'}</p>${items.length?'<button type="button" class="link">Сбросить фильтры</button>':''}`
 list.scrollTop=0;sync()
 }
 function choose(i){
 filter=i;tabs.forEach((el,j)=>el.setAttribute('aria-pressed',i===j));draw()
 }
 tabs.forEach((el,i)=>el.onclick=()=>choose(i))
 search.oninput=draw
 search.onkeydown=e=>{if(e.key==='Enter')e.preventDefault()}
 list.onclick=ev=>{
 const b=ev.target.closest('button')
 if(!b||b.disabled)return
 if(!b.dataset.material){search.value='';choose(0);return}
 const id=+b.dataset.material
 if(selected.has(id))selected.delete(id);else selected.add(id)
 b.setAttribute('aria-pressed',selected.has(id));sync()
 }
 form.refreshCatalog=()=>{draw();sync()}
 if(form.elements.linkedProject)form.elements.linkedProject.onchange=()=>{selected.clear();draw()}
 form.commitMaterials=(target,task)=>{
 if(!target)return
 selected.forEach(id=>{attach(target,id);for(const uid of Array.isArray(task)?task:task?[task]:[])links(target).get(id).add(uid)})
 }
 draw()
}
function taskPicker(f,e){
 if(visible(19)&&f.elements.linkedProject)catalog(f,()=>projects[+f.elements.linkedProject.value],()=>e?.uid||-1)
}

 function card(i){
 const p=projects[i],rows=linked(p)
 return `<section class="shelf"><div class="row"><h2>Материалы <small>${rows.length}</small></h2></div>
 <button class="addResource" onclick="materials.add(${i})">${icon(14)} Добавить материал</button>
 ${rows.map(x=>{
 const tasks=tasksHub.group(i).filter(e=>links(p).get(x.id).has(e.uid))
 return `<button class="item resource" onclick="materials.open(${i},${x.id})">${badge(x.glyph)}<span><small>${x.type}</small><b>${x.title}</b><small>${short(x.body)}</small>${tasks.length?'<em>'+tasks.map(e=>e[2]).join(' · ')+'</em>':''}</span>›</button>`
 }).join('')||'<small>Здесь можно собрать ссылки, заметки и документы проекта.</small>'}</section>`
 }
 function taskChoices(tasks,ids=new Set()){
 if(!tasks.length)return ''
 return `<details class="taskChoices"><summary>${icon(2)}<span>Привязать к задачам<small aria-live="polite"></small></span></summary>
 ${tasks.length>4?'<input type="search" placeholder="Найти задачу" aria-label="Найти задачу">':''}
 <div class="choiceRows">${tasks.map(e=>`<label><input type="checkbox" name="task" value="${e.uid}" ${ids.has(e.uid)?'checked':''}><span>${e[2]}<small>${e[3]?'Готово':'В плане'} · ${format(e.day||today)}</small></span></label>`).join('')}<small hidden>Ничего не найдено</small></div>
 <button type="button" class="link">Снять все</button></details>`
 }
 function setupTasks(f){
 const box=f.querySelector('.taskChoices')
 f.taskIds=()=>[...f.querySelectorAll('[name=task]:checked')].map(c=>+c.value)
 if(!box)return
 const clear=box.querySelector('button'),find=box.querySelector('[type=search]')
 function update(){
 const n=f.taskIds().length
 box.querySelector('summary small').textContent=n?'Выбрано · '+n:'Только к проекту'
 clear.disabled=!n
 f.refreshCatalog?.()
 }
 if(find){
 find.onkeydown=e=>{if(e.key==='Enter')e.preventDefault()}
 find.oninput=()=>{
 let count=0
 for(const row of box.querySelectorAll('label')){
 row.hidden=!row.querySelector('span').firstChild.textContent.toLowerCase().includes(find.value.trim().toLowerCase())
 if(!row.hidden)count++
 }
 box.querySelector('.choiceRows > small').hidden=!!count
 }
 }
 box.onchange=update
 clear.onclick=()=>{box.querySelectorAll(':checked').forEach(c=>c.checked=false);update()}
 update()
 }
 function add(i,mode=0){
 const p=projects[i],tasks=tasksHub.group(i)
 const types=['Из записей','Ссылка','Заметка','Файл / фото']
 const controls=[
 '',
 '<label>Адрес<input type="url" name="body" required placeholder="https://example.org" pattern="https?://.+" maxlength="500"></label>',
 '<label>Текст<textarea name="body" required rows="3" maxlength="1200"></textarea></label>',
 `<label>Выберите пример<select name="body">${samples.map(s=>'<option>'+s+'</option>').join('')}</select></label><small>Демо · только имя и тип. Файлы устройства не читаются.</small>`]
 modal('Добавить материал',`<div class="resourceTypes">${types.map((s,k)=>`<button aria-pressed="${mode===k}" onclick="materials.add(${i},${k})" ${k&&!visible(20)?'disabled':''}>${icon([20,47,34,49][k])}${s}</button>`).join('')}</div>
 <form id="resourceForm">${mode?'<label>Название<input name="title" maxlength="80" required></label>':''}${controls[mode]}
 ${taskChoices(tasks)}
 <small>${!visible(20)?'Для новых материалов включите базу знаний.':mode?'Оригинал сохранится в базе знаний.':'Оригинал останется в своём разделе.'}</small><p role="alert"></p><button class="primary">Прикрепить</button></form>`)
 const f=$('#resourceForm')
 setupTasks(f)
 if(!mode){
 f.querySelector(':scope > small')?.remove()
 const footer=document.createElement('div')
 footer.className='catalogFooter'
 footer.innerHTML='<button type="button" class="link" onclick="dialog.close()">Отмена</button>'
 footer.append(f.querySelector('.primary'));f.append(footer)
 catalog(f,()=>p,()=>f.taskIds())
 f.onsubmit=ev=>{ev.preventDefault();f.commitMaterials(p,f.taskIds());dialog.close();render()}
 return
 }
 if(mode===3){const fill=()=>f.elements.title.value=f.elements.body.value;fill();f.elements.body.onchange=fill}
 f.onsubmit=ev=>{
 ev.preventDefault()
 const data=new FormData(f)
 let id
 if(mode){
 const title=escapeText(data.get('title').trim()),body=escapeText(data.get('body').trim())
 if(!title||!body)return
 const type=['','Ссылки','Заметки','Документы'][mode]
 const r=library.find(a=>a[0]===type&&a[2]===body&&(mode!==2||a[1]===title))||identify([type,title,body])
 if(!library.includes(r)){if(mode===3)r.fileType=/jpg|png/i.test(body)?'Фото':'Файл';library.push(r)}
 id=r.uid
 }
 attach(p,id)
 for(const uid of f.taskIds())links(p).get(id).add(uid)
 dialog.close();render()
 }
 }
 function open(i,id){
 const p=projects[i],x=linked(p).find(x=>x.id===id),tasks=tasksHub.group(i),ids=links(p).get(id)
 modal(x.title,`<div class="resourceView"><small>${x.type} · ${p[0]}</small><p>${x.body}</p><button class="link" id="original">Открыть оригинал →</button>
 ${tasks.length?`<form id="resourceTasks">${taskChoices(tasks,ids)}<button class="primary">Сохранить связи</button></form>`:''}</div>`)
 $('#original').onclick=()=>{dialog.close();x.open()}
 if(tasks.length)setupTasks($('#resourceTasks'))
 if(tasks.length)$('#resourceTasks').onsubmit=ev=>{ev.preventDefault();links(p).set(id,new Set([...ev.target.querySelectorAll(':checked')].map(c=>+c.value)));dialog.close();render()}
 removeAction('Отвязать от проекта и его задач, сохранив оригинал',()=>links(p).delete(id))
 }
 function task(e){
 const p=projects[e.project]
 if(!p||!visible(19))return ''
 return linked(p).filter(x=>links(p).get(x.id).has(e.uid)).map(x=>`<button class="item resource" onclick="materials.open(${e.project},${x.id})">${badge(x.glyph)}<span>${x.title}<small>Материал проекта</small></span>›</button>`).join('')
 }
 function unlink(e){for(const p of projects)for(const ids of links(p).values())ids.delete(e.uid)}
 return {attach,card,task,catalog,taskPicker,add,open,unlink}
})()

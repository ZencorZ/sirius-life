// Dialog actions use original objects, never indices retained across renders.
function removeAction(name,run){
 const b=document.createElement('button')
 b.type='button';b.className='removeRecord';b.innerHTML=icon(44)+name
 b.onclick=()=>{if(confirm(name+'? Связанные представления обновятся.')){dialog.close();run();render()}}
 dialog.append(b)
}
function editSimple(e){
 const b=document.createElement('button')
 b.textContent='Изменить запись';b.className='link'
 b.onclick=()=>{
 modal('Изменить запись',`<form id="simpleEdit"><textarea required maxlength="250">${e[2]}</textarea><label>Дата<input type="date" required value="${e.day||today}"></label><label>Время<input type="time" required value="${e[1]}"></label><button class="primary">Сохранить</button></form>`)
 if(e.scheduled)recurrence.setup($('#simpleEdit'),e.series?.rule)
 $('#simpleEdit').onsubmit=ev=>{ev.preventDefault();const [t,d,h]=ev.target.elements;if(!t.value.trim())return;e[2]=escapeText(t.value.trim());if(e.scheduled)e.series=ev.target.series;e.day=e.series?.first||d.value;e[1]=h.value;dialog.close();render()}
 }
 dialog.append(b)
}
function forgetEntry(e){
 const d=e.day||today
 entries.splice(entries.indexOf(e),1)
 if(e[0]===3&&!entries.some(a=>a[0]===3&&(a.day||today)===d))feelings.mood.delete(d)
 people.book.forEach(p=>{if(p.links)p.links=p.links.filter(x=>x!==e)})
}
const notebook=(()=>{
 let current=null,expanded=false,query='',stamp='',tone=''
 function rows(){
 let prev='',html=''
 const when=e=>(e.day||today)+e[1]
 const sorted=dayEntries().sort((a,b)=>when(b).localeCompare(when(a))||b.uid-a.uid)
 for(const e of sorted){
 const d=e.day||today,m=d.slice(0,7)
 if(stamp&&stamp!==d||tone&&tone!==String(feelings.mood.get(d)??'none')||!e.slice(2).join(' ').toLowerCase().includes(query.toLowerCase()))continue
 if(prev!==m){prev=m;html+='<h3>'+new Date(m+'-01T12:00').toLocaleString('ru',{month:'long',year:'numeric'})+'</h3>'}
 html+=`<button class="journalEntry" aria-current="${current===e.uid}" data-tone="${feelings.mood.get(d)}" onclick="notebook.open(this,${entries.indexOf(e)})"><small>${format(d)} · ${e[1]}</small>${feelings.label(d)}<b>${e[2]}</b>${e[3]?'<span>'+e[3]+'</span>':''}</button>`
 }
 return html||'<p>Записей не найдено. Попробуйте сбросить фильтры.</p>'
 }
 function dayEntries(){return active().filter(e=>e[0]===3)}
 function show(){
 return section('Все записи',`<form class="journalFilters" data-open="${expanded}" onsubmit="return false" oninput="notebook.filter(this)"><label class="findNote">${icon(23)}<input type="search" aria-label="Поиск по дневнику" placeholder="Найти в дневнике" value="${escapeText(query).replaceAll('"','&quot;')}"></label><button type="button" id="filterToggle" aria-expanded="${expanded}" onclick="notebook.toggle(this)">${icon(12)}<span>${stamp||tone?"Выбрано":"Фильтры"}</span></button><input aria-label="Дата" type="date" value="${stamp}"><select aria-label="Настроение"><option value="">Все настроения</option>${feelings.labels.map((s,i)=>`<option value="${i}" ${tone===String(i)?'selected':''}>${s}</option>`).join('')}<option value="none" ${tone==='none'?'selected':''}>Без отметки</option></select><button class="filterClear" type="button" onclick="notebook.reset()">${icon(38)}Сбросить</button></form><div id="journalRows">${rows()}</div>`)
 }
 return {show,open(button,k){
 current=entries[k].uid
 document.querySelector('#journalRows [aria-current=true]')?.setAttribute('aria-current','false')
 button.setAttribute('aria-current','true')
 readEntry(k)
 },toggle(b){expanded=!expanded;b.form.dataset.open=expanded;b.setAttribute('aria-expanded',expanded)},reset(){query=stamp=tone='';expanded=false;render()},filter(f){[query,stamp,tone]=[...f.querySelectorAll('input,select')].map(x=>x.value);$('#filterToggle span').textContent=stamp||tone?'Выбрано':'Фильтры';$('#journalRows').innerHTML=rows()}}
})()
const recaps=(()=>{
 const saved=new Map()
 function context(){
 const [range,start,end]=reviewDates(),key=[period,start,end].join('/')
 const src=active().filter(e=>{const d=e.day||today;return d>=start&&d<=end&&!e.scheduled&&!e.plan&&([3,4,5,6,7,10,11].includes(e[0])||e[0]===2&&e[3]&&!e.scheduled)})
 const add=(n,r,d,t,title,detail)=>{if(visible(n)&&d>=start&&d<=end)src.push(Object.assign([n,t,title,detail],{uid:identify(r).uid,day:d}))}
 for(const r of money.log)if(!src.some(e=>e.payment===r))add(4,r,'2026-06-'+String(r[0]).padStart(2,'0'),'',r[5],r[2])
 for(const r of food.rows)add(22,r,r.day,'',r.f[0],r.g)
 for(const r of collections.data[40])if(!src.some(e=>e.measureRef===r))add(40,r,r[2],'',r[0],r[1])
 for(const [d,r,startDay] of shifts.facts())add(18,r,d,r.end,'Подтверждённая смена',[startDay,r.begin,r.lunch,r.pause])
 src.sort((a,b)=>((b.day||today)+b[1]).localeCompare((a.day||today)+a[1])||b.uid-a.uid)
 const signature=JSON.stringify(src.map(e=>[e.uid,e.day,e.slice(),e[0]===3?feelings.mood.get(e.day||today):null]))
 return {key,src,range,signature}
 }
 function banner(){
 const {key,src,range,signature}=context(),v=saved.get(key),ok=v&&v.signature===signature,e=src[0]
 return `<div class="hero recap">${art}<div><b>${range}</b><h2>${ok?v.title:e?e[2]:'За этот период нет записей'}</h2>
 ${ok?'<p>'+v.body+'</p><small>Итог подтверждён · ChatGPT, демо · '+v.ids.join(', ')+'</small>':e?`<small>Последнее событие · ${format(e.day||today)}${e[1]?' · '+e[1]:''}</small>`:''}
 ${v&&!ok?'<small>Записи изменились. Обновите итог.</small>':''}
 ${e?`<button onclick="recaps.edit()">${v?'Обновить итог':'Предложить итог'} · демо</button>`:''}</div></div>`
 }
 function edit(){
 const {key,src,signature}=context(),old=saved.get(key),v=old?.signature===signature?old:null
 const items=(period?[src[0],...src.slice(1).filter(e=>e.day!==src[0].day)]:src).slice(0,2),ids=items.map(e=>'#'+e.uid)
 modal('Итог · '+['неделя','месяц','год'][period],`<form id="recapEdit"><small>Внешний ChatGPT · локальный пример без отправки данных. Проверьте текст перед сохранением.</small><label>Заголовок<input required maxlength="65" value="${(v?.title||['События недели','Моменты месяца','Год в воспоминаниях'][period]).replaceAll('"','&quot;')}"></label><label>Текст<textarea required maxlength="280" rows="4">${v?.body||items.map(e=>format(e.day||today)+' — '+e[2]+'.').join(' ').slice(0,280)}</textarea></label>${items.length===1?'<small>Только одна запись. Для сравнения данных мало.</small>':''}${items.map(e=>'<p>#'+e.uid+' · '+e[2]+'</p>').join('')}<button class="primary">Подтвердить итог</button></form>`)
 $('#recapEdit').onsubmit=ev=>{ev.preventDefault();const [title,body]=[...ev.target.elements].slice(0,2).map(x=>escapeText(x.value.trim()));if(title&&body){saved.set(key,{signature,title,body,ids});dialog.close();render()}}
 if(old)removeAction('Удалить итог',()=>saved.delete(key))
 }
 return {banner,edit}
})()
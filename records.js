const tasksHub=(()=>{
 const store=new Map()
 // Everyday errands stay in the task list. A user can pin them to the calendar.
 for(const e of entries)if(e[0]===2&&!e.day)e.onCalendar=false
 let scope=-1
 function register(e,work=false){
 identify(e);if(!store.has(e.uid)){e.workTask=work;store.set(e.uid,e)}
 return e
 }
 const all=()=>{entries.filter(e=>e[0]===2).forEach(e=>register(e));jobs.forEach(e=>register(e,true));return [...store.values()]}
 const personal=()=>all().filter(e=>!e.workTask).sort((a,b)=>(a.day||today).localeCompare(b.day||today)||a[1].localeCompare(b[1]))
 const group=i=>personal().filter(e=>e.project===i)
 const flags=i=>group(i).map(e=>!!e[3])
 all()
 Object.assign(entries.find(e=>e[2]==='Обсудить маршрут поездки'),{project:1,onCalendar:true})
 projects.forEach((p,i)=>p[4].splice(0).forEach((t,k)=>{
 const e=[2,'12:00',t,!k]
 e.project=i
 addDay(['2026-06-12','2026-06-25','2026-06-28'][k],[e])
 register(e)
 }))
 function fields(p=-1,g=-1,show=true){
 const pick=(title,name,options,v)=>`<label>${title}<select name="${name}"><option value="-1">Без привязки</option>${options.map((t,i)=>`<option value="${i}" ${i===v?'selected':''}>${t}</option>`).join('')}</select></label>`
 return `<label class="item"><input type="checkbox" name="onCalendar" ${show?'checked':''}>Показывать в календаре</label>`+(visible(19)?pick('Проект','linkedProject',projects.map(p=>p[0]),p):'')+(visible(8)?pick('Личная цель','linkedGoal',['Поход по Алтаю','Прочитать 20 книг'],g):'')
 }
 function bind(e,f){
 register(e)
 if(f.onCalendar)e.onCalendar=f.onCalendar.checked
 if(f.linkedProject){if(e.project!=null&&e.project!==+f.linkedProject.value)materials.unlink(e);e.project=+f.linkedProject.value}
 f.commitMaterials?.(projects[e.project],e.uid)
 if(f.linkedGoal)e.goal=+f.linkedGoal.value
 }
 function edit(id){
 const e=store.get(id)
 if(e.workTask)return editJob(jobs.indexOf(e))
 modal(e[2],`<form id="taskEdit"><label>Дата<input type="date" required value="${e.day||today}"></label>${fields(e.project,e.goal,e.onCalendar!==false)}
 <label class="item"><input type="checkbox" name="completed" ${e[3]?'checked':''}>Выполнено</label><button class="primary">Сохранить</button></form>`)
 recurrence.setup($('#taskEdit'),e.series?.rule)
 materials.taskPicker($('#taskEdit'),e)
 dialog.insertAdjacentHTML('beforeend',materials.task(e))
 removeAction('Удалить задачу',()=>{materials.unlink(e);store.delete(e.uid);if(entries.includes(e))forgetEntry(e)})
 $('#taskEdit').onsubmit=ev=>{ev.preventDefault();const f=ev.target;e.series=f.series;e.day=f.series.first;e[3]=f.elements.completed.checked;bind(e,f);dialog.close();render()}
 }
 function rows(a){return a.map(e=>`<div class="taskLine" data-task="${e.uid}">${row(e)}<button class="taskMeta" onclick="tasksHub.edit(${e.uid})" aria-label="Дата и связи задачи">${format(e.day||today)}${visible(19)&&projects[e.project]?' · '+projects[e.project][0]:''} ›</button></div>`).join('')||'<p>Нет задач</p>'}
 function show(){
 if(!visible(19)&&scope>=0)scope=-1
 const a=personal().filter(e=>scope<0||e.project===scope)
 return '<div class="pair">'+section('Личные задачи',(visible(19)?tabs(['Все',...projects.map(p=>p[0])],scope+1,'tasksHub.choose'):'')+'<small>Нажмите дату, чтобы изменить проект или цель.</small>'+rows(a),visible(34)?link('Заметки',34):'')+(visible(18)?section('Рабочие задачи',share?all().filter(e=>e.workTask&&e[2]===18).map(jobRow).join(''):'Задачи доступны в рабочем пространстве',link('Работа',18)):'')+'</div>'
 }
 const linked=i=>personal().filter(e=>e.goal===i||i===0&&e.project===1)
 function newWork(){
 modal('Рабочая задача','<form id="newWork"><label>Задача<input required maxlength="100"></label><label>Проект<input required maxlength="60"></label><label>Срок в июне 2026<input type="date" min="2026-06-01" max="2026-06-30" value="'+today+'" required></label><button class="primary">Создать</button></form>')
 recurrence.setup($('#newWork'))
 $('#newWork').onsubmit=ev=>{
 ev.preventDefault()
 const [title,name,d]=ev.target.elements
 if(!title.value.trim()||!name.value.trim())return
 const series=ev.target.series
 if(series.first>d.max){$('#newWork .recurrence small').textContent='Первая задача должна попадать в июнь 2026 года.';return}
 const j=register([escapeText(title.value.trim()),escapeText(name.value.trim()),+series.first.slice(-2),0,false,'',['18 июня · Создана задача']],true)
 j.series=series;jobs.push(j)
 dialog.close();setView(0)
 }
 }
 return {drop:e=>store.delete(e.uid),newWork,register,all,edit,rows,show,group,flags,linked,fields,bind,choose:k=>{scope=k-1;render()},reset:()=>scope=-1}
})()

const feelings=(()=>{
 const labels=['Тяжело','Грустно','Ровно','Хорошо','Отлично']
 const mood=new Map([[today,3],['2026-06-17',2],['2026-06-13',4]])
 const face=i=>`<svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="14" cy="14" r="12"/><path d="M10 10v2m8-2v2M8 18Q14 ${10+4*i} 20 18"/></svg>`
 function label(d){const i=mood.get(d);return visible(3)?`<div class="feeling" data-tone="${i}">${i==null?'Настроение · нет данных':face(i)+' '+labels[i]}</div>`:''}
 function fields(d){
 return `<fieldset id="feel"><legend>Настроение дня</legend>${labels.map((t,i)=>`<label><input type="radio" name="mood" value="${i}" ${mood.get(d)===i?'checked':''}>${face(i)}${t}</label>`).join('')}<label><input type="radio" name="mood" value="">Без отметки</label></fieldset>`
 }
 function save(d){const b=$('#feel input:checked');if(b&&b.value)mood.set(d,+b.value);else mood.delete(d)}
 function edit(k){
 const e=entries[k],d=e.day||today
 modal(format(d),`<form id="editNote"><small>${e[1]}</small>${e[3]?`<label>Название<input name="heading" required maxlength="250" value="${e[2]}"></label>`:''}<label>Запись<textarea rows="4" required maxlength="1000">${e[3]||e[2]}</textarea></label>${fields(d)}<button class="primary">Сохранить</button></form>`)
 dialog.insertAdjacentHTML('beforeend',`<button class="link" onclick="dialog.close();go(1,'${d}')">Открыть день →</button>`)
 removeAction('Удалить запись',()=>forgetEntry(e))
 $('#editNote').onsubmit=ev=>{ev.preventDefault();let t=ev.target.querySelector('textarea').value.trim();if(!t)return;if(e[3]){const title=ev.target.elements.heading.value.trim();if(!title)return;e[2]=escapeText(title)}e[e[3]?3:2]=escapeText(t);save(d);dialog.close();render()}
 }
 return {labels,mood,label,fields,save,edit}
})()

const sources=(()=>{
 const apps=[['Health Connect · Android',11,0,1,2,3],['Apple Health',11,0,1,2,3],['Hevy',5,2],['Garmin',5,0,1,2,3],['Fitbit',6,0,1,3],['Samsung Health',11,0,1,2,3]]
 const kinds=['Шаги','Сон','Тренировки','Пульс'],access=apps.map(()=>[]),order=apps.map((_,i)=>i)
 function show(){
 return section('Интеграции приложений и устройств','<p>Концепт · возможные источники данных с телефона и часов. Совместимость не подтверждена. Все действия имитируются локально.</p><small>При совпадении записей за один интервал используем первый разрешённый источник сверху. Совпадающие шаги не складываем.</small>')+
 '<div class="pair devices">'+order.map(i=>section(apps[i][0],`<div class="feeling">${badge(apps[i][1])}${access[i].length?'Подключено · демо':'Нет доступа'}</div><p>${(access[i].length?access[i]:apps[i].slice(2)).map(k=>kinds[k]).join(' · ')}</p><small>Последняя синхронизация · ${access[i].length?'18 июня, 09:15 (пример)':'нет данных'}</small><button class="link" onclick="sources.edit(${i})">${access[i].length?'Управлять доступом':'Настроить доступ'} →</button>${access[i].length&&order[0]!==i?`<button class="link" onclick="sources.first(${i})">Сделать основным</button>`:''}`)).join('')+'</div>'
 }
 function edit(i){
 modal(apps[i][0],'<p>Разрешить чтение · демо без передачи данных</p>'+apps[i].slice(2).map(k=>`<label class="item"><input type="checkbox" value="${k}" ${access[i].includes(k)?'checked':''}>${kinds[k]}</label>`).join('')+`<button class="primary" onclick="sources.save(${i})">Применить</button>${access[i].length?`<button class="link" onclick="sources.save(${i},true)">Отозвать доступ</button>`:''}`)
 }
 return {show,edit,first:i=>{order.splice(order.indexOf(i),1);order.unshift(i);render()},save:(i,clear)=>{access[i]=clear?[]:[...dialog.querySelectorAll('input:checked')].map(x=>+x.value);dialog.close();render()}}
})()

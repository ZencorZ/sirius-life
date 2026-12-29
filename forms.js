function projectForm(i=-1){
 const p=projects[i]
 modal(p?'Изменить проект':'Новый проект',`<form id="projectForm">
 <label>Название<input maxlength="60" required placeholder="Например, мастерская" value="${p?.[0]||''}"></label>
 <div class="formPair"><label>Срок<input type="date" required value="${p?.date||''}"></label><label>Бюджет, ₽<input type="number" min="1" placeholder="Если нужен" value="${p?.[2]||''}"></label></div>
 <button class="primary">${p?'Сохранить':'Создать проект'}</button></form>`)
 materials.catalog($('#projectForm'),()=>p,()=>0)
 $('#projectForm').onsubmit=ev=>{
 ev.preventDefault()
 const [name,d,b]=ev.target.elements
 if(!name.value.trim())return
 const item=Object.assign([escapeText(name.value.trim()),format(d.value),+b.value,p?.[3]||[],[]],{date:d.value})
 if(p)Object.assign(p,item);else project=projects.push(item)-1
 ev.target.commitMaterials(p||item)
 dialog.close();render()
 }
 if(p)removeAction('Удалить проект и оставить задачи в общем списке',()=>{
 tasksHub.all().forEach(e=>{if(e.project===i)e.project=-1;else if(e.project>i)e.project--})
 projects.splice(i,1);project=0;tasksHub.reset()
 })
}
const recurrence=(()=>{
 function setup(f,rule={}){
 const date=f.querySelector('input[type=date]')
 const box=document.createElement('div')
 box.className='recurrence'
 box.innerHTML=`<label>Повторение<select name="freq"><option value="">Не повторять</option><option value="daily">Ежедневно</option><option value="weekly">Еженедельно</option><option value="monthly">Ежемесячно</option></select></label>
 <div class="shiftDays">${['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map((s,k)=>`<label>${s}<input type="checkbox" name="dow" value="${(k+1)%7}"></label>`).join('')}</div>
 <label>Число месяца<input name="dom" type="number" min="1" max="31" required></label>
 <label>Окончание<select name="ending"><option value="">Без окончания</option><option value="until">До даты включительно</option><option value="times">Количество повторений</option></select></label>
 <label>Последняя дата<input name="until" type="date" required></label>
 <label>Всего, включая первый раз<input name="times" type="number" min="1" required value="5"></label>
 <small aria-live="polite"></small>`
 f.querySelector('.primary').before(box)
 const a=f.elements
 for(const key of ['freq','dom','ending','until','times'])if(rule[key])a[key].value=rule[key]
 function defaults(){
 if(!date.value)return
 a.dom.value=rule.dom||+date.value.slice(-2)
 for(const c of a.dow)c.checked=rule.dow?.length?rule.dow.includes(c.value):+c.value===new Date(date.value).getUTCDay()
 }
 defaults()
 let adjusted=false
 function update(ev){
 if(['dom','dow'].includes(ev?.target.name))adjusted=true
 if(ev?.target===date&&!adjusted)defaults()
 const freq=a.freq.value
 const toggle=(el,show)=>{el.disabled=!show;el.parentElement.hidden=!show}
 box.querySelector('.shiftDays').hidden=freq!=='weekly'
 for(const c of a.dow)c.disabled=freq!=='weekly'
 toggle(a.dom,freq==='monthly');toggle(a.ending,!!freq)
 for(const k of ['until','times'])toggle(a[k],freq&&a.ending.value===k)
 a.until.min=date.value
 const data=new FormData(f),dow=data.getAll('dow'),dates=[]
 const n=Math.min(3,+(data.get('times')||3))
 for(let j=0;date.value&&j<130&&dates.length<n;j++){
 const dt=new Date(Date.parse(date.value)+j*86400000),d=dt.toISOString().slice(0,10)
 if(data.get('until')&&d>data.get('until'))break
 if(freq==='weekly'&&!dow.includes(String(dt.getUTCDay())))continue
 if(freq==='monthly'&&dt.getUTCDate()!==Math.min(+a.dom.value,new Date(Date.UTC(dt.getUTCFullYear(),dt.getUTCMonth()+1,0)).getUTCDate()))continue
 dates.push(d)
 if(!freq)break
 }
 const msg=dates.length?'':'Выберите дни и проверьте срок.'
 a.freq.setCustomValidity(msg)
 box.querySelector('small').textContent=msg||(freq?'Ближайшие даты · '+dates.map(d=>format(d).split(' ').slice(0,2).join(' ')).join(', ')+'.':'')
 f.series={start:date.value,first:dates[0],rule:{freq,dow,dom:a.dom.disabled?'':a.dom.value,ending:a.ending.value,until:a.until.value,times:a.times.value},label:freq?a.freq.selectedOptions[0].text:''}
 }
 f.addEventListener('input',update);update()
 }
 // Evaluate one date without materialising an unlimited series.
 function occurs(series,d){
 const {first,rule:r}=series
 if(!first||d<first||r.ending==='until'&&r.freq&&d>r.until)return false
 if(!r.freq)return d===first
 const dt=new Date(d),days=(Date.parse(d)-Date.parse(first))/86400000
 let index=days
 if(r.freq==='weekly'){
 if(!r.dow.includes(String(dt.getUTCDay())))return false
 index=Math.floor(days/7)*r.dow.length
 for(let k=1;k<=days%7;k++)if(r.dow.includes(String((dt.getUTCDay()-k+7)%7)))index++
 }
 if(r.freq==='monthly'){
 const y=dt.getUTCFullYear(),m=dt.getUTCMonth()
 if(dt.getUTCDate()!==Math.min(+r.dom,new Date(Date.UTC(y,m+1,0)).getUTCDate()))return false
 index=(y-Number(first.slice(0,4)))*12+m+1-Number(first.slice(5,7))
 }
 return r.ending!=='times'||index<+r.times
 }
 function describe(s){
 const r=s.rule
 const core=r.freq==='weekly'?r.dow.map(i=>['Вс','Пн','Вт','Ср','Чт','Пт','Сб'][i]).join(', '):r.freq==='monthly'?r.dom+' числа каждого месяца':s.label||'Один раз'
 return core+(r.freq&&r.ending==='times'?' · всего '+r.times:r.freq&&r.ending==='until'?' · до '+format(r.until):'')
 }
 return {setup,occurs,describe}
})()
function training(e=null,d=today,t='09:00',name=''){
 const types=['Бег','Ходьба','Велосипед','Плавание','Силовая','Йога','Другое']
 const prev=e?.training||{}
 const optional=(k,label,unit)=>`<label>${label}<input name="${k}" type="number" min="1" placeholder="${unit}"></label>`
 modal(e?'Изменить тренировку':'Записать тренировку',`<form id="training">
 <label>Вид тренировки<select name="sport">${types.map(s=>'<option>'+s+'</option>').join('')}</select></label>
 <label>Название<input name="title" maxlength="90" placeholder="Например, пробежка у реки"></label>
 <div class="formPair"><label>Дата<input name="day" type="date" required max="${today}" value="${d}"></label><label>Начало<input name="start" required type="time" value="${t}"></label>
 <label>Длительность, мин<input name="minutes" type="number" required min="1" max="1440" placeholder="32"></label>
 <label>Дистанция, км<input name="km" type="number" min="0.001" step="0.001" placeholder="4,8"></label>
 ${optional('sets','Подходы','раз')}${optional('reps','Повторов в подходе','раз')}</div>
 <details><summary>Пульс и калории · по желанию</summary><div class="formPair">${optional('pulse','Средний пульс','уд/мин')}${optional('energy','Энергия','ккал')}</div></details>
 <output></output><button class="primary">Сохранить тренировку</button></form>`)
 const f=$('#training'),a=f.elements
 a.title.value=name
 for(const [k,v] of Object.entries(prev))a[k].value=v
 function preview(){
 const i=a.sport.selectedIndex
 a.title.placeholder=['Пробежка у реки','Прогулка в парке','Велозаезд','В бассейне','Тренировка ног','Утренняя йога','Название занятия'][i]
 for(const k of ['km','sets','reps'])a[k].parentElement.hidden=a[k].disabled=k==='km'?i>3:i!==4
 const r=Object.fromEntries(new FormData(f))
 const text=[r.km&&Number(r.km).toLocaleString('ru')+' км',r.minutes&&r.minutes+' мин',r.sets&&'Подходы: '+r.sets,r.reps&&'Повторы: '+r.reps,r.pulse&&r.pulse+' уд/мин',r.energy&&r.energy+' ккал'].filter(Boolean).join(' · ')
 f.querySelector('output').textContent=r.sport+(text?' · '+text:'')
 return {r,text}
 }
 f.oninput=preview;preview()
 f.onsubmit=ev=>{
 ev.preventDefault()
 const {r,text}=preview(),item=e||[5]
 Object.assign(item,{1:r.start,2:escapeText(r.title.trim()||r.sport),3:text,minutes:+r.minutes,training:r,day:r.day})
 if(!e)addDay(r.day,[item])
 dialog.close();go(r.day===today?5:1,r.day)
 }
 if(e)removeAction('Удалить тренировку',()=>forgetEntry(e))
}

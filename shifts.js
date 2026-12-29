// All intervals use local wall-clock minutes on a synthetic calendar.
const shifts=(()=>{
 let plan={from:'2026-01-01',to:'2026-12-31',days:[1,2,3,4,5],begin:'09:00',end:'18:00',lunch:'13:00',pause:60}
 const off=[],actual=new Map()
 let enabled=true
 const day={kind:'День',begin:'08:00',end:'20:00',lunch:'13:00',pause:60}
 const night={kind:'Ночь',begin:'20:00',end:'08:00',lunch:'00:00',pause:60}
 const manual={begin:'06:00',end:'15:00',lunch:'12:00',pause:0}
 const types=['День','Ночь','Отсыпной','Выходной']
 const presets=[[0,0,3,3],[0,1,2,3]]
 const cycle=k=>presets[k].map(i=>({...i===1?night:day,kind:types[i]}))
 Object.assign(plan,{mode:'week',cycle:cycle(0)})
 const min=s=>+s.slice(0,2)*60 + +s.slice(-2)
 const hours=m=>m==null?'нет данных':Math.floor(m/60)+' ч'+(m%60?' '+m%60+' мин':'')
 const plus=(d,k)=>new Date(Date.parse(d)+86400000*k).toISOString().slice(0,10)
 const weekday=d=>new Date(d).getUTCDay()
 const clock=t=>t===1440?'24:00':new Date(t*60000).toISOString().slice(11,16)
 const leaveOn=d=>off.find(x=>x.from<=d&&x.to>=d&&x.kind==='Отпуск')||off.find(x=>x.from<=d&&x.to>=d)
 const working=x=>x&&!types.slice(2).includes(x.kind)
 const span=x=>[min(x.begin),min(x.end)+(x.end<x.begin?1440:0)]
 const dur=x=>span(x)[1]-span(x)[0]-x.pause
 const pauseAt=x=>min(x.lunch)+(x.lunch<x.begin?1440:0)
 const valid=x=>dur(x)>0&&(!x.pause||pauseAt(x)+x.pause<=span(x)[1])
 const sum=parts=>parts.reduce((n,[a,b])=>n+b-a,0)
 function slot(d,p=plan){
 if(p.mode==='free'||d<p.from||d>p.to)return null
 if(p.mode==='week')return p.days.includes(weekday(d))?p:null
 return p.cycle[((Date.parse(d)-Date.parse(p.from))/86400000)%p.cycle.length]
 }
 function shift(d,p=plan){
 const x=slot(d,p)
 return working(x)&&!leaveOn(d)?x:null
 }
 // A civil date can contain the tail of yesterday's shift and today's start.
 function pieces(d,isFact=false,p=plan){
 if(!isFact&&leaveOn(d))return []
 const result=[]
 for(const offset of [-1,0]){
 const origin=plus(d,offset)
 for(const x of isFact?actual.get(origin)||[]:[shift(origin,p)].filter(Boolean)){
 const [a,b]=span(x),l=pauseAt(x)
 for(const [s,e] of x.pause?[[a,l],[l+x.pause,b]]:[[a,b]]){
 const start=Math.max(0,s+offset*1440),end=Math.min(1440,e+offset*1440)
 if(end>start)result.push([start,end,origin,x])
 }
 }
 }
 return result.sort((a,b)=>a[0]-b[0])
 }
 function dayInfo(d){
 const work=pieces(d),facts=pieces(d,true),leave=leaveOn(d)
 const known=plan.mode!=='free'&&(work.length||d>=plan.from&&d<=plan.to)
 return {leave,planned:enabled&&known?sum(work):null,fact:facts.length?sum(facts):null}
 }
 function totals(a,b){
 let p=0,f=0,known=0,confirmed=0,n=0
 for(let d=a;d<=b;d=plus(d,1)){
 const {planned,fact}=dayInfo(d);n++
 if(planned!=null){known++;p+=planned}
 if(fact!=null){confirmed++;f+=fact}
 }
 return {p:known?p:null,f:confirmed?f:null,partial:known>0&&known<n,confirmed}
 }
 function intervals(a,b){
 const rows=[]
 for(let d=a;d<=b;d=plus(d,1))for(const [s,e] of pieces(d,true))
 rows.push([18,2,'Работа · '+format(d),d+'T'+clock(s)+'Z',e-s,d])
 return rows
 }
 function events(d){
 if(!visible(18))return []
 const leave=leaveOn(d)
 if(leave)return [[18,leave.kind,'По графику',()=>enabled?open(d):modal(leave.kind,format(d)),true,'leave']]
 if(!enabled)return []
 const parts=pieces(d)
 return [...new Set(parts.map(r=>r[2]))].map(origin=>{
 const set=parts.filter(r=>r[2]===origin)
 return [18,(origin<d?'Продолжение смены':'Смена')+' до '+clock(set.at(-1)[1])+' · '+hours(sum(set)),clock(set[0][0]),()=>open(d),true,'shift']
 })
 }
 function history(d){
 if(!visible(18))return []
 const parts=pieces(d,true)
 return parts.length?[[18,'Работа · '+hours(sum(parts)),parts.map(([a,b])=>clock(a)+'–'+clock(b)).join(', '),()=>enabled?open(d):modal('Работа',format(d)+' · '+hours(sum(parts)))]]:[]
 }
 function* facts(){
 for(const [d,list] of actual)for(const x of list){
 const [,b]=span(x)
 yield [b>1440?plus(d,1):d,x,d]
 }
 }
 const field=(t,k,type,v)=>`<label>${t}<input name="${k}" type="${type}" value="${v}" ${type==='date'?'min="1900-01-01" max="2099-12-31"':type==='number'?'min="0" max="1439"':''} required></label>`
 const range=x=>`<div class="shiftGrid">${field('С','from','date',x.from)}${field('По включительно','to','date',x.to)}</div>`
 const times=x=>`<div class="shiftGrid">${field('Начало','begin','time',x.begin)}${field('Конец','end','time',x.end)}${field('Начало перерыва','lunch','time',x.lunch)}${field('Перерыв, мин','pause','number',x.pause)}</div>`
 function open(d=today){
 const {leave,planned,fact}=dayInfo(d)
 const mon=plus(d,-((weekday(d)+6)%7)),month=d.slice(0,7),year=d.slice(0,4)
 modal('Рабочее время',`<form id="shiftDate">${field('Дата','day','date',d)}</form>
 <div class="shiftTable"><b>Период</b><b>План</b><b>Факт</b>${[['День',d,d],['Неделя',mon,plus(mon,6)],['Месяц',month+'-01',new Date(Date.UTC(+year,+d.slice(5,7),0)).toISOString().slice(0,10)],['Год',year+'-01-01',year+'-12-31']].map(([s,a,b])=>{const t=totals(a,b);return `<span>${s}</span><span>${hours(t.p)}${t.partial?'*':''}</span><span>${hours(t.f)}</span>`}).join('')}</div>
 <small>Неделя с понедельника. Ночные часы разделены по датам. Факт — только подтверждённое время. * График покрывает часть периода.</small>
 <h3 class="shiftStatus">${status(d)}</h3>
 ${pieces(d,true).map(([a,b,start])=>`<small class="shiftFact">Факт · ${clock(a)} – ${clock(b)} ${start<d?' · со вчера':''}</small>`).join('')}
 ${pieces(d,true).some(r=>r[2]<d)?`<button class="link" onclick="shifts.form('${plus(d,-1)}',1)">Изменить вчерашнюю смену</button>`:''}
 ${d<=today?`<button class="primary" onclick="shifts.form('${d}',1)">${actual.has(d)?'Изменить часы':shift(d)&&shift(d).end>shift(d).begin?'Подтвердить смену':'Записать рабочее время'}</button>`:'<small>Будущие смены нельзя отмечать отработанными.</small>'}
 <button class="item" onclick="shifts.form('${d}',0)">${badge(45)}<span>Изменить график<small>${modeNames[plan.mode]}${plan.mode==='free'?'':' · '+format(plan.from)+' — '+format(plan.to)}</small></span>›</button>
 <button class="link" onclick="shifts.form('${d}',2)">＋ Отпуск или выходной</button>
 ${off.map((x,i)=>`<button class="item" onclick="shifts.form('${d}',2,${i})">${x.kind} · ${format(x.from)} — ${format(x.to)} ›</button>`).join('')}`)
 $('#shiftDate input').onchange=e=>{if(e.target.value&&e.target.validity.valid)open(e.target.value)}
 $('#shiftDate').onsubmit=e=>e.preventDefault()
 }
 const modeNames={week:'Обычная неделя',cycle:'Сменный цикл',free:'Свободный график'}
 const desc=x=>x.begin+' – '+x.end+(x.end<x.begin?' (+1 день)':'')
 function status(d,p=plan){
 const x=slot(d,p)
 if(leaveOn(d))return leaveOn(d).kind
 if(p.mode==='free')return 'Свободный график'
 if(working(x))return (x.kind||'По графику')+' · '+desc(x)+(x.end<x.begin&&leaveOn(plus(d,1))?' · до полуночи':'')
 return x?.kind||(d<p.from||d>p.to?'Вне графика':'Выходной')
 }
 function form(d,mode,i=-1){
 if(mode===0)return schedule(d)
 if(mode===1)return record(d)
 const x=off[i]||{from:d,to:d}
 modal('Исключение',`<form id="shiftForm"><label>Вид<select name="kind"><option>Отпуск</option><option ${x.kind==='Выходной'?'selected':''}>Выходной</option></select></label>${range(x)}
 <small>План на эти даты отменяется. Цикл продолжает идти, подтверждённые часы сохраняются.</small>
 <p role="alert"></p><button class="primary">Сохранить</button></form>`)
 if(i>=0)removeAction('Отменить исключение',()=>off.splice(i,1))
 $('#shiftForm').onsubmit=e=>{
 e.preventDefault()
 const r=Object.fromEntries(new FormData(e.target))
 if(r.from>r.to)return fail('Проверьте порядок дат.')
 if(off.some((o,j)=>i!==j&&o.kind===r.kind&&o.from===r.from&&o.to===r.to))return fail('Такое исключение уже есть.')
 off[i<0?off.length:i]=r;finish(d)
 }
 }
 function fail(msg){$('#shiftForm [role=alert]').textContent=msg}
 function finish(d){dialog.close();render();open(d)}
 const readTimes=el=>Object.fromEntries([...el.querySelectorAll('input')].map(i=>[i.name,i.type==='number'?+i.value:i.value]))
 const hint='<small>Если конец раньше начала, смена закончится на следующий день. Без перерыва укажите 0 минут.</small>'
 const submit=s=>`<p role="alert"></p><button class="primary">${s}</button>`
 function record(d){
 const template=shift(d)
 const initial=template&&!(template.end<template.begin&&(d===today||leaveOn(plus(d,1))))?template:manual
 let rows=structuredClone(actual.get(d)||[initial])
 modal('Работа · '+format(d),`<form id="shiftForm">
 <small>Интервалы, начатые в этот день</small><div id="spans"></div>
 <button class="link" type="button" id="moreSpan">＋ Ещё интервал</button>
 ${hint}<div class="shiftPreview" id="duration"></div>${submit('Подтвердить часы')}</form>`)
 const f=$('#shiftForm')
 function draw(){
 $('#spans').innerHTML=rows.map((x,i)=>`<div class="shiftEntry"><div class="row"><b>Интервал ${i+1}</b><button type="button" class="link" data-cut="${i}">Убрать</button></div>${times(x)}</div>`).join('')
 update()
 }
 function update(){
 rows=[...f.querySelectorAll('.shiftEntry')].map(readTimes)
 const ok=rows.length&&rows.every(valid)
 $('#duration').textContent=ok?'За интервалы · '+hours(rows.reduce((s,x)=>s+dur(x),0)):'Укажите время работы и проверьте перерыв'
 }
 draw()
 f.oninput=update
 f.onclick=e=>{
 if(e.target.id==='moreSpan'){rows.push({...manual,begin:'16:00',end:'18:00',lunch:'17:00'});draw()}
 if(e.target.dataset.cut!=null){rows.splice(+e.target.dataset.cut,1);draw()}
 }
 f.onsubmit=e=>{
 e.preventDefault();update()
 if(!rows.length||!rows.every(valid))return fail('Проверьте время и перерыв внутри каждого интервала.')
 if(d>today)return fail('Нельзя подтвердить будущий день.')
 if(d===today&&rows.some(x=>span(x)[1]>1440))return fail('Ночную смену можно подтвердить после её окончания.')
 const bounds=[-1,0,1].flatMap(k=>(k?actual.get(plus(d,k))||[]:rows).map(x=>span(x).map(t=>t+k*1440))).sort((a,b)=>a[0]-b[0])
 if(bounds.some(([a],i)=>i&&a<bounds[i-1][1]))return fail('Интервалы пересекаются. Проверьте также соседние дни.')
 actual.set(d,rows);finish(d)
 }
 if(actual.has(d))removeAction('Снять подтверждение интервалов за '+format(d),()=>actual.delete(d))
 }
 function schedule(d){
 const p=structuredClone(plan)
 const cycleStart=p.mode==='cycle'?p.from:d
 let start=cycleStart,weekStart=p.from
 modal('Рабочий график',`<form id="shiftForm">
 <label>Режим<select name="mode">${Object.entries(modeNames).map(([k,t])=>`<option value="${k}" ${p.mode===k?'selected':''}>${t}</option>`).join('')}</select></label>
 <div id="shiftConfig"></div><div id="preview" class="shiftPreview"></div>${submit('Сохранить график')}</form>`)
 const f=$('#shiftForm')
 function draw(){
 const weekly=p.mode==='week'
 $('#shiftConfig').innerHTML=p.mode==='free'?'<p>Без плановых смен. Записывайте рабочие интервалы в удобные дни.</p>':range(p).replace('>С<',weekly?'>С<':'>Первый день цикла<')+(weekly?
 '<div class="shiftDays">'+['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map((s,j)=>`<label>${s}<input type="checkbox" name="days" value="${(j+1)%7}" ${p.days.includes((j+1)%7)?'checked':''}></label>`).join('')+'</div><div id="weekTimes">'+times(p)+'</div>':
 `<div class="cyclePicks"><button type="button" data-preset="0">2 через 2</button><button type="button" data-preset="1">День · ночь · отсыпной · выходной</button></div>
 <small>Цикл повторяется с первого дня. Раскройте день для настройки.</small>
 ${p.cycle.map((x,i)=>`<details class="cycleDay"><summary></summary>
 <label>Тип дня<select name="kind">${types.map(t=>`<option ${t===x.kind?'selected':''}>${t}</option>`).join('')}</select></label>
 <div class="cycleTimes">${working(x)?times(x):''}</div>
 <button type="button" class="link" data-cut="${i}" ${p.cycle.length===1?'disabled':''}>Удалить день</button></details>`).join('')}
 <button type="button" id="moreDay" class="link">＋ Добавить день цикла</button>`)+hint
 update()
 }
 function update(e){
 const cfg=$('#shiftConfig'),preview=$('#preview')
 if(p.mode==='free'){preview.textContent='В календаре останутся задачи и исключения.';return}
 p.from=f.elements.from.value;p.to=f.elements.to.value
 if(p.mode==='week'){
 weekStart=p.from;p.days=new FormData(f).getAll('days').map(Number);Object.assign(p,readTimes($('#weekTimes')))
 }else{
 start=p.from
 cfg.querySelectorAll('.cycleDay').forEach((el,i)=>{
 const kind=el.querySelector('select').value
 if(kind!==p.cycle[i].kind){
 p.cycle[i]={...(kind==='Ночь'?night:day),kind}
 el.querySelector('.cycleTimes').innerHTML=working(p.cycle[i])?times(p.cycle[i]):''
 }
 const x=Object.assign(p.cycle[i],readTimes(el))
 el.querySelector('summary').textContent=(i+1)+' · '+kind+(working(x)?' · '+desc(x):'')
 })
 }
 if(!p.from||!p.to||p.from>p.to){preview.textContent='Проверьте даты';return}
 const first=e?.target.name==='from'||d<p.from||d>p.to?p.from:d
 preview.innerHTML='<b>Предпросмотр</b>'+Array.from({length:7},(_,i)=>plus(first,i)).filter(k=>k<=p.to).map(k=>`<div><span>${format(k).split(' ').slice(0,2).join(' ')}</span><span>${status(k,p)}</span></div>`).join('')
 }
 draw()
 f.oninput=e=>{
 if(e.target.name==='mode'){
 p.mode=e.target.value;p.from=p.mode==='cycle'?start:weekStart
 if(p.to<p.from)p.to=plus(p.from,365)
 draw()
 }else update(e)
 }
 f.onclick=e=>{
 const b=e.target
 if(b.dataset.preset!=null)p.cycle=cycle(+b.dataset.preset)
 else if(b.dataset.cut!=null)p.cycle.splice(+b.dataset.cut,1)
 else if(b.id==='moreDay')p.cycle.push({...day})
 else return
 draw()
 if(b.id==='moreDay')f.querySelectorAll('.cycleDay')[p.cycle.length-1].open=true
 }
 f.onsubmit=e=>{
 e.preventDefault();update()
 if(p.mode!=='free'){
 if(p.from>p.to)return fail('Проверьте даты.')
 const seq=p.mode==='cycle'?p.cycle:Array.from({length:7},(_,i)=>p.days.includes(i)?p:null)
 if(!seq.some(working))return fail('Добавьте рабочий день.')
 if(seq.some(x=>working(x)&&!valid(x)))return fail('Проверьте часы и перерывы смен.')
 if(seq.some((x,i)=>working(x)&&working(seq[(i+1)%seq.length])&&span(x)[1]>1440+min(seq[(i+1)%seq.length].begin)))return fail('Соседние смены пересекаются.')
 }
 plan=p;finish(d)
 }
 }
 function settings(){
 return `<section><h2>Рабочее время</h2><label class="item"><input id="trackWork" type="checkbox" ${enabled?'checked':''} onchange="shifts.toggle(this.checked)"><span>Учитывать рабочее время<small>График и запись часов. Задачи и история сохраняются.</small></span></label>${enabled&&visible(18)?'<button class="link" onclick="shifts.form(today,0)">Настроить график →</button>':''}</section>`
 }
 function bar(d=today,a=d,b=d){
 if(!enabled||!visible(18))return ''
 const t=totals(a,b)
 return `<button class="shiftBar" onclick="shifts.open('${d}')">${badge(18)}<span>${plan.mode==='free'?'Записать рабочее время':'Рабочий график'}<small>${plan.mode==='free'?'Без графика':'План · '+hours(t.p)}${t.partial?' (часть периода)':''}　Факт · ${hours(t.f)}</small></span>›</button>`
 }
 return {events,open,form,bar,totals,intervals,facts,history,settings,toggle:v=>{enabled=v;render()}}
})()

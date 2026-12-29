const weekView=(()=>{
let selected=today,expanded=false
const shift=(d,n)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10)
const shortDate=new Intl.DateTimeFormat('ru-RU',{timeZone:'UTC',day:'numeric',month:'short'})
const label=d=>shortDate.format(new Date(d)).replace('.','')
// The grid, agenda, list and home strip all use this plan-only projection.
function calendarItem(e){
 if(e.workTask)return true
 if(e.inactive||e.consumed||e[0]===9||e[0]===22)return false
 if(e[0]===2)return e.onCalendar!==false&&!!(e.day||e[1])
 return !!e.scheduled||e[0]===5&&!!(e.plan||e.trained)
}
function events(d){
 const md=d.slice(5)
 const list=day(d).filter(calendarItem).map(e=>[e[0],(e.trained||e[0]===2&&e[3]?'✓ ':'')+e[2],e[1],()=>readEntry(entries.indexOf(e))])
 if(d.startsWith('2026-06-'))agenda().filter(a=>a[0]===+d.slice(-2)).forEach(([num,n,t,fn])=>list.push([n,t,'По плану',fn||(()=>modal(t,'<p>'+format(d)+'</p>'))]))
 people.upcoming().filter(p=>p.md===md&&d>=p.day).forEach(p=>list.push([25,p.title,p.time,()=>people.card(p.i)]))
 if(visible(19))projects.forEach((p,i)=>{if(p.date===d)list.push([19,p[0],'Срок проекта',()=>{project=i;go(19)}])})
 for(const e of active())if(e[0]===8&&(e.attributes?.due||e.deadline)===d)
 list.push([8,e[2],'Срок цели',()=>e.attributes?readEntry(entries.indexOf(e)):go(8)])
 return list.concat(repeatEvents(d),collections.events(d),shifts.events(d))
}
let mode=0,filter=0
const days=['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
const offset=d=>(new Date(d).getUTCDay()+6)%7
const first=d=>d.slice(0,8)+'01'
const monthName=d=>new Date(d).toLocaleDateString('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'}).replace(' г.','').replace(/^./,x=>x.toUpperCase())
const monthSize=d=>new Date(Date.UTC(+d.slice(0,4),+d.slice(5,7),0)).getUTCDate()
const weekStart=d=>shift(d,-offset(d))
function period(d){
 const a=weekStart(d),b=shift(a,6)
 return (a.slice(0,7)===b.slice(0,7)?+a.slice(-2):label(a))+' – '+label(b)+' '+b.slice(0,4)
}
const valid=d=>d>='1900-01-01'&&d<='2099-12-31'
const clock=t=>/^\d\d:\d\d$/.test(t)
const areas=[[2,'Личное',[2,24,25,19,8,41]],[18,'Работа',[18]],[4,'Финансы',[4]],[5,'Здоровье',[5,7]],[10,'Развитие',[10]]]
const matches=n=>!filter||areas.find(a=>a[0]===filter)?.[2].includes(n)
const source=(d,full=false)=>events(d).filter(e=>!full||matches(e[0])).sort((a,b)=>(clock(a[2])?a[2]:'99').localeCompare(clock(b[2])?b[2]:'99'))
function show(d=selected){
 selected=d;mode=0;filter=0;expanded=false;go(24)
}
function pick(d,focus=false){
 if(!valid(d))return
 expanded=false
 if(page===1){date=d;render();return}
 selected=d
 if(page===24)render()
 else $('#weekSlot').innerHTML=draw(d)
 if(focus)document.querySelector('[data-date="'+d+'"]')?.focus({preventScroll:true})
}
function move(delta){
 const d=page===1?date:selected
 if(page!==24||mode===1)return pick(shift(d,delta*7))
 const next=new Date(first(d));next.setUTCMonth(next.getUTCMonth()+delta)
 const start=next.toISOString().slice(0,10)
 pick(shift(start,Math.min(monthSize(start),+d.slice(-2))-1))
}
function jump(){
 const d=page===1?date:selected
 modal('Перейти к дате',`<form id="jumpDate"><label>Дата<input type="date" required min="1900-01-01" max="2099-12-31" value="${d}"></label><button class="primary">Перейти</button></form>`)
 $('#jumpDate').onsubmit=e=>{e.preventDefault();dialog.close();pick(e.target.elements[0].value)}
}
function setMode(n){mode=n;render()}
function applyFilter(n){filter=+n;render()}
function open(d,i){source(d,page===24)[i]?.[3]()}
function more(){expanded=true;$('#weekSlot').innerHTML=draw(selected)}
function dayButton(d,current,compact){
 const shiftRank=e=>Number(e[5]==='shift'||e[5]==='actualShift')
 const list=source(d,!compact).sort((a,b)=>shiftRank(a)-shiftRank(b)),isToday=d===today
 const max=mode===1?4:2
 const preview=list.slice(0,max).map(([n,title,time])=>`<span class="sample" style="--dot:${colors[n]}">${clock(time)?'<b>'+time+'</b> ':''}${title}</span>`).join('')
 const marks=list.slice(0,2).map(([n])=>`<i style="--dot:${colors[n]}"></i>`).join('')
 const desc=format(d)+(isToday?' · сегодня':'')+' · событий '+list.length
 return `<button class="cellDay ${isToday?'realDay':''} " data-date="${d}" aria-label="${desc}" title="${desc}" aria-pressed="${current===d}" ${isToday?'aria-current="date"':''} onclick="weekView.pick('${d}',true)">
 ${compact?'<small>'+days[offset(d)]+'</small>':''}<strong>${+d.slice(-2)}</strong>
 <span class="marks">${marks}${list.length>2?'+'+(list.length-2):''}</span>
 ${compact?'':`<span class="samples">${preview}${list.length>max?'<small>ещё '+(list.length-max)+'</small>':''}</span>`}</button>`
}
function eventRow(d,e,i){
 const [n,title,time]=e
 return `<button class="scheduleRow" style="--dot:${colors[n]}" onclick="weekView.open('${d}',${i})">
 <time>${clock(time)?time:'—'}</time>${badge(n)}<span>${title}<small>${names[n]}${clock(time)?'':' · '+time}</small></span>›</button>`
}
function empty(d){
 const excluded=filter&&events(d).length
 return `<div class="quietDay">${icon(24)}<b>${excluded?'Нет событий по фильтру':'На этот день событий нет'}</b>${excluded?'<button class="link" onclick="weekView.applyFilter(0)">Показать все сферы</button>':''}</div>`
}
function controls(d,compact=false){
 const weekly=compact||mode===1
 const title=weekly?period(d):monthName(d)
 return `<div class="periodBar">
 <button aria-label="${weekly?'Неделей раньше':'Предыдущий месяц'}" onclick="weekView.move(-1)">‹</button>
 <button class="periodName" title="Перейти к дате" onclick="weekView.jump()">${title} ▾</button>
 <button aria-label="${weekly?'Неделей позже':'Следующий месяц'}" onclick="weekView.move(1)">›</button>
 <button class="link todayBtn" onclick="weekView.pick(today)">Сегодня</button></div>`
}
function draw(d){

 const list=source(d).map((e,i)=>({e,i}))
 const cells=Array.from({length:7},(_,i)=>dayButton(shift(weekStart(d),i),d,true)).join('')
 return `<div class="compactCal">${controls(d,true)}<div class="dateGrid">${cells}</div>
 <div class="calCaption"><b>${format(d)}</b><button class="link fullLink" onclick="weekView.show('${d}')">${icon(24)}Весь месяц</button></div>
 ${list.slice(0,expanded?list.length:3).map(({e,i})=>eventRow(d,e,i)).join('')||'<small>Нет событий</small>'}
 ${!expanded&&list.length>3?`<button class="link" onclick="weekView.more()">Ещё ${list.length-3} ↓</button>`:''}
 <div class="miniFooter"><button class="link" onclick="weekView.add()">＋ Событие</button>${link('Лента дня',1,d)}</div></div>`
}
function home(){return '<section class="weekBox"><h2>Календарь</h2><div id="weekSlot">'+draw(selected)+'</div></section>'}
function full(){
 if(filter&&!areas.find(a=>a[0]===filter)[2].some(visible))filter=0
 const d=selected,start=mode===1?weekStart(d):first(d),count=mode===1?7:monthSize(d)
 const dates=Array.from({length:count},(_,i)=>shift(start,i))
 const agenda=source(d,true)
 const filters=`<select aria-label="Фильтр по сфере" onchange="weekView.applyFilter(this.value)"><option value="0">Все сферы</option>${areas.filter(a=>a[2].some(visible)).map(([id,name])=>`<option value="${id}" ${id===filter?'selected':''}>${name}</option>`).join('')}</select>`
 const nav=`<div class="calHead">${controls(d)}<div class="calViews">${tabs(['Месяц','Неделя','Список'],mode,'weekView.setMode')}${filters}</div></div>`
 const rows=mode===2?dates.map(x=>{
 const records=source(x,true)
 return records.length?`<h3 class="listHeading"><button onclick="weekView.pick('${x}');weekView.setMode(0)">${format(x)} · ${days[offset(x)]} →</button></h3>${records.map((e,i)=>eventRow(x,e,i)).join('')}`:''
 }).join(''):''
 const grid=`<div class="dateGrid">${days.map(t=>'<small>'+t+'</small>').join('')}${'<span></span>'.repeat(offset(start))}${dates.map(x=>dayButton(x,d,false)).join('')}</div>`
 const side=`<section class="dayPlan"><div class="planTitle"><div><small>${d===today?'Сегодня':new Date(d).toLocaleDateString('ru',{weekday:'long',timeZone:'UTC'})}</small><h2>${format(d)}</h2></div><button class="link" onclick="weekView.add()">＋ Событие</button></div>
 ${agenda.map((e,i)=>eventRow(d,e,i)).join('')||empty(d)}${link('Лента дня',1,d)}</section>`
 return `<div class="calendarPage view${mode}">${nav}${shifts.bar(d)}${mode===2?'<section class="monthList">'+(rows||'<p>В этом месяце событий по выбранному фильтру нет.</p>')+'</section>':`<div class="planner"><section class="paper">${grid}</section>${side}</div>`}</div>`
}
function repeatEvents(d){
 const list=[]
 for(const e of [...entries,...jobs]){
 const r=e.series
 if(!r?.rule.freq||!calendarItem(e)||d<=r.first||!recurrence.occurs(r,d))continue
 const n=e.workTask?18:e[0]
 if(!visible(n))continue
 const title=e.workTask?e[0]:e[2],task=e.workTask||n===2
 const done=e.checkedDays?.has(d)
 list.push([n,(done?'✓ ':'↻ ')+title,e.workTask?'Рабочая задача':e[1],()=>{
 modal(title,`<p>${format(d)} · ${recurrence.describe(r)}</p><small>Повтор по плану</small>${task&&d<=today?'<button class="primary" id="repeatCheck">'+(done?'Снять отметку':'Выполнено')+'</button>':''}<button class="link" id="repeatSource">Открыть исходный план →</button>`)
 if($('#repeatCheck'))$('#repeatCheck').onclick=()=>{
 e.checkedDays??=new Set()
 if(done)e.checkedDays.delete(d);else e.checkedDays.add(d)
 dialog.close();render()
 }
 $('#repeatSource').onclick=()=>{dialog.close();if(e.workTask)editJob(jobs.indexOf(e));else readEntry(entries.indexOf(e))}
 if(n===5||n===7)practiceLink(n,d,e[1],title)
 }])
 }
 return list
}
function practiceLink(n,d,t,title){
 if(d>today)return
 const b=document.createElement('button')
 b.className='primary';b.textContent=n===5?'Записать тренировку':'Записать практику'
 b.onclick=()=>{dialog.close();if(n===5)training(null,d,t,title);else{activity.open(7);$('dialog [name=day]').value=d;$('dialog [name=dayTime]').value=t}}
 dialog.append(b)
}
function add(){
 const options=[24,2,18,5,7,19,10,4].filter(visible)
 const pre=options.find(n=>page===24&&filter&&matches(n))||24
 modal('Новое событие',`<form id="eventForm"><label>Название<input required maxlength="100" placeholder="Например, встреча"></label>
 <label>Сфера<select>${options.map(n=>`<option value="${n}" ${pre===n?'selected':''}>${n===24?'Личное':names[n]}</option>`).join('')}</select></label>
 <div class="row"><label>Дата<input required type="date" min="1900-01-01" max="2099-12-31" value="${selected}"></label><label>Время<input required type="time" value="12:00"></label></div>
 <small>План в календаре. Без платежей и отправки приглашений.</small><button class="primary">Сохранить</button></form>`)
 recurrence.setup($('#eventForm'))
 $('#eventForm').onsubmit=e=>{
 e.preventDefault()
 const [title,n,d,t]=e.target.elements
 if(!title.value.trim())return
 const item=[+n.value,t.value,escapeText(title.value.trim())]
 item.scheduled=true
 item.series=e.target.series
 addDay(item.series.first,[item])
 if(!matches(+n.value))filter=0
 dialog.close();selected=item.series.first;expanded=true
 if(mode===2)mode=0
 render()
 const panel=page===24?$('.dayPlan'):$('#weekSlot')
 panel?.scrollIntoView({block:'nearest'})
 }
}
return {practiceLink,home,draw,pick,more,open,events,full,add,move,jump,show,setMode,applyFilter,get listMode(){return mode===2}}
})()
function calendarAll(){weekView.show()}
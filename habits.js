const habits=(()=>{
const iso=t=>new Date(t).toISOString().slice(0,10)
const shift=(d,n)=>iso(Date.parse(d)+86400000*n)
const weekday=d=>(new Date(d).getUTCDay()+6)%7
const short=d=>new Date(d).toLocaleDateString('ru-RU',{day:'numeric',month:'short',timeZone:'UTC'})
const week=['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
const key=['Выполнено','Пропущено','Сегодня без отметки','Нет плана','Запланировано']
const all=()=>entries.filter(a=>a[0]===9)
const recent=Array.from({length:7},(_,i)=>shift(today,i-6))
let selected=0,month=today.slice(0,7)+'-01'
function range(start,end){
 const dates=[]
 for(let d=start;d<=end;d=shift(d,1))dates.push(d)
 return dates
}
all().forEach((a,i)=>{
 a.start='2026-05-01'
 a.workdays=i===1
 a.done=new Set(range(a.start,shift(today,-1)).filter((d,k)=>planned(a,d)&&![[4,14,30,42],[6,18,35],[2,9,12,27,39,45]][i].includes(k)))
})
function schedule(a,d){return a.rules?.findLast(r=>r.from<=d)}
function planned(a,d){
 const version=schedule(a,d)
 if(version)return !!version.series&&recurrence.occurs(version.series,d)
 return d>=(a.start||a.day||today)&&(!a.workdays||weekday(d)<5)}
function editor(i=-1){
 const a=all()[i],last=a?.rules?.at(-1),start=a?shift(today,1):today
 const rule=last?.series?{...last.series.rule,ending:last.series.rule.ending==='until'&&last.series.rule.until<start?'':last.series.rule.ending}:(a?.workdays?{freq:'weekly',dow:['1','2','3','4','5']}:{freq:'daily'})
 modal(a?'Расписание привычки':'Новая привычка',`<form id="habitPlan">
 <label>Привычка<input name="title" required maxlength="80" placeholder="Например, читать 15 минут" value="${a?.[2]||''}"></label>
 <div class="formPair"><label>Начало<input type="date" name="start" required min="${a?start:'1900-01-01'}" max="2099-12-31" value="${last?.from>start?last.from:start}"></label>
 <label>Время (необяз.)<input type="time" name="clock" value="${last?.clock??a?.[1]??''}"></label></div>
 ${a?'<small>Новый график заменит будущий с выбранной даты. Сегодня и история сохранятся.</small>':''}
 <button class="primary">${a?'Сохранить расписание':'Создать привычку'}</button></form>`)
 const f=$('#habitPlan')
 recurrence.setup(f,rule)
 f.onsubmit=ev=>{
 ev.preventDefault()
 const {title,clock,start}=f.elements
 if(!title.value.trim())return
 const item=a||[9,clock.value,'',false]
 item[2]=escapeText(title.value.trim())
 item.rules=(item.rules||[]).filter(r=>r.from<start.value)
 item.rules.push({from:start.value,clock:clock.value,series:f.series})
 if(!a){item.start=start.value;item.done=new Set();addDay(start.value,[item])}
 dialog.close();select(all().indexOf(item))
 }
 if(a&&!last?.stopped){
 f.insertAdjacentHTML('afterend','<button class="link" id="endHabit">Завершить после сегодняшнего дня</button>')
 $('#endHabit').onclick=()=>{
 if(!confirm('Остановить повторы с завтрашнего дня? Все отметки сохранятся.'))return
 a.rules=(a.rules||[]).filter(v=>v.from<=today)
 a.rules.push({from:start,stopped:true});dialog.close();render()
 }
 }
}
function caption(a){
 const v=a.rules?.at(-1)
 if(v?.stopped)return 'Завершена после '+short(today)
 const time=v?.clock??a[1]
 return (v?recurrence.describe(v.series)+' · с '+short(v.from):a.workdays?'По будням':'Ежедневно')+(time?' · '+time:'')
}
function events(d){
 if(!visible(9))return []
 return all().flatMap((a,i)=>planned(a,d)?[[9,(status(a,d)===0?'✓ ':'')+a[2],(schedule(a,d)?.clock??a[1])||'Без времени',()=>inspect(i,d)]]:[])
}
function status(a,d){
 if(!planned(a,d))return 3
 if(d>today)return 4
 if(d===(a.day||today)?a[3]:a.done?.has(d))return 0
 return d===today?2:1
}
function statsFor(a,dates){
 let current=0,best=0,count=0,total=0,last=''
 for(const d of dates){
 const s=status(a,d)
 if(s===3||s===4)continue
 total++
 if(s===0){count++;current++;best=Math.max(best,current);last=d}
 if(s===1)current=0
 }
 return {current,best,count,total,last}
}
function metrics(a){return statsFor(a,range(a.start||a.day||today,today))}
function dot(a,i,d,cal=false){
 const s=status(a,d),label=format(d)+' · '+key[s]
 const quick=!cal&&d===today&&s<3
 const action=quick?(s?' · Отметить за сегодня':' · Снять отметку за сегодня'):''
 return `<button ${quick?'aria-pressed="'+(!s)+'" data-tick="'+i+'"':''} class="point s${s} ${d===today?'now':''}" aria-label="${a[2]} · ${label}${action}" title="${label}${action}" onclick="habits.${quick?'tick':'inspect'}(${i},'${d}')">${cal?Number(d.slice(-2)):week[weekday(d)]+'<i></i>'}</button>`
}
function line(a,i,mini){
 const m=metrics(a)
 return `<div class="routine ${!mini&&selected===i?'chosen':''}"><button class="habitTitle" onclick="habits.select(${i})"><span>${a[2]} ›</span><b title="Текущая серия">✦ ${m.current}</b></button>
 ${mini?'':`<small>${caption(a)}</small>`}
 <div class="seven">${recent.map(d=>dot(a,i,d)).join('')}</div>
 ${mini?'':`<small>Серия <b>${m.current}</b> · Рекорд <b>${m.best}</b> · Последний раз <b>${m.last?short(m.last):'—'}</b></small>`}</div>`
}
function select(i){selected=i;month=today.slice(0,7)+'-01';if(page!==9){go(9);$('.historyBox').scrollIntoView({block:'nearest'})}else{render();$('.historyBox').scrollIntoView({block:'nearest'})}}
function turn(n){
 const dt=new Date(month);dt.setUTCMonth(dt.getUTCMonth()+n);month=iso(dt);render()
}
function calendar(a){
 const end=iso(Date.UTC(+month.slice(0,4),+month.slice(5,7),0))
 const days=range(month,end),m=statsFor(a,days)
 const title=new Date(month).toLocaleDateString('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'})
 return `<section class="historyBox"><small>История привычки</small><h2>${a[2]}</h2><button class="link" onclick="habits.editor(${selected})">Изменить расписание →</button><div class="row"><button aria-label="Предыдущий месяц" onclick="habits.turn(-1)">←</button><b>${title[0].toUpperCase()+title.slice(1)}</b><button aria-label="Следующий месяц" onclick="habits.turn(1)">→</button></div>
 <div class="seven journal">${week.map(s=>'<small>'+s+'</small>').join('')}${'<span></span>'.repeat(weekday(month))}${days.map(d=>dot(a,selected,d,true)).join('')}</div>
 <button class="link" onclick="if(confirm('Удалить привычку и отметки?')){forgetEntry(entries[${entries.indexOf(a)}]);render()}">Удалить привычку</button><button class="link" onclick="habits.select(${selected})">К сегодняшнему дню</button><p>${m.total?'Выполнено '+m.count+' из '+m.total+' по плану':'Нет прошедших дней по плану'}</p>
 <small>До сегодняшнего дня включительно. Дни без плана не прерывают серию.</small>
 <div class="keys">${key.map((k,i)=>`<span class="s${i}"><i></i>${k}</span>`).join('')}</div></section>`
}
function counts(){
 const items=all(),plannedNow=items.filter(a=>planned(a,today)),done=plannedNow.filter(a=>!status(a,today))
 return {items,plannedNow,done}
}
function show(mini=false){
 const {items,plannedNow,done}=counts()
 const lines=items.map((a,i)=>mini&&!planned(a,today)?'':line(a,i,mini)).join('')
 if(mini)return visible(9)?`<section class="miniHabits"><div class="row"><h2>Привычки · ${done.length} из ${plannedNow.length}</h2>${link('История',9)}</div><div class="miniWrap">${lines}</div></section>`:''
 return `<div class="rhythm"><div><small>СЕГОДНЯ · ${short(today)}</small><h2>Выполнено ${done.length} из ${plannedNow.length}</h2><p>Точка меняет отметку, название открывает историю.</p></div><div class="orbit">${icon(13)}</div></div><div class="pair habits"><div>${lines}</div>${items.length?calendar(items[selected]||items[selected=0]):''}</div>`
}
function inspect(i,d){
 const a=all()[i],s=status(a,d)
 modal(a[2],`<p>${format(d)} · ${key[s]}</p>${s<3?`<button style="margin-top:18px" class="primary" onclick="habits.change(${i},'${d}')">${s?'Отметить выполнение':'Снять отметку'}</button>`:''}`)
}
function change(i,d){
 const a=all()[i],s=status(a,d)
 if(s>=3)return
 if(d===(a.day||today))a[3]=!!s
 else{a.done??=new Set();if(s)a.done.add(d);else a.done.delete(d)}
 dialog.close();render()
}
function tick(i){
 change(i,today)
 document.querySelector('[data-tick="'+i+'"]')?.focus({preventScroll:true})
}
return {editor,events,counts,status,range,show,select,turn,inspect,change,tick}
})()


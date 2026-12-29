const activity=(()=>{
 const duration=m=>[Math.floor(m/60)?Math.floor(m/60)+' ч':'',m%60?m%60+' мин':''].join(' ').trim()
 const latest=n=>active().filter(e=>e[0]===n&&!e.plan&&!e.scheduled).sort((a,b)=>((b.day||today)+b[1]).localeCompare((a.day||today)+a[1])||b.uid-a.uid)[0]
 const sleep=d=>day(d).filter(e=>e[0]===6&&e.minutes).reduce((s,e)=>s+e.minutes,0)
 const clock=d=>new Date(d).toISOString().slice(0,10)
 const practices=['Дыхательная практика','Наблюдение за дыханием','Сканирование тела','Осознанность','Практика в тишине']
 const run=entries.find(e=>e[0]===5&&e[2]==='Пробежка у реки')
 run.training={sport:'Бег',title:run[2],minutes:run.minutes,km:4.8,day:today,start:run[1]}
 const seed=entries.find(e=>e[0]===10)
 seed.attributes={topic:'Работа со светом',count:6,total:10}
 function open(n,e=null,draft=''){
 const v=e?.attributes||{},d=e?.day||today
 const label={6:'Сон',7:'Медитация',8:'Личная цель',10:'Обучение',20:'Материал'}
 const field=(k,title,type='text',value='',args='')=>`<label>${title}<input name="${k}" type="${type}" value="${value}" ${args} required></label>`
 const pair=(a,b)=>'<div class="formPair">'+a+b+'</div>'
 const select=(title,items,value)=>`<label>${title}<select name="kind">${items.map(t=>`<option ${t===value?'selected':''}>${t}</option>`).join('')}</select></label>`
 const dates=(key,caption,date,time)=>pair(field(key,caption,'date',date,'max="'+today+'"'),field(key+'Time','Время','time',time))
 const number=(k,title,x,min=1)=>field(k,title,'number',x??'','min="'+min+'"')
 let html=''
 const nap=n===6&&!e&&sleep(d)>0
 if(n===6)html=select('Вид сна',['Ночной сон','Дневной сон'],e?.[2]||(nap?'Дневной сон':'Ночной сон'))+dates('start','Засыпание',e?.startAt?.slice(0,10)||(nap?d:clock(Date.parse(d)-86400000)),e?.startAt?.slice(11,16)||(nap?'13:00':'23:00'))+dates('day','Пробуждение',d,e?.[1]||(nap?'13:30':'07:00'))
 if(n===7)html=select('Практика',[...new Set([...practices,e?.[2]].filter(Boolean))],e?.[2])+number('minutes','Длительность, мин',e?.minutes)+dates('day','Дата',d,e?.[1]||'14:00')
 if(n===8)html=field('title','Название','text',e?.[2]||'','maxlength="80"')+field('result','Что будет результатом','text',v.result,'maxlength="120"')+field('due','Срок','date',v.due)+pair(number('count','Уже есть',v.count??0,0),number('total','Цель',v.total))
 if(n===10)html=field('title','Курс','text',e?.[2]||draft,'maxlength="80"')+field('topic','Тема урока','text',v.topic,'maxlength="120"')+pair(number('count','Пройдено уроков',v.count,0),number('total','Всего уроков',v.total))+dates('day','Дата',d,e?.[1]||'14:00')
 if(n===20)html=dates('day','Дата',e?.day||today,e?.time||'14:00')+select('Категория',['Заметки','Ссылки','Инструкции','Идеи','Документы'],e?.[0])+field('title','Название','text',e?.[1]||draft,'maxlength="80"')
 modal(label[n],`<form id="activityForm">${html}<label>${n===20?'Текст или ссылка':'Заметка · по желанию'}<textarea name="note" rows="2" maxlength="300" ${n===20?'required':''}>${n===20?e?.[2]||'':v.note||''}</textarea></label><output></output><button class="primary">Сохранить</button></form>`)
 const f=$('#activityForm')
 function update(){
 const r=Object.fromEntries([...new FormData(f)].map(([k,x])=>[k,escapeText(x.trim())]))
 const begin=r.start+'T'+r.startTime+'Z',end=r.day+'T'+r.dayTime+'Z'
 const m=n===6?(Date.parse(end)-Date.parse(begin))/60000:+r.minutes
 const overlap=n===6&&entries.some(x=>x!==e&&x[0]===6&&x.startAt&&Date.parse(begin)<Date.parse(x.startAt)+x.minutes*60000&&Date.parse(end)>Date.parse(x.startAt))
 const err=overlap?'На это время уже есть запись сна. Откройте её для изменения или выберите другой интервал.':n===6&&!(m>0&&m<=1440)?'Проверьте даты. Сон должен длиться от минуты до суток.':n===7&&m>1440?'Укажите минуты в пределах суток.':r.total&&+r.count>+r.total?'Текущее значение больше цели.':''
 f.querySelector('output').textContent=err||([6,7].includes(n)&&m?duration(m):r.total?r.count+' из '+r.total:'')
 f.querySelector('.primary').disabled=!!err
 return {r,begin,m}
 }
 if(n===6&&!e)f.elements.kind.onchange=()=>{
 const a=f.elements,night=a.kind.value==='Ночной сон'
 if(!a.day.value)return
 a.start.value=night?clock(Date.parse(a.day.value)-86400000):a.day.value
 a.startTime.value=night?'23:00':'13:00';a.dayTime.value=night?'07:00':'13:30';update()
 }
 f.oninput=update;update()
 f.onsubmit=ev=>{
 ev.preventDefault()
 const {r,begin,m}=update()
 if(n===20){
 const a=e||[]
 Object.assign(a,[r.kind,r.title,r.note],{day:r.day,time:r.dayTime})
 if(!e)library.push(a)
 if(!entries.some(x=>x.material===a)){
 const entry=[20]
 Object.defineProperties(entry,{uid:{value:identify(a).uid},material:{value:a},day:{get:()=>a.day},1:{get:()=>a.time},2:{get:()=>a[1]},3:{get:()=>a[2]}})
 entries.push(entry)
 }
 category=0;query='';dialog.close();go(20);return
 }
 const item=e||[n],date=r.day||d
 const desc=n===6?duration(m)+' · '+r.startTime+' – '+r.dayTime:n===7?duration(m):n===8?r.result+' · до '+format(r.due):'Урок '+r.count+' · '+r.topic
 Object.assign(item,{1:r.dayTime||'14:00',2:r.kind||r.title,3:desc+(r.note?' · '+r.note:''),day:date,attributes:r})
 if(n===6)item.startAt=begin
 if(n===6||n===7)item.minutes=m
 if(r.total)item[4]=Math.round(100*r.count/r.total)
 if(!e)addDay(date,[item])
 dialog.close();go(page===1||date!==today&&n!==8?1:n,date)
 }
 if(e)removeAction('Удалить запись',()=>n===20?removeMaterial(e):forgetEntry(e))
 }
 return {open,latest,duration,sleep}
})()

function removeMaterial(a){
 const e=entries.find(x=>x.material===a)
 if(e)forgetEntry(e)
 library.splice(library.indexOf(a),1);category=0
}

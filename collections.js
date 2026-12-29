const collections=(()=>{
const pulse=entries.find(e=>e[2]==='Пульс в покое')
const data={
 40:[['Вес',74.5,'2026-06-15'],['Вес',74.2,today],['Шаги',7120,'2026-06-17'],['Шаги',8260,today],['Пульс в покое',64,'2026-06-17'],['Пульс в покое',62,today]],
 41:[['Документ','Продление пропуска','2026-06-26'],['Гарантия','Ноутбук','2026-09-10'],['Обслуживание','Проверка автомобиля','2026-07-15']],
 42:[['Туристический рюкзак',7500,'Высокий','Алтай']],
 43:[['Связь',900,'2026-06-28','Месяц']]
}
const units={'Пульс в покое':'уд/мин','Вес':'кг','Шаги':'шагов','Давление':'мм рт. ст.','Температура':'°C'}
const reading=r=>(r[0]==='Давление'?r[1]+'/'+r[4]:r[1].toLocaleString('ru'))+' '+units[r[0]]
const recent=(a,b)=>(b[2]+b[3]).localeCompare(a[2]+a[3])
function projectMeasurement(r){
 identify(r)
 const entry=[11]
 Object.defineProperties(entry,{
  uid:{get:()=>r.uid},measureRef:{value:r},day:{get:()=>r[2]},
  1:{get:()=>r[3]},2:{get:()=>r[0]},3:{get:()=>reading(r)+' · Ручной замер'+(r[5]?' · '+r[5]:'')}
 })
 entries.push(entry)
}
entries.splice(entries.indexOf(pulse),1)
data[40].forEach(r=>{r[3]=r[0]==='Шаги'?'13:30':r[0]==='Вес'?'07:15':'08:00';projectMeasurement(r)})
function measure(i=-1,d=today,time='14:00',comment=''){
 const r=data[40][i]
 modal(r?'Изменить замер':'Новый замер',`<form id="measureForm">
 <label>Показатель<select name="metric">${Object.keys(units).map(t=>`<option ${r?.[0]===t?'selected':''}>${t}</option>`).join('')}</select></label>
 <div id="readingFields"></div>
 <div class="formPair"><label>Дата<input type="date" name="day" min="1900-01-01" max="${today}" value="${r?.[2]||d}" required></label><label>Время<input type="time" name="clock" required value="${r?.[3]||time}"></label></div>
 <label>Комментарий · по желанию<textarea maxlength="200" name="note" rows="2" placeholder="Например, после прогулки">${r?.[5]||escapeText(comment)}</textarea></label>
 <small>Ручной замер · данные для макета</small><p role="alert"></p><button class="primary">Сохранить замер</button></form>`)
 const form=$('#measureForm'),a=form.elements
 function fields(){
 const t=a.metric.value,decimal=['Вес','Температура'].includes(t),pair=t==='Давление'
 const input=(key,label,k)=>`<label>${label}<span class="unitField"><input required name="${key}" type="number" min="${t==='Шаги'?0:decimal?0.01:1}" step="${decimal?0.01:1}" inputmode="${decimal?'decimal':'numeric'}" value="${t===r?.[0]?r[k]:''}"><span>${units[t]}</span></span></label>`
 $('#readingFields').innerHTML=pair?'<div class="formPair">'+input('amount','Верхнее',1)+input('lower','Нижнее',4)+'</div>':input('amount',t==='Шаги'?'Всего за день':'Значение',1)
 form.querySelector('p').textContent=''
 }
 fields();a.metric.onchange=fields
 form.onsubmit=ev=>{
 ev.preventDefault()
 const t=a.metric.value,day=a.day.value,clock=a.clock.value
 if(data[40].some(x=>x!==r&&x[0]===t&&x[2]===day&&(t==='Шаги'||x[3]===clock))){
 form.querySelector('p').textContent=t==='Шаги'?'Шаги за этот день уже записаны. Измените существующий замер.':'Такой замер уже есть. Измените время или откройте запись.'
 return
 }
 const record=[t,+a.amount.value,day,clock,a.lower?+a.lower.value:null,escapeText(a.note.value.trim())]
 if(r)Object.assign(r,record)
 else{data[40].push(record);projectMeasurement(record)}
 dialog.close()
 if(page===1||![11,40].includes(page))go(1,day);else render()
 }
 if(r)removeAction('Удалить замер',()=>{data[40].splice(i,1);forgetEntry(entries.find(e=>e.measureRef===r))})
}
function metrics(){
 return '<div class="overview metrics">'+Object.keys(units).map(t=>{
 const list=data[40].filter(r=>r[0]===t).sort(recent)
 const delta=list.length>1&&t!=='Давление'?list[0][1]-list[1][1]:null
 return section(t,list.length?`<div class="num">${reading(list[0])}</div>${delta!=null?'<small>Изменение с прошлого замера · '+(delta>0?'+':'')+delta.toLocaleString('ru')+' '+units[t]+'</small>':''}`+list.map(r=>item(40,r,format(r[2])+' · '+r[3],'Ручной замер'+(r[5]?' · '+r[5]:''),reading(r))).join(''):'Нет данных')
 }).join('')+'</div>'
}

const titles={40:'Замер',41:'Напоминание',42:'Покупка',43:'Регулярный платёж'}
const rub=v=>v.toLocaleString('ru',{maximumFractionDigits:2})+' ₽'
function edit(n,i=-1){
 if(n===40)return measure(i)
 const row=data[n][i]||[]
 const field=(k,t,type='text')=>`<label>${t}<input required type="${type}" ${type==='date'?'min="'+(n===43?today:'1900-01-01')+'" max="'+(n===40?today:'2099-12-31')+'"':type==='number'?'min="0" max="99999999" step="0.01"':'maxlength="70"'} value="${row[k]??(type==='date'?today:'')}"></label>`
 const pick=(k,t,a)=>`<label>${t}<select>${a.map(x=>`<option ${row[k]===x?'selected':''}>${x}</option>`).join('')}</select></label>`
 modal(titles[n],`<form id="collectionForm">${n===41?pick(0,'Категория',['Документ','Гарантия','Обслуживание'])+field(1,'Что сделать')+field(2,'Напомнить в календаре','date'):field(0,'Название')+field(1,'Стоимость, ₽','number')+(n===42?pick(2,'Приоритет',['Обычный','Высокий','Низкий'])+pick(3,'Цель',['Без цели','Алтай','Резерв']):field(2,'Следующая выплата','date')+pick(3,'Период',['Месяц','Квартал','Год']))}<p role="alert"></p><button class="primary">Сохранить</button></form>`)
 if(i>=0)removeAction("Удалить запись",()=>{data[n].splice(i,1)})
 const f=$('#collectionForm')
 f.onsubmit=ev=>{
 ev.preventDefault()
 const a=[...f.querySelectorAll('input,select')].map(x=>x.type==='number'?+x.value:escapeText(x.value.trim()))
 if(a.includes(''))return
 if(n===43){if(!a[1]){f.querySelector('p').textContent='Укажите сумму больше нуля';return} safety.replace(data[n][i],a)}
 if(i>=0)Object.defineProperty(a,"uid",{value:row.uid})
 data[n][i<0?data[n].length:i]=a

 dialog.close();render()
 }
}
const add=n=>`<button class="link" onclick="collections.edit(${n})">＋ Добавить</button>`
const item=(n,r,t,s,v='')=>`<button class="item" onclick="collections.edit(${n},${data[n].indexOf(r)})">${badge(n)}<span>${t}<small>${s}</small></span><b>${v}</b> ›</button>`
function show(n){
 if(n===40)return metrics()
 if(n===41)return section('Ближайшие сроки','<small>Напоминания появятся в календаре. Только примеры без файлов и номеров документов.</small>'+data[41].slice().sort((a,b)=>a[2].localeCompare(b[2])).map(r=>item(41,r,r[1],r[0]+' · '+format(r[2]),r[2]<today?'Прошло':'')).join(''))
 return '<div class="pair">'+section('Список желаний','<small>Не списываются с баланса</small>'+data[42].map(r=>item(42,r,r[0],r[2]+' · '+r[3],rub(r[1]))).join('')+'<button class="link" onclick="money.go(5)">К накоплениям →</button>',add(42))+section('Регулярные платежи','<div class="num">'+rub(data[43].reduce((s,r)=>s+r[1]/(r[3]==='Год'?12:r[3]==='Квартал'?3:1),0))+'</div><small>В среднем за месяц · без рассрочек и жилья</small>'+data[43].map(r=>item(43,r,r[0],r[3]+' · '+format(r[2]),rub(r[1]))).join('')+'<button class="link" onclick="money.go(6)">Календарь платежей →</button>',add(43))+'</div>'
}
const june=()=>data[43].filter(r=>r[2].startsWith('2026-06')).map(r=>[+r[2].slice(-2),r[0],-r[1],true])
function events(d){
 const result=[]
 if(visible(41))data[41].forEach((r,i)=>{if(r[2]===d)result.push([41,r[1],r[0],()=>edit(41,i),true])})
 if(visible(4)&&!d.startsWith('2026-06'))data[43].forEach((r,i)=>{
 const last=new Date(Date.UTC(+d.slice(0,4),+d.slice(5,7),0)).getUTCDate()
 if(d>=r[2]&&(r[3]==='Месяц'||r[3]==='Квартал'&&(+d.slice(5,7)-Number(r[2].slice(5,7)))%3===0||r[2].slice(5,7)===d.slice(5,7))&&+d.slice(-2)===Math.min(last,+r[2].slice(-2)))result.push([4,r[0],rub(r[1]),()=>edit(43,i),true])
 })
 return result
}
return {measure,reading,show,edit,june,events,data}
})()

let timeWindow=1
function timeReview(){
 const ref=reviewDates()[2]
 const [caption,start,end]=period?reviewDates():[[format(ref),ref,ref],reviewDates(),['1–18 июня','2026-06-01',today]][timeWindow]
 const from=Date.parse(start)/60000,to=Date.parse(end)/60000+1440
 const mins=n=>[Math.floor(n/60)?Math.floor(n/60)+' ч':'',n%60?n%60+' мин':''].join(' ').trim()
 const groups=['Сон','Здоровье и спорт','Работа','Развитие','Бытовые дела','Прочее'].map(t=>({t,list:[],sum:0}))
 const used=new Set()
 const spans=shifts.intervals(start,end).concat(entries.filter(e=>e.minutes&&!e.plan&&[5,6,7].includes(e[0])).map(e=>[e[0],e[0]===6?0:1,e[2],e.startAt||(e.day||today)+'T'+e[1]+'Z',e.minutes,e.day||today]))
 for(const [n,g,t,d,m,recordDate] of spans){
 if(!visible(n))continue
 const a=Date.parse(d)/60000
 let duration=0
 for(let j=Math.max(a,from);j<Math.min(a+m,to);j++)if(!used.has(j)){used.add(j);duration++}
 if(duration){groups[g].sum+=duration;groups[g].list.push(link(t+' · '+mins(duration),1,recordDate))}
 }
 const total=groups.reduce((s,g)=>s+g.sum,0)
 return (period?'':tabs(['День','Неделя','Месяц'],timeWindow,'chooseTime'))+shifts.bar(end,start,end)+`<small>${caption} · записано</small><div class="num">${mins(total)||'Нет данных'}</div>`+groups.filter(g=>g.sum).map(g=>`<details><summary>${g.t} · ${mins(g.sum)} · ${(100*g.sum/total).toFixed(1).replace('.',',')}%</summary><div>${g.list.join('')}</div></details><progress value="${g.sum}" max="${total}"></progress>`).join('')+'<small>Доли от записанного времени. Без данных — '+groups.filter(g=>!g.sum).map(g=>g.t.toLowerCase()).join(', ')+'. Учитываем только факт. При совпадении сначала учитываем подтверждённую смену. Перерыв не входит в работу.</small>'
}
function chooseTime(i){timeWindow=i;render()}
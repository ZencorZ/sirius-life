const routines=(()=>{
 const sets={2:[['Еженедельная проверка','Проверить планы недели']],5:[['Лёгкий бег','Разминка, бег и заминка',30]],22:[['Завтрак',[200,0,0,120]]],0:[['Утро выходного','Купить продукты\nПолить цветы']]}
 function open(n,i=0){
 const a=sets[n][i]||['',n===22?[]:'',30]
 modal('Шаблоны · '+({0:'план дня',2:'задача',5:'тренировка',22:'питание'})[n],`<form id="routine"><select aria-label="Шаблон" onchange="routines.open(${n},+this.value)">${sets[n].map((r,k)=>`<option value="${k}" ${i===k?'selected':''}>${r[0]}</option>`).join('')}<option value="-1" ${i===-1?'selected':''}>＋ Свой шаблон</option></select>
 <label>Название<input name="title" required value="${a[0]}" maxlength="60"></label>
 ${n===22?'<div class="gramsGrid">'+food.foods.map((f,k)=>`<label>${f[0]}, г<input type="number" name="grams" min="0" max="3000" required value="${a[1][k]||0}"></label>`).join('')+'</div><label>Приём пищи<select name="meal"><option value="0">Завтрак</option><option value="1">Обед</option><option value="2">Ужин</option><option value="3">Перекус</option></select></label><label>Порций<input type="number" name="portion" step="0.25" min="0.25" max="10" required value="1"></label>':`<label>${n===0?'Задачи по одной на строку':'Описание'}<textarea required name="body" maxlength="400">${a[1]}</textarea></label>${n===5?`<label>План, мин<input type="number" required name="duration" min="1" max="600" value="${a[2]}"></label>`:''}`}
 <button class="link" type="submit" value="save">${i<0?'Сохранить шаблон':'Обновить шаблон'}</button>
 <label>Дата<input name="day" required type="date" value="${today}" min="1900-01-01" max="2099-12-31"></label>
 <small>Создаётся план. Выполнение подтверждается отдельно.</small><p role="alert"></p><button class="primary" value="apply">Запланировать</button></form>`)
 if(n!==22)recurrence.setup($('#routine'),a[5]||{})
 if(n===22){$('#routine [name=meal]').value=a[3]||0;$('#routine [name=portion]').value=a[4]||1}
 if(sets[n][i])removeAction('Удалить шаблон',()=>sets[n].splice(i,1))
 $('#routine').onsubmit=ev=>{
 ev.preventDefault()
 const f=new FormData(ev.target),title=escapeText(f.get('title').trim()),body=n===22?f.getAll('grams').map(Number):escapeText(f.get('body').trim()),duration=+f.get('duration'),date=f.get('day')
 const fail=t=>$('#routine p').textContent=t
 if(!title||!body||n===22&&!body.some(Boolean))return fail('Заполните шаблон')
 if(ev.submitter.value==='save'){sets[n][i<0?sets[n].length:i]=[title,body,duration,+f.get('meal'),+f.get('portion'),ev.target.series?.rule];open(n,i<0?sets[n].length-1:i);return}
 let count=0
 const d=ev.target.series?.first||date
 for(const t of n===0?body.split('\n').map(x=>x.trim()).filter(Boolean):[n===2?body:title]){
 const module=n||2
 if(entries.some(e=>e[0]===module&&e[2]===t&&(e.day||today)===d&&(n!==22||e.meal===+f.get('meal'))))continue
 const e=[module,'09:00',t];if(n!==22)e.series=ev.target.series
 if(n===22){e.meal=+f.get('meal');e.meals=body.map(g=>g*Number(f.get('portion')));e[3]=e.meals.map((g,k)=>g?food.foods[k][0]+' '+g+' г':'').filter(Boolean).join(', ')}
 if(n===5){e.minutes=duration;e[3]=body+' · '+duration+' мин'}
 if(n===5||n===22)e.plan=true
 addDay(d,[e]);count++
 }
 if(!count)return fail('Уже есть в плане')
 dialog.close();go(1,d)
 }
 }
 function confirm(k){
 const e=entries[k]
 modal(e[2],`<p>${format(e.day)} · ${e[3]}</p>${e.day<=today?`<button class="primary" onclick="routines.done(${k})">${e.meals?'Подтвердить приём пищи':'Тренировка выполнена'}</button>`:'Запланировано'}`)
 removeAction('Удалить план',()=>forgetEntry(e))
 }
 function done(k){
 const e=entries[k];if(!e.plan||e.day>today)return
 if(e.meals){
 e.meals.forEach((g,j)=>{if(g)food.rows.push({day:e.day,m:e.meal,f:food.foods[j],g,src:e[2],planId:e.uid})})
 food.refresh();e.consumed=true
 }else e.trained=true
 e.plan=false;dialog.close();render()
 }
 function bar(n){
 if(!(n in sets)||!n&&!visible(2))return ''
 return `<button class="link routineLink" onclick="routines.open(${n})">${icon(24)}${n?'Шаблоны':'Шаблоны дня'}</button>`+entries.filter(e=>e.plan&&e[0]===n).map(e=>row(e,true)).join('')
 }
 return {bar,open,confirm,done}
})()
let priorWeek=0
function weekReport(){
 const dates=i=>habits.range(i?'2026-06-05':'2026-06-12',i?'2026-06-11':today)
 function totals(i){
 const ds=dates(i),log=money.log.filter(r=>ds.includes('2026-06-'+String(r[0]).padStart(2,'0')))
 const income=log.filter(r=>r[1]===1).reduce((s,r)=>s+r[2],0)
 const spending=log.reduce((s,r)=>s+(r[1]===0?r[2]:r[1]===3?-r[2]:0),0)
 const measures=collections.data[40].filter(r=>ds.includes(r[2])&&r[0]==='Шаги')
 const checks=entries.filter(e=>e[0]===9).flatMap(e=>ds.map(d=>habits.status(e,d))).filter(s=>s<3)
 const goal=log.filter(r=>r[6]===3||r[3]===3)
 return [log.length?spending:null,measures.length?Math.round(measures.reduce((s,r)=>s+r[1],0)/measures.length):null,checks.length?checks.filter(s=>!s).length:null,goal.length?goal.reduce((s,r)=>s+(r[6]===3?r[2]:-r[2]),0):null,log.length?income:null]
 }
 const a=totals(priorWeek),b=totals(1)
 return section('Сводка недели',tabs(['12–18 июня','5–11 июня'],priorWeek,'switchWeek')+[[4,'Расходы с возвратами',' ₽'],[40,'Шаги · среднее за записанные дни',''],[9,'Выполненные привычки',''],[4,'Изменение накоплений',' ₽'],[4,'Доходы',' ₽']].map(([n,t,u],i)=>visible(n)?`<button class="item" onclick="go(${n});${n===4?'money.go(2)':''}">${badge([35,40,9,46,36][i])}<span>${t}<small>${!priorWeek&&a[i]!=null&&b[i]!=null?'К прошлой неделе '+(a[i]>b[i]?'+':'')+(a[i]-b[i]).toLocaleString('ru')+u:''}</small></span><b>${a[i]==null?'Нет данных':a[i].toLocaleString('ru')+u}</b> ›</button>`:'').join('')+(visible(8)?link('Цели и следующие шаги',8):'')+link('Записи недели',1,dates(priorWeek)[6]))+section('Баланс времени',timeReview())
}
function switchWeek(i){priorWeek=i;timeWindow=1;render()}
function reviewDates(){return period===0&&priorWeek?['5–11 июня 2026','2026-06-05','2026-06-11','','Нет записей о новых навыках','']:periods[period]}

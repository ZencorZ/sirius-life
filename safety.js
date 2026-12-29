const safety=(()=>{
const names=['Базовая','Комфортная']
const fmt=x=>x.toLocaleString('ru',{maximumFractionDigits:2})
const rub=x=>fmt(x)+' ₽'
let saved=80000,card=0,months=6,mode=0
const fund=()=>saved+card
const div=p=>p==='Год'?12:p==='Квартал'?3:1
const base={Жильё:30000,Продукты:12000,Транспорт:2500,Кафе:0,Покупки:1500}
const required={Жильё:true,Продукты:true,Транспорт:true}
const config=new WeakMap()
function rows(){
 const a=Object.keys(base).map(k=>({key:k,title:k==='Жильё'?'Аренда':k,min:base[k],usual:money.limits[k]-(k==='Жильё'?money.utility:0),must:required[k]}))
 a.splice(1,0,{title:'Коммунальные услуги',min:money.utility,usual:money.utility,must:true,locked:'Платёж 22 июня'},{title:'Рассрочка · ноутбук',min:money.instalment,usual:money.instalment,must:true,locked:'До ноября 2026 включительно'})
 collections.data[43].forEach((r,i)=>{
 const c=config.get(r),must=c?.must??(i===0),min=c?.min??(must?r[1]:0)
 a.push({title:r[0],sub:r,index:i,must,min:Math.min(min,r[1]),usual:r[1],period:r[3]})
 })
 return a
}
function totals(){
 const data=rows()
 return ['min','usual'].map(k=>data.reduce((s,r)=>s+r[k]/div(r.period),0))
}
function runway(amount,expense){
 return Number.isFinite(amount)&&amount>=0&&Number.isFinite(expense)&&expense>0?amount/expense:null
}
function horizon(i){
 const cost=totals()[i],n=runway(fund(),cost)
 if(n===null)return '<p>Уточните месячные расходы</p>'
 const until=new Date(Date.UTC(2026,5+Math.floor(n),18+Math.round(30*(n%1))))
 const end=n===0?'Резерв пуст':until.toLocaleDateString('ru',{month:'long',year:'numeric',timeZone:'UTC'})
 return `<div class="runway"><small>${names[i]} · ${rub(cost)}/мес.</small><strong>${fmt(n)} мес.</strong><progress max="${Math.max(months,runway(fund(),totals()[0])||0,n)}" value="${n}"></progress><small>${n?'Ориентир · ':''}${end}</small></div>`
}
function summary(){
 return `<div class="safetyTop"><div><small>Финансовая подушка · без зарплаты</small><strong>${rub(fund())}</strong></div>${horizon(0)}${horizon(1)}</div>`
}
function overview(){
 return `<button class="bufferOverview" onclick="money.go(5)">${summary()}<span>Настроить →</span></button>`
}
function detail(){
 const target=Math.ceil(totals()[mode]*months)
 return section('Финансовая подушка',summary()+`<p>Оценка с 18 июня при нулевом доходе. Делим резерв на среднемесячные расходы. Сохраняем текущую нагрузку по рассрочке на весь срок для осторожной оценки.</p>
 <div class="pair"><div><h3>Где лежит резерв</h3>
 <p>Накопительный · ${rub(saved)}<br>Основная карта · ${rub(card)}</p>
 <button class="link" onclick="safety.allocate()">Выбрать суммы →</button>
 <small>Исключены портфель, поездка и ${rub(money.reserved)} на июньские платежи. Они уже обеспечены и повторно из подушки не вычитаются.</small></div>
 <div><h3>Цель · ${months} мес.</h3>${tabs(names,mode,'safety.setMode')}
 <label>На сколько месяцев<input type="range" min="1" max="24" value="${months}" onchange="safety.term(this.value)"></label>
 <b>${rub(target)} · ${target?fmt(Math.min(100,fund()/target*100))+'%':'Уточните расходы'}</b>
 <progress max="${target||1}" value="${fund()}"></progress>Ещё накопить · ${rub(Math.max(0,target-fund()))}</div></div>
 <button class="link" onclick="money.go(3)">Изменить расходы →</button>`)
}
function allocate(){
 const max=money.cardBalance()-money.reserved
 modal('Деньги в подушке',`<form id="allocation"><p>Выделите ликвидные средства. Баланс счетов не изменится.</p>
 <label>Из накопительного, ₽ · до 80 000<input type="number" required min="0" max="80000" value="${saved}"></label>
 <label>С основной карты, ₽ · до ${rub(max)}<input type="number" required min="0" max="${max}" value="${card}"></label>
 <small>Неиспользованная часть лимита накопительного останется без назначения. На карте выбранная сумма исключается из свободных денег.</small>
 <button class="primary">Сохранить</button></form>`)
 $('#allocation').onsubmit=e=>{e.preventDefault();const [a,b]=e.target.elements;saved=+a.value;card=+b.value;dialog.close();render()}
}
function budget(){
 const [low,high]=totals(),data=rows()
 const group=must=>data.map((r,i)=>!!r.must!==must?'':`<button class="needRow" onclick="safety.edit(${i})"><span>${r.title}<small>${r.locked||(r.period?rub(r.usual)+' · '+r.period:'Лимит бюджета')}</small></span><b>${rub(r.min/div(r.period))}</b><b>${rub(r.usual/div(r.period))}</b></button>`).join('')
 return section('Сколько нужно в месяц',`<div class="safetyTop"><div><small>Базовая · экономия</small><strong>${rub(low)}</strong></div><div><small>Комфортная · как обычно</small><strong>${rub(high)}</strong></div><div><small>Можно сократить</small><strong>${rub(high-low)}</strong></div></div>
 <details><summary>На чём сэкономить</summary>${data.filter(r=>r.usual>r.min).map(r=>`<p>${r.title} · ${r.min?'сократить на':'убрать'} ${rub((r.usual-r.min)/div(r.period))}</p>`).join('')||'Разницы нет'}</details>
 <small>Обычная сумма уже включает минимум. Квартальные платежи делим на 3, годовые на 12. Нажмите строку для изменения.</small>
 ${[true,false].map(m=>`<div class="needRow"><b>${m?'Обязательные':'По желанию'}</b><small>Минимум</small><small>Обычно</small></div>${group(m)}`).join('')}
 <button class="link" onclick="collections.edit(43)">＋ Регулярный расход</button>
 <small>Регулярные расходы общие с «Покупками и подписками». Факт списаний учитывается отдельно.</small>`,jumpSafe())
}
function jumpSafe(){return '<button class="link" onclick="money.go(5)">Подушка →</button>'}
function edit(i){
 const r=rows()[i]
 if(r.locked){
 if(r.title.startsWith('Рассрочка'))return money.go(4)
 const max=money.cardBalance()-card-money.instalment
 modal(r.title,`<form id="utility"><label>Обязательный платёж в месяц, ₽<input type="number" value="${r.usual}" min="1" max="${max}" required></label><p>На карте можно зарезервировать до ${rub(max)}. Изменятся платёж 22 июня и лимит жилья.</p><button class="primary">Сохранить</button></form>`)
 $('#utility').onsubmit=e=>{e.preventDefault();money.setUtility(+e.target.elements[0].value);dialog.close();render()}
 return
 }
 modal(r.title,`<form id="needEdit"><label>Категория<select><option ${r.must?'selected':''}>Обязательный расход</option><option ${!r.must?'selected':''}>По желанию</option></select></label>
 <label>Обычно, ₽ · ${r.period||'Месяц'}<input type="number" required min="0" max="99999999" step="0.01" value="${r.usual}"></label>
 <label>Минимум за тот же период, ₽<input type="number" required min="0" max="99999999" step="0.01" value="${r.min}"></label>
 <p role="alert"></p><button class="primary">Сохранить</button>${r.sub?`<button type="button" class="link" onclick="dialog.close();collections.edit(43,${r.index})">Период и дата →</button>`:''}</form>`)
 $('#needEdit').onsubmit=e=>{
 e.preventDefault()
 const [select,a,b]=e.target.elements,must=select.selectedIndex===0,usual=+a.value,min=+b.value
 if(r.sub&&!usual){$('#needEdit p').textContent='Укажите обычную сумму платежа больше нуля';return}
 if(min>usual||must&&!min){$('#needEdit p').textContent='Минимум не может превышать обычную сумму. Для обязательных расходов укажите минимум больше нуля.';return}
 if(r.sub){r.sub[1]=usual;config.set(r.sub,{min,must})}
 else{money.limits[r.key]=usual+(r.key==='Жильё'?money.utility:0);base[r.key]=min;required[r.key]=must}
 dialog.close();render()
 }
}
function replace(old,next){
 if(!old)return
 const prev=config.get(old)
 if(prev)config.set(next,{must:prev.must,min:prev.min===old[1]?next[1]:Math.min(next[1],prev.min*div(next[3])/div(old[3]))})
}
return {overview,detail,budget,allocate,edit,totals,runway,replace,get card(){return card},get saved(){return saved},term:v=>{months=+v;render()},setMode:i=>{mode=i;render()}}
})()

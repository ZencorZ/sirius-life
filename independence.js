const independence=(()=>{
// The scenario starts after the last day of December 2026. The ledger is an independent demo snapshot.
const startYear=2026
const goal={auto:true,draw:3,basis:-1,budget:60000,capital:200000,source:1,net:13,inflation:8,month:12,year:2045}
const cash=x=>Math.round(x).toLocaleString('ru-RU')+' ₽'
const monthNames=Array.from({length:12},(_,i)=>new Date(2026,i,1).toLocaleString('ru',{month:'long'}))
const desired=()=>goal.basis<0?goal.budget:safety.totals()[goal.basis]
let chosen=new Map([['p0',null],['p1',null],['p2',null],['a5',null]])
function part(x){
 if(!goal.source||!chosen.has(x.id))return 0
 return Math.min(x.available,chosen.get(x.id)??x.available)
}
const holdings=()=>money.registry().filter(x=>chosen.has(x.id))
const cashAssigned=()=>holdings().filter(x=>x.account!=null&&x.account!==3&&x.group<0).reduce((s,x)=>s+part(x),0)
const capital=()=>goal.source?holdings().reduce((s,x)=>s+part(x),0):goal.capital
function choose(){
 const rows=money.registry()
 const picker=x=>`<div class="sourceRow" data-source="${x.id}"><label><input type="checkbox" ${chosen.has(x.id)?'checked':''} ${!x.available&&!chosen.has(x.id)?'disabled':''}><span>${x.title}<small>Доступно ${cash(x.available)}${x.available<x.amount?x.account===3?' · см. Накопления':' · есть резерв':''}</small></span></label>
 <div><select aria-label="Доля · ${x.title}"><option value="all">Всё</option><option value="part" ${chosen.get(x.id)!=null?'selected':''}>Часть, ₽</option></select>
 <input type="number" step="0.01" min="0.01" data-available="${x.available}" max="${Math.max(x.available,chosen.get(x.id)??0)}" aria-label="Сумма · ${x.title}" value="${chosen.get(x.id)??x.available}"></div></div>`
 modal('Деньги для FIRE',`<form id="sourcesForm"><small>Выберите доступные деньги. Подушка, платежи и Алтай исключены. Отмеченные суммы на картах и в наличных уменьшают свободный остаток.</small>
 <h3>Инвестиции</h3>${rows.filter(x=>x.group>=0).map(picker).join('')}
 <h3>Карты и сбережения</h3>${rows.filter(x=>x.group<0).map(picker).join('')}
 <small>«Всё» следует за остатком. Фиксированная часть ограничена доступными деньгами. Можно снять все отметки.</small>
 <div class="sourceFooter"><b id="sumSelected"></b><button class="primary">Сохранить</button></div></form>`)
 const f=$('#sourcesForm')
 function refresh(){
 const selected=new Map()
 let sum=0
 for(const el of f.querySelectorAll('.sourceRow')){
 const [box,input]=el.querySelectorAll('input'),select=el.querySelector('select')
 const enabled=box.checked,partial=select.value==='part'
 el.lastElementChild.hidden=!enabled;input.disabled=input.hidden=!enabled||!partial;input.required=!input.disabled
 if(enabled){
 selected.set(el.dataset.source,partial?+input.value:null)
 sum+=partial?Math.min(+input.dataset.available,Math.max(0,+input.value)):+input.dataset.available
 }
 }
 $('#sumSelected').textContent='Итого '+cash(sum)
 return selected
 }
 f.oninput=refresh;refresh()
 f.onsubmit=e=>{e.preventDefault();chosen=refresh();goal.source=1;dialog.close();render()}
}
function sources(){
 return `<section class="strategySources"><div class="row"><h2>Мои деньги для FIRE</h2><button class="link" onclick="independence.choose()">Выбрать →</button></div>
 <strong>${cash(capital())}</strong>
 ${goal.source?holdings().map(x=>`<div class="strategyLine">${badge(x.account==null?21:4)}<span>${x.title}<small>${chosen.get(x.id)==null?'Весь доступный остаток':'Часть · до '+cash(chosen.get(x.id))}</small></span><b>${cash(part(x))}</b></div>`).join('')||'<p>Выберите счета и позиции, чтобы отслеживать накопления.</p>':'<small>Пример вручную. Остатки счетов не прибавляются.</small>'}
 <button class="link" onclick="money.go(5)">Проверить подушку →</button></section>`
}

function model(){
 const budget=desired(),have=capital(),r=goal.net/100,i=goal.inflation/100
 const n=(goal.year-startYear-1)*12+goal.month
 if(!(n>0&&budget>0&&have>=0))return {error:'Уточните срок, расходы и сумму накоплений.'}
 const real=(r-i)/(1+i),rate=goal.auto?real:goal.draw/100
 if(rate<=0)return {error:'После инфляции дохода на расходы не остаётся. Автоматический расчёт цели невозможен. Со своей ставкой можно рассмотреть расходование капитала.'}
 const target=budget*12/rate
 const future=target*(1+i)**(n/12)
 const monthly=Math.expm1(Math.log1p(r)/12)
 const growth=(1+r)**(n/12)
 const factor=monthly===0?n:Math.expm1(n*Math.log1p(monthly))/monthly
 const payment=Math.max(0,Math.ceil((future-have*growth)/factor))
 return {budget,have,target,future,payment,n,r,i}
}
function outcome(){
 const {error,budget,have,target,future,payment,n,r,i}=model()
 if(error)return `<div class="bankBanner"><div class="eyebrow">${icon(8)} Финансовая независимость</div><h2>Пересмотрите условия</h2><p>${error}</p></div>`
 const when=monthNames[goal.month-1]+' '+goal.year
 const pct=Math.min(100,100*have/target)

 return `<div class="bankBanner goalSky"><div class="eyebrow">${icon(8)} Финансовая независимость</div>
 <small>Моя цель в сегодняшних деньгах</small><strong id="capitalToday">${cash(target)}</strong>
 <p>План расходов — <b>${cash(budget)} в месяц</b></p>
 <div class="goalBar"><i style="width:${pct}%"></i></div>
 <div class="row"><span>Есть ${cash(have)}</span><b>${pct.toLocaleString('ru',{maximumFractionDigits:2})}%</b></div>
 <small>Осталось ${cash(Math.max(0,target-have))} в ценах сегодня</small>
 <div class="bankActions fireShortcuts"><button onclick="document.querySelector('#firePlan').scrollIntoView({block:'center'})">Изменить цель</button><button onclick="independence.choose()">Выбрать активы</button></div></div>
 <section class="payPanel"><div class="eyebrow">${icon(24)} ${when}</div>
 <small>Откладывать каждый месяц</small><strong id="pay">${cash(payment)}</strong>
 <p>${payment?'Одинаковая сумма в конце каждого месяца с января 2027 года.':have>=target?'Цель достигнута по условиям сценария.':'По сценарию накоплений хватит без пополнений.'}</p>
 <div class="equivalent">К выбранному сроку <b id="futureCapital">≈ ${cash(future)}</b><small>Та же цель с учётом роста цен на ${goal.inflation}% в год.</small></div>
 <small>${payment>budget?'Взнос выше желаемого дохода. Попробуйте более позднюю дату.':''}</small></section>
 `
}
const percent=x=>x.toLocaleString('ru',{maximumFractionDigits:4})
function spending(){
 const real=(goal.net-goal.inflation)/(1+goal.inflation/100)
 const rate=goal.auto?real:goal.draw,delta=real-rate
 const {error,budget,future}=model()
 if(error)return '<p>Ожидаемая реальная доходность '+percent(real)+'% в год.</p>'
 const risk=delta< -1e-8
 return `<small>В сегодняшних деньгах</small><strong>${cash(budget)} в месяц</strong>
 <small>${cash(budget*12)} в год · около ${cash(future*rate/100/12)} в месяц в ценах на конец выбранного срока.</small>
 <p>После инфляции ожидается <b>${percent(real)}%</b> в год. Изъятие — <b>${percent(rate)}%</b>.</p>
 <div class="drawStatus ${risk?'drawRisk':''}">${risk?'Изъятие выше доходности на '+percent(-delta)+' п. п. Реальная стоимость капитала будет снижаться при таких условиях.':delta>1e-8?'Запас в первый год — '+percent(delta)+' п. п. после инфляции.':'Вся ожидаемая реальная доходность уходит на расходы. Запаса нет.'}</div>`
}
function drawPanel(){
 return `<section class="drawPanel"><div><h2>После достижения цели</h2>
 <p>Какую часть начального капитала тратить за год?</p>
 <div class="drawButtons">${[0,2.5,3,3.5,4,-1].map(x=>`<button type="button" data-draw="${x}" aria-pressed="${x===0?goal.auto:x<0?!goal.auto&&![2.5,3,3.5,4].includes(goal.draw):!goal.auto&&goal.draw===x}" onclick="independence.draw(${x})">${x===0?'Авто':x<0?'Своя':percent(x)+'%'}</button>`).join('')}</div>
 <label id="customDraw" ${goal.auto||[2.5,3,3.5,4].includes(goal.draw)?'hidden':''}>Изъятие за год, %<input type="number" required min="0.01" max="100" step="0.01" value="${goal.draw}" oninput="independence.draw(-2)"></label>
 <small>Авто берёт ожидаемую доходность после инфляции. Первое снятие через год после цели. Сумма растёт с ценами каждый год. Это сценарий без гарантий.</small></div>
 <div id="drawResult" aria-live="polite">${spending()}</div></section>`
}
function draw(x){
 const input=$('#customDraw input')
 if(x!==-2){
 goal.auto=x===0
 if(x>0)goal.draw=x
 input.value=goal.draw
 $('#customDraw').hidden=x>=0
 document.querySelectorAll('[data-draw]').forEach(b=>b.setAttribute('aria-pressed',+b.dataset.draw===x))
 if(x<0){input.focus();input.select()}
 }
 if(!goal.auto&&input.validity.valid)goal.draw=input.valueAsNumber
 update($('#firePlan'))
}
function options(a,x,offset=0){return a.map((s,i)=>`<option value="${i+offset}" ${x===i+offset?'selected':''}>${s}</option>`).join('')}
function field(title,key,min,max,step=1){
 return `<label>${title}<input required type="number" name="${key}" value="${goal[key]}" min="${min}" max="${max}" step="${step}"></label>`
}
function plan(){
 return `<div id="fireOutcome" aria-live="polite">${outcome()}</div>
 ${drawPanel()}
 <div class="strategyGrid">${sources()}
 <section><form id="firePlan" onsubmit="return false" oninput="independence.update(this)">
 <h2>Как хочу жить</h2>
 <div class="choiceSet">${['Своя сумма','Базово','Комфортно'].map((t,k)=>`<button type="button" aria-pressed="${goal.basis===k-1}" onclick="independence.basis(${k-1})">${t}</button>`).join('')}</div>
 ${goal.basis<0?field('Хочу в месяц, ₽','budget',1,1e9):`<button type="button" class="link" onclick="money.go(3)">Из бюджета · ${cash(desired())} в месяц →</button>`}
 <div class="strategyDate"><label>Месяц цели<select name="month">${options(monthNames,goal.month,1)}</select></label>${field('Год цели','year',2027,2099)}</div>
 <details><summary>Условия · доход ${goal.net}% и инфляция ${goal.inflation}%</summary>
 ${field('Доходность за год после налогов и комиссий, %','net',0,100,.01)}
 ${field('Рост цен за год, %','inflation',0,100,.01)}
 <label>Источник капитала<select name="source">${options(['Только ручной пример','Выбранные активы'],goal.source)}</select></label>
 ${goal.source?'':field('Пример накоплений, ₽','capital',0,1e12)}
 <small>Сценарий на 31 декабря 2026 года. Ставки и цены могут меняться. Расчёт не меняет баланс.</small></details>
 <details><summary>Как рассчитано</summary><p>Первое изъятие — через год после цели. Его месячный эквивалент задан в сегодняшних ценах. Годовые расходы делим на ставку изъятия. Авто использует реальную доходность (доходность − инфляция) / (1 + инфляция). Ставка задаёт долю исходного капитала в сегодняшних ценах. Первое снятие включает рост цен за первый год, далее индексируем сумму ежегодно. Месяц — одна двенадцатая годовой суммы. Для будущей суммы учитываем рост цен до конца выбранного месяца.</p><p>До цели реинвестируем весь доход. Месячная ставка m = (1 + годовая ставка) в степени 1/12 минус 1. За n месяцев вычитаем из будущей цели накопления с приростом и делим остаток на ((1 + m) в степени n − 1) / m. Ставки выражены долями единицы.</p></details>
 </form></section></div>`
}
function update(form){
 const changed=goal.source!==+form.elements.source.value
 for(const e of form.elements)if(e.name&&e.validity.valid)goal[e.name]=+e.value
 if(changed){render();document.querySelector('#firePlan details').open=true;return}
 form.querySelector('summary').textContent=`Условия · доход ${goal.net}% и инфляция ${goal.inflation}%`
 const issue=!goal.auto&&!$('#customDraw input').validity.valid?'Укажите от 0,01 до 100% с точностью до сотых.':!form.checkValidity()?'Проверьте сумму, срок и условия цели.':''
 $('#fireOutcome').innerHTML=issue?'<p role="alert">'+issue+'</p>':outcome()
 $('#drawResult').innerHTML=issue||spending()
 if(!goal.source)$('.strategySources strong').textContent=cash(capital())
}

function card(){
 const {error,target,have}=model()
 return visible(4)?`<button class="item" onclick="go(4);money.go(9)">${badge(8)}<span>Финансовая независимость <em class="fireTag">FIRE</em><small>${error?'Проверить условия':cash(have)+' из '+cash(target)+' в сегодняшних деньгах'}</small></span>›</button>`:''
}
return {draw,selected:id=>chosen.has(id),detach:id=>chosen.delete(id),plan,update,card,part,choose,capital,cashAssigned,basis:i=>{goal.basis=i;render()}}
})()

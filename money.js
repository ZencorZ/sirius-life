const money=(()=>{
const pages=['Обзор','Счета','Операции','Бюджет','Долги','Накопления','Календарь','Отчёты','Инвестиции','FIRE','Покупки и подписки']
const accounts=['Основная карта','Карта поездок','Наличные','Накопительный','Срочный вклад','Брокерский остаток']
const opening=[30000,6000,5000,110000,15000,5000],types=['Расход','Доход','Перевод','Возврат','Корректировка']
const limits={Жильё:42000,Продукты:17000,Кафе:5500,Транспорт:4500,Покупки:8000}
const cats=Object.keys(limits)
const log=[
 [18,0,860,0,'Кафе','Обед в кафе'],[18,0,380,0,'Кафе','Капучино'],
 [17,0,750,0,'Покупки','Цветы'],[16,3,500,0,'Покупки','Возврат за книгу'],
 [15,0,2000,1,'Транспорт','Проездной'],[14,4,250,2,'Сверка','Пересчёт наличных'],
 [12,2,10000,0,'Между счетами','Взнос на Алтай',3],
 [10,0,8760,0,'Продукты','Супермаркет'],[8,0,3000,0,'Покупки','Книги'],
 [6,0,30000,0,'Жильё','Аренда'],[5,1,90000,0,'Зарплата','Зарплата']]
// The dated timeline entries reference ledger records even when titles repeat.
entries.filter(e=>e[0]===4).forEach((e,i)=>{e.payment=log[i]})
log.push([18,1,500,4,'Проценты','Банк зачислил проценты'])
let utility=12000
const instalment=6000
const events=()=>[[20,'Рассрочка · ноутбук',-instalment],[22,'Коммунальные услуги',-utility],[25,'Зарплата',60000],...collections.june()].sort((a,b)=>a[0]-b[0])
const sum=a=>a.reduce((s,x)=>s+x,0),rub=x=>x.toLocaleString('ru')+' ₽'
const signed=r=>[0,2].includes(r[1])?-r[2]:r[2]
const balances=()=>opening.map((x,i)=>Math.round(x*100+sum(log.map(r=>Math.round(100*(r[3]===i?signed(r):r[6]===i?r[2]:0)))))/100)
const spend=c=>-sum(log.filter(r=>[0,3].includes(r[1])&&(!c||r[4]===c)).map(signed))
const income=()=>sum(log.filter(r=>r[1]===1).map(signed))
const total=()=>sum(balances()),debt=36000
let reserve=utility+instalment
const free=()=>sum(balances().filter((v,i)=>i<3||extraTypes.has(i)&&!isDeposit(i)))-reserve-safety.card-independence.cashAssigned()
let tab=0,filters=['','','',''],until=null,pace=1500
const pair=(a,b)=>'<div class="pair">'+a+b+'</div>'
const line=(s,v,sub='')=>'<div class="item"><span>'+s+(sub?'<small>'+sub+'</small>':'')+'</span><b>'+rub(v)+'</b></div>'
const meter=(s,v,max)=>'<div class="row"><b>'+s+'</b><small>'+rub(v)+' / '+rub(max)+'</small></div><progress max="'+max+'" value="'+Math.max(0,v)+'"></progress>'
const jump=(n,s)=>'<button class="link" onclick="money.go('+n+')">'+s+' →</button>'
const select=(title,a,attr='',value='')=>'<select aria-label="'+title+'" '+attr+'>'+a.map((s,i)=>a===accounts&&unavailable(i)?'':(!s?'':'<option value="'+i+'" '+(i===value?'selected':'')+'>'+s+'</option>')).join('')+'</select>'
function go(n){tab=+n;render();scrollTo(0,0)}
const classes=['Акции','Облигации','Фонды']
const colors=['#14766b','#5873ac','#ab663b','#8b5983','#627881']
const assets=[['Север',0,30000,34600],['Город · 2029',1,30000,29600],['Индекс',2,20000,21300]]
const value=()=>sum(assets.map(a=>a[3])),cost=()=>sum(assets.map(a=>a[2]))
const journal=[['1 июня · начало месяца',82000],['12 июня · оценка',84500],['18 июня · оценка',value()]]
const net=()=>total()+value()-debt
function position(i=-1){
 const a=assets[i],edit=!!a, funds=[balances()[0]-reserve-safety.card,balances()[broker]]
 modal(edit?a[0]:'Новая позиция',`<form id="assetForm">
 ${edit?line('Внесено',a[2]):`<label>Название<input name="title" maxlength="45" required></label><label>Класс актива${select('Класс',classes,'name="group"')}</label><label>Откуда взять деньги<select name="fund" onchange="this.form.elements.amount.max=this.selectedOptions[0].dataset.limit">${funds.map((v,j)=>`<option value="${j?broker:0}" data-limit="${v}">${accounts[j?broker:0]} · ${rub(v)}</option>`).join('')}</select></label><label>Сумма покупки, ₽<input required type="number" min="1" max="${Math.max(0,balances()[0]-reserve-safety.card)}" name="amount"></label><small>Деньги перейдут в новую позицию. Для FIRE её нужно выбрать отдельно.</small>`}
 <label>Текущая оценка, ₽<input required type="number" name="price" min="0" max="99999999" value="${edit?a[3]:''}"></label>
 <button class="primary">${edit?'Обновить оценку':'Перевести и добавить'}</button></form>`)
 if(edit&&a.purchase)removeAction('Отменить покупку и вернуть взнос',()=>undo(a.purchase))
 $('#assetForm').onsubmit=e=>{
 e.preventDefault()
 const f=new FormData(e.target),price=+f.get('price'),title=edit?a[0]:escapeText(f.get('title').trim())
 if(!title)return
 if(edit)a[3]=price
 else{
 const v=+f.get('amount')
 const from=+f.get('fund')
 if(v>funds[from===broker?1:0])return
 log.unshift([18,2,v,from,'Инвестиции','Пополнение · '+title,-1])
 assets.push(Object.assign([title,+f.get('group'),v,price],{purchase:log[0]}))
 }
 journal.push(['18 июня · '+title+(edit?' · оценка':' · взнос '+rub(+f.get('amount'))),value()])
 dialog.close();render()
 }
}
// Account slots never change. Securities have their own namespace, independent of account count.
const linked=new Set([4])
const broker=5
const isDeposit=i=>i>=4&&i!==broker&&(!extraTypes.has(i)||extraTypes.get(i)==="Вклад")
const depositTotal=()=>sum(balances().filter((v,i)=>isDeposit(i)))
const categories=[...classes,'Деньги у брокера','Банковские вклады']
const palette=['#217d75','#597bb5','#c37b46','#a66a95','#83a347']
function registry(){
 const b=balances()
 const bank=accounts.map((title,i)=>{
 const available=i===0?b[i]-reserve-safety.card:i===3?80000-safety.saved:b[i]
 return {id:'a'+i,title,amount:b[i],available:Math.max(0,available),group:i===broker?3:isDeposit(i)?4:-1,inside:i===broker||linked.has(i),account:i}
 })
 return bank.filter(x=>!unavailable(x.account)).concat(assets.map(([title,group,paid,amount],i)=>({id:'p'+i,title,group,paid,amount,available:amount,inside:true,position:i})).filter(x=>!assets[x.position].closed))
}
function linkDeposit(i){
 if(!isDeposit(i)||!accounts[i])return
 if(linked.has(i))linked.delete(i);else linked.add(i)
 dialog.close();render()
}
function manage(){
 modal('Вклады в портфеле',`<p>Отметьте счета для отображения в инвестициях. Остатки остаются на тех же счетах.</p>
 ${registry().filter(x=>x.group===4).map(x=>`<button class="item" data-link="${x.account}" aria-pressed="${x.inside}" onclick="money.linkDeposit(${x.account})">${badge(46)}<span>${x.title}<small>${rub(x.amount)}</small></span>${x.inside?'Убрать':'Включить'}</button>`).join('')}
 <button class="primary" onclick="money.newDeposit()">＋ Новый вклад</button>`)
}
function newDeposit(){
 dialog.close()
 modal('Новый вклад',`<form id="newDeposit">
 <label>Название счёта<input name="title" required maxlength="50" placeholder="Например, Вклад на год"></label>
 <label>Как поступили деньги?<select name="method"><option value="transfer">Перевод с основной карты</option><option value="opening">Остаток по выписке на 1 июня</option></select></label>
 <label>Сумма, ₽<input type="number" required min="0.01" max="999999999" step="0.01" name="balance"></label>
 <small>Начальный остаток добавляет в капитал только ранее неучтённые деньги. Для существующего счёта используйте привязку.</small><p role="alert"></p><button class="primary">Добавить в портфель</button></form>`)
 $('#newDeposit').onsubmit=e=>{
 e.preventDefault()
 const f=new FormData(e.target),title=escapeText(f.get('title').trim()),amount=+f.get('balance'),transfer=f.get('method')==='transfer'
 const fail=t=>$('#newDeposit p').textContent=t
 if(!title||accounts.some((s,i)=>!removed.has(i)&&s.toLowerCase()===title.toLowerCase()))return fail('Выберите другое название или привяжите существующий счёт.')
 if(transfer&&amount>balances()[0]-reserve-safety.card)return fail('Недостаточно денег на карте с учётом резервов.')
 const i=accounts.push(title)-1
 opening.push(transfer?0:amount);linked.add(i)
 if(transfer)log.unshift(identify([18,2,amount,0,'Между счетами','На вклад · '+title,i]))
 dialog.close();render()
 }
}
function send(i){
 dialog.close();add()
 $('#payment [name=kind]').value=2;fields()
 $('#payment [name=dest]').value=i
}
function portfolio(){
 const data=registry().filter(x=>x.inside).sort((a,b)=>a.group-b.group)
 const v=sum(data.map(x=>x.amount)),incomePaid=sum(log.filter(r=>r[1]===1&&linked.has(r[3])&&r[4]==='Проценты').map(signed))
 let start=0
 const mix=categories.map((name,k)=>{
 const amount=sum(data.filter(x=>x.group===k).map(x=>x.amount)),part=v?100*amount/v:0
 const stop=start+part,gradient=palette[k]+' '+start+'% '+stop+'%'
 start=stop
 return {name,amount,part,gradient}
 })
 const changes=journal.map(r=>r[1]),lo=Math.min(...changes),range=Math.max(...changes)-lo||1
 const pts=changes.map((x,i)=>i*300/(changes.length-1)+','+(76-64*(x-lo)/range)).join(' ')
 const count=data.filter(x=>x.group===4).length
 return `<div class="vault">
 <div class="bankBanner"><div class="eyebrow">${icon(21)} Инвестиции · 18 июня</div><small>Стоимость портфеля</small><strong id="holdingsTotal">${rub(v)}</strong>
 <div class="bankSplit"><div>Бумаги и деньги у брокера<b>${rub(value()+balances()[broker])}</b></div><div>Вклады<b>${count?rub(v-value()-balances()[broker]):'Не выбраны'}</b></div></div>
 <div class="bankActions"><button onclick="money.position()">＋ Позиция</button><button onclick="money.manage()">＋ Вклад</button><button onclick="money.send(5)">К брокеру</button></div></div>
 <section class="allocationPanel"><h2>Куда вложены деньги</h2><div class="allocationBody"><div class="wheel" style="background:conic-gradient(${v?mix.map(m=>m.gradient).join(','):'#dfe8e5 0 100%'})"><span>${data.length}<small>позиций</small></span></div>
 <div>${mix.map((m,i)=>`<div class="legendLine"><i style="background:${palette[i]}"></i><span>${m.name}<small>${m.amount?rub(m.amount):'Нет вложений'}</small></span><b>${m.amount?m.part.toLocaleString('ru',{maximumFractionDigits:1})+'%':'—'}</b></div>`).join('')}</div></div></section>
 <section class="holdings"><div class="row"><h2>Мои активы</h2><button class="link" onclick="independence.choose()">Выбор FIRE →</button></div>
 ${data.map(x=>`<button class="holding" data-holding="${x.id}" onclick="money.${x.account!=null?'account('+x.account+')':'position('+x.position+')'}"><span class="assetMark" style="color:${palette[x.group]}">${icon([21,34,19,4,24][x.group])}</span><span>${x.title}<small>${categories[x.group]}${independence.part(x)?' · FIRE '+rub(independence.part(x)):''}</small></span><span>${rub(x.amount)}${x.paid!=null?`<small>${x.amount>=x.paid?'+':''}${rub(x.amount-x.paid)}</small>`:''}</span></button>`).join('')}
 <small>Под стоимостью бумаг — разница с ценой покупки. Счета из этого списка уже входят в баланс.</small></section>
 <section class="performance"><h2>Как менялась стоимость бумаг</h2>
 <svg viewBox="0 0 300 85" class="marketLine" role="img" aria-label="История оценок ценных бумаг"><defs><linearGradient id="marketFill" x2="0" y2="1"><stop stop-color="#4aaf99" stop-opacity=".3"/><stop offset="1" stop-color="#4aaf99" stop-opacity=".02"/></linearGradient></defs><polygon fill="url(#marketFill)" points="0,85 ${pts} 300,85"/><polyline points="${pts}" fill="none" stroke="#197c6e" stroke-width="2.5"/></svg>
 <div class="row"><small>1 июня · ${rub(changes[0])}</small><small>18 июня · ${rub(value())}</small></div>
 ${line('Вложено в бумаги',cost())}${line('Изменение цены',value()-cost(),'С момента покупки, до продажи')}
 ${line('Получено по вкладам',incomePaid,'Зачислено в июне по выбранным счетам')}
 <details><summary>Оценки и взносы</summary><small>График по записям, включая пополнения. Рыночных котировок нет.</small>${journal.slice().reverse().map(([t,x])=>line(t,x)).join('')}</details></section></div>`
}

function overview(){
 const points=Array.from({length:18},(_,i)=>sum(opening)+sum(log.filter(r=>r[0]<=i+1&&(r[1]!==2||r[6]===-1)).map(signed)))
 const low=Math.min(...points),range=Math.max(...points)-low||1
 const path=points.map((x,i)=>i*20+','+(82-72*(x-low)/range)).join(' ')
 const chart=`<svg class="curve" viewBox="0 0 340 90" role="img" aria-label="Счета с 1 по 18 июня"><polygon points="0,90 ${path} 340,90" fill="#75e5cc" opacity=".15"/><polyline points="${path}" fill="none" stroke="#8de5cf" stroke-width="3"/></svg>`
 return pair(`<section class="wealth deep"><small>Чистый капитал · 18 июня</small><strong>${rub(net())}</strong><small>Активы ${rub(total()+value())} − долг ${rub(debt)}</small>${chart}<div class="row"><small>Счета · 1 июня<br>${rub(points[0])}</small><small>18 июня<br>${rub(total())}</small></div><button onclick="money.go(8)">Ценные бумаги · ${rub(value())} →</button></section>`,
 section('Свободно до зарплаты',`<div class="wealth"><strong>${rub(free())}</strong></div><p>${rub(Math.floor(free()/7))} в день · 18–24 июня</p>${line('На основной карте',balances()[0])}${line('Все счета',total())}${line('Вклады и брокерский остаток',depositTotal()+balances()[5])}${line('Накопительный счёт',balances()[3])}${line('Резерв платежей',reserve)}${independence.cashAssigned()?line('Выделено на FIRE',independence.cashAssigned()):''}${safety.card?line('Подушка на карте',safety.card):''}${jump(3,'Прогноз')}`,jump(1,'Счета')))+safety.overview()+flow()+
 pair(section('Бюджет июня',meter('Потрачено',spend(),sum(Object.values(limits)))+line('Остаток лимитов',sum(Object.values(limits))-spend())+jump(6,'Календарь'),jump(3,'План')),
 section('Алтай · 12 августа',meter('Накоплено',balances()[3]-80000,90000)+jump(5,'Внести на цель'),visible(8)?link('Карта целей',8):''))
}

const archived=new Set(),removed=new Set(),extraTypes=new Map()
const unavailable=i=>archived.has(i)||removed.has(i)
function changeAccount(i=-1){
 const fresh=i<0
 modal(fresh?'Добавить счёт':'Изменить счёт',`<form id="bankEdit"><label>Название<input required maxlength="50"></label>${fresh?'<label>Вид<select><option>Карта</option><option>Наличные</option><option>Сбережения</option><option>Вклад</option></select></label><label>Остаток на 1 июня, ₽<input type="number" min="0" max="999999999" required step=".01" value="0"></label><small>Только ранее неучтённые деньги. Если они уже на другом счёте, оставьте ноль и сделайте перевод. Вклад можно включить в портфель отдельно.</small>':'<small>Для изменения остатка запишите операцию.</small>'}<p role="alert"></p><button class="primary">Сохранить</button></form>`)
 const f=$('#bankEdit')
 if(!fresh)f.elements[0].value=accounts[i].replaceAll('&amp;','&').replaceAll('&lt;','<').replaceAll('&gt;','>')
 f.onsubmit=e=>{
 e.preventDefault()
 const title=escapeText(f.elements[0].value.trim())
 if(!title||accounts.some((t,k)=>k!==i&&!removed.has(k)&&t.toLowerCase()===title.toLowerCase()))return f.querySelector('p').textContent='Укажите уникальное название'
 if(fresh){extraTypes.set(accounts.length,f.elements[1].value);opening.push(+f.elements[2].value);accounts.push(title)}
 else accounts[i]=title
 dialog.close();render()
 }
}
function accountTools(i,v){
 const count=log.filter(r=>r[3]===i||r[6]===i).length,used=count||opening[i],fire=independence.selected('a'+i)
 dialog.insertAdjacentHTML('beforeend',`<button class="link" onclick="money.changeAccount(${i})">Изменить название</button><p>${count} операций${fire?' · выбран для FIRE':''}${linked.has(i)?' · в портфеле':''}</p>`)
 if([0,3,broker].includes(i))return dialog.insertAdjacentHTML('beforeend','<small>Опорный счёт демомодели. Используется для платежей, целей или покупки бумаг. Закрытие недоступно.</small>')
 if(v>0)return dialog.insertAdjacentHTML('beforeend',`<small>Перед закрытием переведите остаток на другой счёт.</small><button class="link" onclick="money.out(${i})">Перевести остаток →</button>`)
 removeAction((used?'Архивировать счёт с историей':'Удалить пустой счёт')+(fire||linked.has(i)?' и снять привязки':''),()=>{
 independence.detach('a'+i);linked.delete(i);(used?archived:removed).add(i)
 })
}
function out(i){
 dialog.close();add();$('#payment [name=kind]').value=2;$('#payment [name=source]').value=i;fields();$('#payment [name=amount]').value=balances()[i]
}
function undo(r){
 if(unavailable(r[3])||unavailable(r[6]))return alert('Сначала восстановите счёт из архива.')
 const i=log.indexOf(r)
 if(i<0)return
 log.splice(i,1)
 if(balances().some(v=>v<0)||balances()[0]<reserve+safety.card||balances()[3]<80000||spend(r[4])<0){
 log.splice(i,0,r);return alert('Отмена нарушит остаток, резерв или сумму возвратов. Сначала проверьте последующие операции.')
 }
 stats[4][0]=rub(-sum(log.filter(x=>x[0]===18&&[0,3].includes(x[1])).map(signed)))
 const e=entries.find(x=>x.payment===r)
 if(e)forgetEntry(e)
 if(r[6]===-1){
 const k=assets.findIndex(a=>a.purchase===r)
 if(k>=0){assets[k].closed=true;assets[k][2]=assets[k][3]=0;independence.detach('p'+k);journal.push(['18 июня · отмена покупки',value()])}
 }
}

function accountsView(){
 return pair(section('Остатки на счетах','<small>Откройте счёт, чтобы переименовать, удалить или архивировать его.</small><button class="primary" onclick="money.changeAccount()">＋ Добавить счёт</button>'+balances().map((v,i)=>unavailable(i)?'':'<button class="item" onclick="money.account('+i+')">'+badge(isDeposit(i)||i===3?46:i===broker?21:4)+'<span>'+accounts[i]+'<small>'+(extraTypes.get(i)|| (i>=4?'Вне свободных денег':i===3?'Подушка и цели':'Доступные средства'))+'</small></span><b>'+rub(v)+'</b> ›</button>').join('')+line('Всего',total())+'<button class="link" onclick="money.newDeposit()">＋ Добавить вклад</button>'+[...archived].map(i=>`<button class="item" onclick="money.restoreBank(${i})">Архив · ${accounts[i]} · Восстановить</button>`).join('')),
 section('Распределение',line('Резерв на платежи',reserve,'На основной карте')+line('Подушка',safety.saved+safety.card,'Накопительный и карта')+line('Вклады и брокерский остаток',depositTotal()+balances()[5],'Вне свободных денег')+line('Без назначения',80000-safety.saved-independence.part(registry().find(x=>x.account===3)),'Накопительный')+line('Алтай',balances()[3]-80000,'Накопительный')+line('В FIRE из карт и накоплений',independence.cashAssigned()+independence.part(registry().find(x=>x.account===3)))+line('Свободно',free()),jump(7,'Сверка')))
}
function account(i){
 let v=balances()[i]
 const extra=isDeposit(i)?`<small>Счёт по выписке. Проценты учитываются после зачисления.</small><button class="link" onclick="money.interest(${i})">Записать проценты →</button><button class="link" onclick="money.linkDeposit(${i})">${linked.has(i)?'Убрать из портфеля':'Включить в портфель'}</button>`:''
 modal(accounts[i],extra+(i>=4?`<button class="primary" onclick="money.send(${i})">Перевести с карты</button>`:'')+line('На 1 июня',opening[i])+line('Изменение',v-opening[i])+line('Остаток',v)+'<label>Сумма в демовыписке<input type="number" value="'+v+'" oninput="this.nextElementSibling.textContent=\'Разница: \'+(this.value-'+v+')+\' ₽\'"><small>Разница: 0 ₽</small></label><button class="link" onclick="money.forAccount('+i+')">Операции по счёту →</button>')
 accountTools(i,v)
}
function forAccount(i){dialog.close();filters=['','',i+1,''];go(2)}
function matches(){
 const [q,t,a,c]=filters
 return log.map((r,i)=>{
 if((t&&r[1]!==t-1)||(a&&![r[3],r[6]].includes(a-1))||(c&&r[4]!==cats[c-1])||![...r,types[r[1]],accounts[r[3]]].join(' ').toLowerCase().includes(q.trim().toLowerCase()))return ''
 return '<button class="item" onclick="money.detail('+i+')"><i class="movement kind'+r[1]+'">'+icon([35,36,37,38,12][r[1]])+'</i><span>'+r[5]+'<small>'+r[0]+' июня · '+types[r[1]]+' · '+accounts[r[3]]+'</small></span><b>'+(r[1]===2?'↔ '+rub(r[2]):rub(signed(r)))+'</b> ›</button>'
 }).join('')||'Ничего не найдено'
}
function detail(i){
 let r=log[i]
 modal(r[5],'<p>'+r[0]+' июня · '+r[4]+'</p>'+line(types[r[1]],signed(r),accounts[r[3]]+(r[6]!=null?' → '+(accounts[r[6]]||"Портфель"):'')))
 removeAction(r[6]===-1?'Отменить покупку и удалить позицию':'Отменить операцию',()=>undo(r))
}
function filter(i,x){filters[i]=i?+x:x;$('#ledger').innerHTML=matches()}
function transactions(){
 return section('Июнь 2026','<div class="filters"><input id="lookup" type="search" placeholder="Поиск операций" oninput="money.filter(0,this.value)">'+[types,accounts,cats].map((a,i)=>{let label=['Все типы','Все счета','Все категории'][i];return select(label,[label,...a.map((x,k)=>a===accounts&&removed.has(k)?'':x)],'onchange="money.filter('+(i+1)+',this.value)"',filters[i+1])}).join('')+'</div><div id="ledger">'+matches()+'</div>','<button class="link" onclick="money.reset()">Сбросить</button>')
}
function reset(){filters=['','','',''];go(2)}
function interest(i){dialog.close();add(i)}
function add(confirmed=false){
 modal('Операция · 18 июня','<form id="payment"><label>Сумма, ₽<input name="amount" required type="number" min="0.01" max="999999999" step="0.01" placeholder="0"></label><label>Тип'+select('Тип',types,'name="kind" onchange="money.fields()"')+'</label><label>Счёт'+select('Счёт',accounts,'name="source" onchange="money.fields()"')+'</label><div id="specific"></div><p role="alert"></p><button class="primary">Сохранить</button></form>')
 if(confirmed){
 $('#payment [name=kind]').value=1
 $('#payment [name=source]').value=confirmed
 $('#payment [name=kind]').disabled=true
 $('#payment [name=source]').disabled=true
 $('#payment .primary').textContent='Подтвердить зачисление'
 $('#payment [name=amount]').step='0.01'
 $('#payment [name=amount]').min='0.01'
 }
 fields()
 $('#payment').onsubmit=e=>{
 e.preventDefault()
 const f=new FormData(e.target),k=confirmed?1:+f.get('kind'),a=confirmed?confirmed:+f.get('source'),v=+f.get('amount'),to=k===2?+f.get('dest'):undefined
 const c=confirmed?'Проценты':f.has('category')?cats[+f.get('category')]:['','Доход','Между счетами','','Сверка'][k]
 const r=[18,k,v,a,c,types[k]+' · '+c,to]
 log.unshift(r)
 if(to===a||balances().some(x=>x<0)||balances()[0]<reserve+safety.card||balances()[3]<80000||spend(c)<0||!v){
 log.shift();$('#payment p').textContent='Проверьте разные счета, остатки с учётом резервов и сумму возврата.';return
 }
 entries.unshift(identify(Object.assign([4,'14:00',r[5],rub(signed(r))],{payment:r})))
 stats[4][0]=rub(-sum(log.filter(x=>x[0]===18&&[0,3].includes(x[1])).map(signed)))
 dialog.close();if(page===0)daily.saved(types[k]+' · '+rub(v),4);else reset()
 }
}
function fields(){
 const k=+$('#payment [name=kind]').value,a=+$('#payment [name=source]').value
 $('#specific').innerHTML=k===2?'Куда'+select('Куда',accounts,'name="dest"',a===0?accounts.findIndex((_,k)=>k>0&&!unavailable(k)):0):[0,3].includes(k)?'Категория'+select('Категория',cats,'name="category"'):''
 $('#payment input').min=k===4?-999999:$('#payment [name=kind]').disabled?0.01:1
}
const firstDay=+today.slice(-2),monthEnd=new Date(Date.UTC(+today.slice(0,4),+today.slice(5,7),0)).getUTCDate()
const planDate=n=>today.slice(0,8)+String(n).padStart(2,'0')
const beforeSalary=()=>events().find(([day,name,value])=>day>firstDay&&name==='Зарплата'&&value>0)?.[0]-1
function forecast(){
 const days=until-firstDay+1
 const changes=sum(events().filter(([day,,value,extra])=>day>=firstDay&&day<=until&&(value>0||extra)).map(e=>e[2]))
 const result=free()+changes-days*pace
 return `<div class="planResult"><small>${result<0?'Не хватит':'Останется свободно'} на конец ${until} июня</small><strong>${rub(Math.abs(result))}</strong><small>${days===1?firstDay:firstDay+'–'+until} июня включительно · ${days} ${days===1?'день':days<5?'дня':'дней'}</small></div>`+line('Свободно сейчас',free())+line('Доходы и платежи вне резерва',changes)+line('Повседневные траты',-days*pace)+'<small>Платежи из резерва уже учтены в свободном остатке.</small>'
}
function planPicker(){
 const preset=(n,text)=>`<button type="button" data-until="${n}" aria-pressed="${n===until}" onclick="money.predict(${n})">${text}<span>${n} июня</span></button>`
 const payday=beforeSalary()
 until??=payday>=firstDay?payday:monthEnd
 return `<div class="planPicker"><div>${payday>=firstDay?preset(payday,'До зарплаты'):''}${preset(monthEnd,'До конца месяца')}</div>
 <label>Последний день периода<input id="planUntil" type="date" required min="${today}" max="${planDate(monthEnd)}" value="${planDate(until)}" oninput="money.predict()"></label>
 <small>Прогноз с ${firstDay} июня. План есть только до конца июня 2026 года.</small>
 <label>Расходы в день, ₽<input id="planPace" type="number" min="0" step="any" required value="${pace}" oninput="money.predict()"></label>
 <div id="forecast" aria-live="polite">${forecast()}</div></div>`
}
function predict(n){
 const date=$('#planUntil'),cost=$('#planPace')
 if(n)date.value=planDate(n)
 if(date.validity.valid)until=+date.value.slice(-2)
 document.querySelectorAll('[data-until]').forEach(b=>b.setAttribute('aria-pressed',date.validity.valid&&+b.dataset.until===until))
 if(cost.validity.valid)pace=cost.valueAsNumber
 $('#forecast').innerHTML=!date.validity.valid?'Выберите дату с '+firstDay+' по '+monthEnd+' июня 2026 года.':!cost.validity.valid||!Number.isFinite(pace*(until-firstDay+1))?'Укажите расходы от 0 ₽.':forecast()
}
function budget(){
 return safety.budget()+pair(section('Июнь · факт и лимит',cats.map(c=>meter(c,spend(c),limits[c])).join('')+line('Остаток лимитов',sum(Object.values(limits))-spend())+jump(6,'Обязательные платежи')+line('Подписки в июне',-sum(collections.june().map(e=>e[2])))+jump(10,'Покупки и подписки')),
 section('Если тратить по плану',planPicker()))
}
function debts(){
 return pair(section('Ноутбук · рассрочка',meter('Выплачено',36000,72000)+line('Осталось',debt)+line('Резерв на 20 июня',instalment,'На основной карте')+jump(6,'Календарь')),
 section('График платежей',['июня','июля','августа','сентября','октября','ноября'].map((m,i)=>line('20 '+m,instalment,'После платежа '+rub(debt-instalment*(i+1)))).join('')))
}
function goals(){
 const saved=balances()[3]-80000
 return safety.detail()+pair(section('Алтай · 12 августа',collections.data[42].filter(r=>r[3]==='Алтай').map(r=>line(r[0],r[1],'Желание · не списано')).join('')+meter('Накоплено',saved,90000)+line('Осталось',Math.max(0,90000-saved))+'<p>План взносов · 25 июня и 25 июля</p>'+line('Каждый взнос',Math.ceil(Math.max(0,90000-saved)/2))),
 section('Назначение накоплений',collections.data[42].filter(r=>r[3]==='Резерв').map(r=>line(r[0],r[1],'Желание · не списано')).join('')+'<p>Первые 80 000 ₽ на накопительном счёте доступны для подушки. Сверх этой суммы деньги идут на Алтай.</p><button class="link" onclick="money.contribute()">Внести на Алтай →</button>'))
}
function contribute(){add();$('#payment [name=kind]').value=2;fields();$('#payment [name=dest]').value=3}
function calendar(){
 return section('По плану · июнь',events().map(([d,s,v,sub])=>line(d+' июня',v,s+(sub?' · подписка':' · ежемесячно'))).join('')+jump(3,'Прогноз')+collections.data[43].filter(r=>r[2]>'2026-06-30').map(r=>line(r[0],-r[1],format(r[2]))).join(''),jump(2,'Все операции →'))
}
function reports(){
 const adj=sum(log.filter(r=>r[1]===4).map(signed)),funding=sum(log.filter(r=>r[6]===-1).map(signed)),expected=sum(opening)+income()-spend()+adj+funding
 return pair(section('Расходы по категориям',cats.map(c=>line(c,spend(c))+'<progress aria-label="'+c+'" max="'+(spend()||1)+'" value="'+spend(c)+'"></progress>').join('')+'<h3>Динамика расходов</h3>'+line('Апрель',68000)+line('Май',71000)+line('1–18 июня',spend())),
 section('Сверка · 1–18 июня',line('Начало месяца',sum(opening))+line('Доходы',income())+line('Расходы',-spend())+line('Корректировки',adj)+line('В портфель',funding)+line('Остаток по операциям',expected)+line('Расхождение со счетами',Math.round((expected-total())*100)/100,'Если здесь ноль, остатки совпадают')+line('Изменение накопительного счёта',balances()[3]-opening[3])+line('Чистый капитал',net())+jump(1,'Проверить счета')))
}
function flow(){
 const inc=income(),out=spend(),max=Math.max(inc,out,1)
 return `<div class="flow"><div><small>Доходы · 1–18 июня</small><b>↗ ${rub(inc)}</b><progress max="${max}" value="${inc}"></progress></div><div><small>Расходы за вычетом возвратов</small><b>↘ ${rub(out)}</b><progress max="${max}" value="${out}"></progress></div><div><small>Доходы минус расходы</small><b>${rub(inc-out)}</b></div></div>`
}
function show(){
 return '<div class="fin fin'+tab+'"><div class="subnav">'+tabs(pages,tab,'money.go')+select('Раздел финансов',pages,'id="financeNav" onchange="money.go(this.value)"',tab)+'</div>'+(tab===7?flow():'')+[overview,accountsView,transactions,budget,debts,goals,calendar,reports,portfolio,independence.plan,()=>collections.show(42)][tab]()+([3,5].includes(tab)?jump(9,'Финансовая независимость'):'')+'</div>'
}
function restore(){
 if(tab===8||tab===9)return
 if(tab===5)document.querySelectorAll('.fin5 section>progress').forEach(p=>p.insertAdjacentHTML('beforebegin',design.ring(p.value,p.max)))

 document.querySelectorAll('.fin section h2').forEach((h,i)=>h.insertAdjacentHTML('afterbegin',icon([[4,21,8],[4,8],[1],[8,24],[4,24],[8,4],[24,1],[21,4],[4,8],[8,4],[4,24]][tab][i]||4)))
 if($('#lookup'))$('#lookup').value=filters[0]}
return {changeAccount,out,restoreBank:i=>{archived.delete(i);render()},registry,manage,newDeposit,linkDeposit,send,interest,free,limits,get utility(){return utility},setUtility(v){limits.Жильё+=v-utility;utility=v;reserve=utility+instalment},instalment,get reserved(){return reserve},cardBalance:()=>balances()[0],position,portfolioValue:()=>sum(registry().filter(x=>x.inside).map(x=>x.amount)),saved:()=>balances()[3]-80000,log,get events(){return events()},show,restore,go,account,forAccount,detail,filter,reset,add,fields,predict,contribute}
})()



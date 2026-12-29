// Recorded facts are independent of future calendar plans.
function archiveFacts(d){
 const rows=day(d).filter(e=>!e.plan&&(!e.scheduled||e[0]===2)&&e[0]!==9&&e[0]!==8&&(e[0]!==2||e[3]))
 const extra=habits.events(d).filter(e=>e[1].startsWith('✓ '))
 if(visible(22))food.rows.forEach((r,i)=>{if(r.day===d)extra.push([22,r.f[0],r.g+' г',()=>food.open(i)])})
 if(visible(4)&&d.startsWith('2026-06-')){
 const linked=new Set(rows.map(e=>e.payment).filter(Boolean))
 money.log.forEach((r,i)=>{
 if(r[0]!==+d.slice(-2)||linked.has(r))return
 const amount=(r[1]===0?'− ':r[1]===2?'↔ ':'')+r[2].toLocaleString('ru')+' ₽'
 extra.push([4,r[5],amount,()=>money.detail(i)])
 })
 }
 extra.push(...shifts.history(d))
 return {rows,extra}
}
function archiveView(){
 const [y,m,d]=date.split('-').map(Number)
 const iso=(yr,mo,n)=>new Date(Date.UTC(yr,mo-1,n)).toISOString().slice(0,10)
 const change=(yr,mo)=>iso(yr,mo,Math.min(d,new Date(Date.UTC(yr,mo,0)).getUTCDate()))
 const options=(a,v)=>a.map(([n,t])=>`<option value="${n}" ${n===v?'selected':''}>${t}</option>`).join('')
 const bar=`<div class="archBar"><button aria-label="Предыдущий месяц" onclick="go(1,'${change(y,m-1)}')" ${y===1900&&m===1?'disabled':''}>‹</button>
 <select aria-label="Месяц" onchange="go(1,this.value)">${options('Январь Февраль Март Апрель Май Июнь Июль Август Сентябрь Октябрь Ноябрь Декабрь'.split(' ').map((t,i)=>[change(y,i+1),t]),date)}</select>
 <select aria-label="Год" onchange="go(1,this.value)">${options(Array.from({length:200},(_,i)=>[change(2099-i,m),2099-i]),date)}</select>
 <button aria-label="Следующий месяц" onclick="go(1,'${change(y,m+1)}')" ${y===2099&&m===12?'disabled':''}>›</button></div>`
 let grid='Пн Вт Ср Чт Пт Сб Вс'.split(' ').map(t=>'<small>'+t+'</small>').join('')+'<i></i>'.repeat((new Date(Date.UTC(y,m-1,1)).getUTCDay()+6)%7)
 for(let i=1;i<=new Date(Date.UTC(y,m,0)).getUTCDate();i++){
 const key=iso(y,m,i),{rows:records,extra}=archiveFacts(key),mark=records.some(e=>e[0]===3)?'archiveJournal':records.length||extra.length?'record':''
 grid+=`<button aria-label="${format(key)}${mark?' · есть записи':''}" aria-pressed="${key===date}" class="${mark} ${key===today?'now':''}" onclick="go(1,'${key}');if(innerWidth<760)document.querySelector('.archiveDay').closest('section').scrollIntoView({block:'start'})">${i}</button>`
 }
 const dates=[...new Set(active().filter(e=>e[0]===3&&!e.scheduled).map(e=>e.day||today))].sort().reverse()
 const {rows,extra}=archiveFacts(date)
 const feed=rows.map(e=>row(e,true)).join('')+extra.map(([n,t,s],i)=>`<button class="item" onclick="archiveFacts(date).extra[${i}][3]()">${badge(n)}<span>${t}<small>${s}</small></span>›</button>`).join('')
 return '<div class="pair"><div>'+section('По дням',bar+'<div class="archGrid">'+grid+'</div><small><b style="color:#99567f">●</b> Дневник　● Другие записи</small>'+(visible(24)?link('Весь календарь',24,date):''),link('Сегодня',1))+
 (dates.length?'<details class="recent"><summary>Даты из дневника</summary>'+dates.map(k=>link(format(k),1,k)).join('')+'</details>':'')+'</div>'+section(format(date),'<div class="archiveDay">'+feelings.label(date)+(feed||'<p>За этот день записей нет</p>')+'</div>')+'</div>'
}
const roadmap=(()=>{
 const goals=entries.filter(e=>e[0]===8),steps=[[],['Чтение перед сном']].map(a=>a.map(t=>entries.find(e=>e[2]===t)))
 goals[0].deadline='2026-08-12'
 goals[1].deadline='2026-12-31'
 const choices=()=>tasksHub.all().filter(e=>!e.workTask&&visible(2)&&!e[3]).concat(day(today).filter(e=>e[0]===9))
 function attach(i){
 const pool=choices().filter(e=>!steps[i].includes(e)&&!tasksHub.linked(i).includes(e))
 modal('Связать с целью',pool.map((e,k)=>`<button class="item" data-step="${k}">${badge(e[0])}<span>${e[2]}</span>＋</button>`).join('')||'Все доступные шаги уже связаны')
 dialog.querySelectorAll('[data-step]').forEach(b=>b.onclick=()=>{const e=pool[b.dataset.step];if(e[0]===2)e.goal=i;else steps[i].push(e);dialog.close();render()})
 }
 function books(){
 modal('Книги за 2026 год','<form><label>Прочитано<input required type="number" min="0" max="20" value="'+goals[1][4]/5+'"></label><button class="primary">Сохранить</button></form>')
 dialog.querySelector('form').onsubmit=e=>{e.preventDefault();let n=+e.target.querySelector('input').value;goals[1][3]=n+' из 20';goals[1][4]=n*5;dialog.close();render()}
 }
 function card(i){
 const book=i===1,amount=book?goals[1][4]/5:money.saved(),max=book?20:90000
 const links=tasksHub.linked(i).concat(steps[i].filter(e=>entries.includes(e))).filter(e=>visible(e[0]))
 const next=links.find(e=>!e[3])
 const action=book?'roadmap.books()':'go(4);money.go(5)'
 return section(goals[i][2],`<small>До ${format(goals[i].deadline)} · ${book?'вернуть вечернее чтение':'пройти Чуйский тракт'}</small>
 ${book||visible(4)?`<button class="milestone" onclick="${action}">${badge(book?10:46)}<span>${book?'Прочитано':'На поездку'}<strong>${amount.toLocaleString('ru')} из ${max.toLocaleString('ru')} ${book?'книг':'₽'}</strong></span>${design.ring(amount,max)}</button><progress value="${amount}" max="${max}"></progress><button class="link" onclick="${action}">${book?'Обновить число книг':'Открыть накопления'} →</button>`:''}
 ${!book&&visible(19)?`<button class="item" onclick="project=1;go(19)">${badge(19)}<span>Подготовка похода<small>${tasksHub.flags(1).filter(Boolean).length} из ${tasksHub.flags(1).length} задач проекта</small></span>›</button>`:''}
 <h3>Следующий шаг</h3>
 ${next?`<button class="item" onclick="${next[0]===2?'tasksHub.edit('+next.uid+')':'habits.select('+entries.filter(e=>e[0]===9).indexOf(next)+')'}">${badge(next[0])}<span>${next[2]}</span>›</button>`:`<p>${amount>=max?'Цель достигнута':book?'Выбрать следующую книгу':'Пополнить накопления'}</p>`}
  ${steps[i].filter(e=>entries.includes(e)&&visible(9)).map(e=>`<button class="link" onclick="roadmap.detach(${i},${steps[i].indexOf(e)})">Отвязать · ${e[2]}</button>`).join('')}
  ${choices().some(e=>!links.includes(e))?`<button class="link" onclick="roadmap.attach(${i})">＋ Привязать шаг</button>`:''}`)
 }
 return {detach(i,k){if(confirm("Отвязать привычку от цели?")){steps[i].splice(k,1);render()}},attach,books,show:()=>'<h2>Карта целей</h2><p>Откройте результат, чтобы обновить его. Отметки задач общие с планами на день.</p><div class="pair">'+card(0)+card(1)+'</div>'+independence.card()+entries.filter(e=>e[0]===8&&!goals.includes(e)).map(e=>row(e,true)).join('')}
})()
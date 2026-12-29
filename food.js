const food=(()=>{
const foods=[
 ['Овсяная каша',110,4,3,17,200,'100001'],
 ['Йогурт с ягодами',90,5,2,13,150,'100002'],
 ['Рис с курицей',170,12,6,17,250,'100003'],
 ['Яблоко',50,0.4,0.3,12,120,'100004']]
const meals=['Завтрак','Обед','Ужин','Перекус'],labels=['ккал','Белки, г','Жиры, г','Углеводы, г'],goal=[2000,100,70,240]
const rows=[[today,0,foods[0],200],[today,1,foods[2],320],[today,3,foods[3],120],['2026-06-17',0,foods[1],150],['2026-06-17',2,foods[2],250]].map(([day,m,f,g])=>({day,m,f,g,src:'Демо-справочник'}))
let d=today,idx=-1,mode=0,meal=0,source=''
const fmt=x=>(Math.round(x*10)/10).toLocaleString('ru')
const values=(f,g)=>labels.map((_,i)=>f[i+1]*g/100)
const total=a=>a.reduce((v,r)=>values(r.f,r.g).map((n,i)=>v[i]+n),[0,0,0,0])
const onDay=x=>rows.filter(r=>r.day===x)
function selectDate(x){if(x){d=x;render()}}
function refresh(){
 const a=onDay(today)
 stats[22]=[a.length?'≈ '+fmt(total(a)[0])+' ккал':'Нет данных','За сегодня']
}
function show(){
 const a=onDay(d),sum=total(a)
 return `<div class="row"><input aria-label="Дата питания" type="date" value="${d}" onchange="food.selectDate(this.value)"><button class="link" onclick="food.selectDate(today)">Сегодня</button></div><div class="pair">`+
 section('Дневник питания',meals.map((s,i)=>`<div class="row mealLabel"><b>${icon([6,13,24,22][i])}${s}</b><button class="link" onclick="food.open(-1,${i})">＋ Добавить</button></div>`+a.filter(r=>r.m===i).map(r=>`<button class="item" onclick="food.open(${rows.indexOf(r)})"><span>${r.f[0]}<small>${fmt(r.g)} г · ${r.src}</small></span>≈ ${fmt(values(r.f,r.g)[0])} ккал ›</button>`).join('')).join(''))+
 section('Дневная цель',(a.length?`<div class="mealEnergy">${design.ring(sum[0],goal[0])}<div><b>≈ ${fmt(sum[0])} ккал</b><small>из ${goal[0]} ккал · за день</small></div></div>`:'')+'<small>Вымышленный пример · факт / цель</small>'+labels.map((s,i)=>`<div class="row"><b>${s}</b><span>${a.length?'≈ '+fmt(sum[i]):'Нет данных'} / ${goal[i]}</span></div>${a.length?`<small>${sum[i]>goal[i]?'Сверх цели':'Осталось'} ≈ ${fmt(Math.abs(goal[i]-sum[i]))}</small><progress style="accent-color:${['#b16635','#187769','#be852a','#6862a6'][i]}" max="${goal[i]}" value="${sum[i]}"></progress>`:''}`).join('')+'<h3>История записей</h3>'+[...new Set(rows.map(r=>r.day))].sort().reverse().map(x=>`<button class="item" onclick="food.selectDate('${x}')"><span>${format(x)}</span>≈ ${fmt(total(onDay(x))[0])} ккал</button>`).join(''))+'</div>'
}
function open(i=-1,m=0){
 idx=i;meal=rows[i]?.m??m;mode=0
 modal(i<0?'Добавить блюдо':'Изменить блюдо','<div id="editor"></div>')
 switchMode(0)
}
function switchMode(n){
 mode=n
 $('#editor').innerHTML=tabs(['Продукт','Штрихкод','ChatGPT'],mode,'food.switchMode')+'<div id="pick"></div><div id="portion"></div>'
 if(!n){
 $('#pick').innerHTML='<input placeholder="Поиск блюда" oninput="food.find(this.value)"><div id="found"></div><button class="link" onclick="food.choose(-1)">＋ Ввести вручную</button>'
 if(idx>=0)build(rows[idx].f,rows[idx].src,rows[idx].g)
 else find('')
 }else if(n===1){
 $('#pick').innerHTML='<small>Демо · без камеры. Пример кода 100002</small><input id="barcode" placeholder="Номер" oninput="food.scan(this.value)"><button class="link" onclick="food.scan(\'100002\')">Имитировать сканирование</button>'
 }else $('#pick').innerHTML=allowed(22)?'<p>Внешний ChatGPT · демо</p><button class="on" onclick="food.phrase()">«На обед был рис с курицей» →</button>':'<p>Для примера разрешите предложения в настройках ChatGPT для питания.</p><button class="link" onclick="dialog.close();settingsTab(2);go(12)">Настройки →</button>'
}
function phrase(){meal=1;build(foods[2],'ChatGPT · примерная оценка','')}
function find(q){
 $('#portion').innerHTML=''
 $('#found').innerHTML=foods.map((f,i)=>f[0].toLowerCase().includes(q.toLowerCase())?`<button class="item" onclick="food.choose(${i})">${f[0]}</button>`:'').join('')||'Нет совпадений'
}
function choose(i){
 $('#found').innerHTML=''
 build(foods[i]||['',0,0,0,0,100],i<0?'Ручной ввод':'Демо-справочник',100)
}
function scan(code){
 $('#barcode').value=code
 const f=foods.find(x=>x[6]===code)
 if(f)build(f,'Штрихкод '+code,f[5])
 else $('#portion').innerHTML='Код не найден. <button class="link" onclick="food.switchMode(0);food.choose(-1)">Ввести вручную</button>'
}
function build(f,src,g){
 source=src
 $('#portion').innerHTML=`<form id="dish" oninput="food.calc()"><small>${src} · ${format(rows[idx]?.day||d)}</small>
 <select aria-label="Приём пищи" name="meal">${meals.map((s,i)=>`<option value="${i}" ${meal===i?'selected':''}>${s}</option>`).join('')}</select>
 <input aria-label="Название блюда" name="title" placeholder="Название блюда" maxlength="65" required>
 <b>${mode===2?'Сколько весило блюдо?':'Количество'}</b><div class="nutri"><input required aria-label="Количество" name="qty" type="number" step="any" min="0.01" max="10000" value="${g}"><select name="unit" aria-label="Единица"><option value="1">Граммы</option><option value="2">Порции</option></select></div>
 <details ${!f[0]?'open':''}><summary>Изменить порцию и данные на 100 г</summary><div class="nutri">${[...labels,'Граммов в порции'].map((s,i)=>`<label>${s}<input required type="number" name="n${i}" step="any" min="${i===4?1:0}" max="10000" value="${f[i+1]}"></label>`).join('')}</div>
</details> <p id="calc"></p><button class="primary">Сохранить</button></form>`
 $('#dish [name=title]').value=decode(f[0])
 $('#dish').oninvalid=()=>$('#dish details').open=true
 $('#dish [name=unit]').onchange=e=>{if(e.target.value==='2')$('#dish details').open=true}
 if(idx>=0)removeAction('Удалить блюдо',()=>{const [r]=rows.splice(idx,1);if(r.planId&&!rows.some(x=>x.planId===r.planId)){const plan=entries.find(e=>e.uid===r.planId);if(plan)forgetEntry(plan)}refresh()})
 $('#dish').onsubmit=e=>{
 e.preventDefault()
 const r=calc()
 if(!r.f[0])return
 if(idx<0)rows.push(r);else Object.assign(rows[idx],r)
 d=r.day;refresh();dialog.close();if(page===0&&idx<0)daily.saved('Блюдо добавлено',22);else go(22)
 }
 calc()
}
function calc(){
 const a=new FormData($('#dish')),f=[escapeText(a.get('title').trim()),...Array.from({length:5},(_,i)=>+a.get('n'+i))]
 const g=+a.get('qty')*(a.get('unit')==='2'?f[5]:1)
 $('#calc').textContent=g?fmt(g)+' г · ≈ '+values(f,g).map((x,i)=>i?['','Б','Ж','У'][i]+' '+fmt(x)+' г':fmt(x)+' ккал').join(' · '):'Уточните вес перед подтверждением'
 return {day:rows[idx]?.day||d,f,g,src:source,m:+a.get('meal')}
}
refresh()
return {goal,foods,refresh,show,open,selectDate,switchMode,find,choose,scan,phrase,calc,rows,total,fmt}
})()

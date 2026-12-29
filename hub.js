modules.push(22)
names[22]='Питание';names[12]='Настройки'
paths[22]='M4 3v6q3 4 6 0V3M7 3v18M19 21V3q-6 4-5 10h5'
paths[23]='M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6'
paths[24]='M3 5h18v16H3zM3 10h18M8 3v4m8-4v4'
colors[22]='#b66332'
const escapeText=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
function decode(s){let t=document.createElement('textarea');t.innerHTML=s;return t.value}
let config=0,connected=false,access={},tiles=[4,6,22,9,2,40],hiddenTiles=new Set(),backup
const allowed=n=>connected&&visible(n)&&access[n]===2
function settingsTab(i){config=i;render()}
function moveItem(i,delta,home){
 const items=home?tiles:modules
 items.splice(i+delta,0,items.splice(i,1)[0]);render()
}
function order(items,home){
 return items.map((n,i)=>`<div class="item">${badge(n)}<span>${names[n]}</span><button aria-label="Выше" ${i?'':'disabled'} onclick="moveItem(${home?i:modules.indexOf(n)},-1,${home})">↑</button><button aria-label="Ниже" ${i===items.length-1?'disabled':''} onclick="moveItem(${home?i:modules.indexOf(n)},1,${home})">↓</button><input aria-label="${names[n]}" type="checkbox" ${(home?!hiddenTiles.has(n):visible(n))?'checked':''} onchange="toggleSection(${n},${home},this.checked)"></div>`).join('')
}
function toggleSection(n,home,on){
 const s=home?hiddenTiles:disabledModules
 if(on)s.delete(n);else s.add(n)
 render()
}
function snapshot(){
 const state=JSON.stringify({modules,tiles,shortcuts,hidden:[...disabledModules],off:[...hiddenTiles]})
 return state
}
function copyPrefs(){backup=snapshot();render()}
function recover(){
 const a=JSON.parse(backup);modules.splice(0,modules.length,...a.modules);tiles=a.tiles;shortcuts=a.shortcuts;hiddenTiles=new Set(a.off);disabledModules.clear();a.hidden.forEach(n=>disabledModules.add(n));render()
}
function prefs(){
 return tabs(['Модули','Главная','ChatGPT','Копии','Меню','Интеграции'],config,'settingsTab')+[
 ()=>shifts.settings()+groupedSettings(),
 ()=>section('Карточки «Сегодня»','<small>Скрытые модули не отображаются.</small>'+order(tiles,true)),
 ()=>section('Внешний ChatGPT · MCP',`<label class="item"><input type="checkbox" ${connected?'checked':''} onchange="connected=this.checked;render()">Имитировать подключение</label><p>Демо без передачи данных. Предложения требуют вашего подтверждения.</p>`+modules.map(n=>`<label class="row">${names[n]}<select style="width:175px" ${connected&&visible(n)?'':'disabled'} onchange="access[${n}]=+this.value">${['Нет доступа','Чтение','Предложения'].map((x,i)=>`<option value="${i}" ${access[n]===i?'selected':''}>${x}</option>`).join('')}</select></label>`).join('')),
 ()=>section('Настройки интерфейса','<p>Демо · копия порядка и видимости разделов существует до перезагрузки.</p><button class="link" onclick="modal(\'Экспорт · пример JSON\',\'<p style=&quot;overflow-wrap:anywhere&quot;>\'+snapshot()+\'</p>\')">Просмотреть экспорт</button><button class="primary" onclick="copyPrefs()">Создать копию</button>'+(backup?'<button class="link" onclick="recover()">Восстановить копию</button>':''))
,navSettings,sources.show][config]()
}
const inbox=['Купить билеты на поезд','Идея для фотоальбома']
function capture(){
 modal('Входящие','<textarea id="quick" rows="2" maxlength="250" placeholder="Мысль, задача или событие"></textarea><button class="primary" onclick="enqueue()">Сохранить</button>'+inbox.map((s,i)=>`<button class="item" onclick="routeItem(${i})"><span>${s}</span>›</button>`).join('')+(modules.some(n=>(n<12||n===34)&&visible(n))?'<button class="link" onclick="dialog.close();create()">Запись с датой →</button>':''))
}
function enqueue(){
 const s=$('#quick').value.trim();if(!s)return
 inbox.unshift(escapeText(s));dialog.close();render();capture()
}
function routeItem(i){
 dialog.close()
 const suggest=inbox[i]==='Купить билеты на поезд'?2:inbox[i]==='Идея для фотоальбома'?3:null
 const proposed=allowed(suggest)?suggest:null
 modal('Разобрать запись',`<p style="overflow-wrap:anywhere">${inbox[i]}</p><small>${proposed?'Внешний ChatGPT · демо предлагает «'+names[proposed]+'»':'Выберите раздел вручную'}</small><select id="destination"><option value="">Оставить во входящих</option>${[2,3,5,9,10,18,20,34].filter(visible).map(n=>`<option value="${n}" ${proposed===n?'selected':''}>${names[n]}</option>`).join('')}</select><button class="primary" onclick="distribute(${i})">Подтвердить</button>`)
 removeAction('Удалить из входящих',()=>inbox.splice(i,1))
}
function distribute(i){
 const n=+$('#destination').value
 if(n){
 if(n===5||n===10){
 const text=inbox[i]
 if(n===5)training(null,today,'14:00',decode(text));else activity.open(10,null,text)
 dialog.querySelector('form').addEventListener('submit',()=>{if(!dialog.open){inbox.splice(i,1);render()}})
 return
 }
 const s=inbox.splice(i,1)[0]
 if(n===18){jobs.push([s,'Входящие',18,0,false,'',['18 июня · Из входящих']]);view=0;filter=0}
 else if(n===20){library.push(['Из входящих',s,'Быстрая запись']);category=0;query=''}
 else addDay(today,[[n,'14:00',s]])
 }
 dialog.close();go(n||page)
}
function agenda(){
 const a=[...tasksHub.all().filter(e=>e.workTask).map((j,i)=>[j[2],18,(j[3]===3?'✓ ':'')+j[0],()=>editJob(i)]),...money.events.map(([d,s,v])=>[d,4,s+' · '+v+' ₽',()=>{go(4);money.go(6)}]),[21,19,'Поездка к озеру'],[23,5,'Тренировка на стадионе']]
 return a.filter(e=>visible(e[1])).sort((a,b)=>a[0]-b[0])
}
let picks=[]
function jumpPick(i){dialog.close();picks[i]()}
function universal(){
 modal('Поиск','<input id="everywhere" style="width:100%" placeholder="Запись, блюдо, проект…" oninput="lookupAll(this.value)"><div id="hits"></div>')
 $('#everywhere').focus()
}
function lookupAll(q){
 picks=[]
 let out=''
 function hit(n,s,fn){
 if(!visible(n)||!decode(s).toLowerCase().includes(q.trim().toLowerCase()))return
 out+=`<button class="item" onclick="jumpPick(${picks.push(fn)-1})"><span>${s}<small>${names[n]}</small></span>›</button>`
 }
 active().filter(e=>!e.payment&&!e.measureRef&&!e.material).forEach(e=>hit(e[0],e[2]+(typeof e[3]==='string'?' · '+e[3]:''),()=>readEntry(entries.indexOf(e))))
 jobs.forEach((j,i)=>hit(18,j[0]+' · '+j[1],()=>editJob(i)))
 projects.forEach((p,i)=>hit(19,p[0],()=>{project=i;go(19)}))
 library.forEach((l,i)=>hit(20,l[1]+' · '+l[2],()=>openMaterial(i)))
 money.log.forEach((r,i)=>hit(4,r[5]+' · '+r[2]+' ₽',()=>money.detail(i)))
 for(const n of [40,41,42,43])collections.data[n].forEach((r,i)=>hit(n>=42?4:n,r.join(' · '),()=>collections.edit(n,i)))
 food.rows.forEach((r,i)=>hit(22,r.f[0]+' · '+format(r.day),()=>food.open(i)))
 people.book.forEach((p,i)=>hit(25,p.name+' · '+p.group,()=>people.card(i)))
 inbox.forEach((s,i)=>hit(0,'Входящие · '+s,()=>routeItem(i)))
 $('#hits').innerHTML=q.trim()?out||'Совпадений нет':''
}
function balance(){
 const [,a,b]=reviewDates(),within=d=>d>=a&&d<=b
 const meals=food.rows.filter(r=>within(r.day))
 return '<div class="pair">'+(period?section('Баланс времени',timeReview()):'')+(visible(22)?section('Питание',meals.length?'Дней с записями · '+new Set(meals.map(r=>r.day)).size+'<p>По внесённым блюдам ≈ '+food.fmt(food.total(meals)[0])+' ккал</p>':'Нет данных',link('Дневник',22)):'')+'</div>'
}
function toolbar(){
 return `<div class="tools"><button onclick="calendarAll()">${icon(24)}Календарь</button><button onclick="capture()">＋ Входящие · ${inbox.length}</button></div>`
}



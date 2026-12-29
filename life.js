const $=s=>document.querySelector(s), dialog=$('dialog')
const names=['Сегодня','Хронология','Планы и заметки','Дневник','Финансы','Спорт','Сон','Медитация','Цели','Привычки','Обучение','Здоровье','Настроить модули']
const paths=[
'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
'M3 12a9 9 0 1 0 2-6L3 9m0-5v5h5m4-2v6l4 2',
'M20 12v8H4V4h11M9 10l3 3 9-10',
'M5 3h15v18H5z M8 3v18m4-13h5m-5 4h4',
'M20 7H4V5l14-3v5M4 7v13h16V7m1 5h-6v4h6z',
'M3 10v4m3-8v12m12-12v12m3-8v4M6 12h12',
'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
'M12 20Q2 20 2 9Q12 10 12 20Q22 20 22 9Q12 10 12 20M7 10Q8 6 12 3Q16 6 17 10',
'M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5 9-9',
'M21 11a9 9 0 1 1-6-8M8 11l4 4 9-11',
'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
'M12 21C-8 7 7-2 12 7c5-9 20 0 0 14M3 12h6l2-3 3 6 2-3h5',
'M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8zM13 15h4v4h-4z',
'M12 1Q13 11 23 12Q13 13 12 23Q11 13 1 12Q11 11 12 1',
'M4 12h16M12 4v16','M5 5l14 14M19 5 5 19','M5 12l5 5L19 7','M3 6h18M3 12h18M3 18h18']
const icon=n=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[n]+'"/></svg>'
const colors=['','','#bb7035','#8665a8','#177860','#c66639','#7062b6','#ab5482','#206da1','#247965','#a47426','#be5057']
const badge=n=>'<i style="color:'+colors[n]+'">'+icon(n)+'</i>'
function landscape(){
 let seed=127,rand=()=> (seed=seed*16807%2147483647)/2147483647
 let art='<svg class="land" viewBox="0 0 1000 240" preserveAspectRatio="none"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#b6d6d3"/><stop offset=".62" stop-color="#ffe3ba"/></linearGradient><linearGradient id="fog"><stop stop-color="#e0efe6"/><stop offset=".28" stop-color="#e0efe6"/><stop offset=".69" stop-color="#e0efe6" stop-opacity="0"/></linearGradient></defs><rect width="1000" height="240" fill="url(#sky)"/><circle cx="723" cy="90" r="52" fill="#fff3cd"/>'
 ;['#b2c7ba','#88afa6','#5b9390','#337471','#154c4c'].forEach((c,j)=>{
 let d='M0 245',trees=''
 for(let x=0;x<=1000;x+=2){
 let y=111+j*36+Math.sin(x/69+j)*24+Math.sin(x/29+j)*7+rand()*3-Math.max(0,x-740)*(.15+j*.084)
 d+='L'+x+' '+Math.round(y)
 if(j>1&&rand()<.52){let h=(rand()**3*16+3)*(j-1)*(x>875?1.8:.65)
 trees+='<path transform="translate('+x+' '+(y+5)+') scale('+h/20+')" d="M0-20l-3 9h1l-2 6h2l-3 6H5L2-5h2l-2-6h1Z"/>'}
 }
 art+='<g fill="'+c+'"><path d="'+d+'V245Z"/>'+trees+'</g>'
 })
 return art+'<rect width="1000" height="240" fill="url(#fog)"/><path stroke="#446464" fill="none" stroke-width="2" d="M557 68q6-2 11 4 4-7 11-7m8-16q5-1 8 3 4-5 9-5m-87 39q4-1 7 3 3-5 8-5"/></svg>'
}
const art=landscape(), today='2026-06-18',disabledModules=new Set()
let page=0,date=today
const data=[
[2,'09:00','Забрать заказ',true],[2,'16:00','Обсудить маршрут поездки'],[2,'18:30','Купить продукты'],[2,'21:00','Разобрать фото'],
[3,'13:40','Обед в парке','Взял с собой книгу и впервые за неделю никуда не спешил.'],
[4,'12:25','Обед в кафе','− 860 ₽'],[4,'08:35','Капучино','− 380 ₽'],
[5,'07:45','Пробежка у реки','4,8 км · 32 мин'],[6,'07:10','Ночной сон','23:28 — 07:10'],
[7,'07:20','Дыхательная практика','10 мин'],
[8,'11:00','Поход по Алтаю','Маршрут и ночёвки выбраны'],[8,'10:10','Прочитать 20 книг','8 из 20',40],
[9,'07:15','Стакан воды',true],[9,'08:20','Зарядка',true],[9,'20:30','Чтение перед сном'],
[10,'12:55','Основы фотографии','Урок 6 · Работа со светом',60],[11,'08:00','Пульс в покое','62 уд/мин']]
let nextRecordId=0
function identify(record){
 if(!record.uid)Object.defineProperty(record,'uid',{value:++nextRecordId})
 return record
}
const entries=data.map(a=>identify([...a]))
const sleepSample=entries.find(e=>e[0]===6)
sleepSample.startAt='2026-06-17T23:28Z'
sleepSample.minutes=(Date.parse(today+'T'+sleepSample[1]+'Z')-Date.parse(sleepSample.startAt))/60000
for(const e of entries.filter(e=>[5,7].includes(e[0])))e.minutes=Number(e[3].match(/(\d+) мин/)[1])
function addDay(day,rows){rows.forEach(a=>{if(window.journalReady)a.custom=true;a.day=day;entries.push(identify(a))})}
addDay('2026-06-17',[[3,'19:30','Вечер на набережной','Уличный музыкант играл у моста до самого заката.'],[5,'18:00','Прогулка · 6 км'],[4,'10:20','Цветы · 750 ₽']])
addDay('2026-06-16',[[10,'15:00','Урок композиции'],[7,'09:10','Утренняя тишина']])
addDay('2025-06-18',[[3,'17:35','Первый день у моря','Сняли велосипеды и доехали до старого маяка.'],[5,'16:10','Велопрогулка · 14 км']])
const stats={4:['1 240 ₽','Расходы за день'],5:['4,8 км','Пробежка'],6:[Math.floor(sleepSample.minutes/60)+' ч '+sleepSample.minutes%60+' мин','Ночной сон'],7:['10 мин','Дыхательная практика'],10:['6 из 10','Основы фотографии'],11:['62 уд/мин','В покое']}
const visible=n=>!disabledModules.has(n), active=()=>entries.filter(a=>visible(a[0])&&!a.consumed&&!a.inactive)
function menu(){document.body.classList.toggle('open')}
function go(n,d=today){$('#receipt')?.remove();document.body.classList.remove('open');page=n;date=d;render();scrollTo(0,0)}
function nav(n,label=names[n]){return visible(n)?'<button class="'+(page===n?'on':'')+'" onclick="go('+n+')">'+icon(n)+label+'</button>':''}
function row(a,detail=false){
 let [n,t,title,info,p]=a;if(a.plan)title='План · '+title;if(a.trained)title='✓ '+title;let k=entries.indexOf(a),task=[2,9].includes(n)
 return '<button class="item '+(task&&info?'done':'')+'" onclick="'+(task?'toggle('+k+')':'readEntry('+k+')')+'">'+(task?'<i class="check">'+(info?icon(16):'')+'</i>':badge(n))+'<span>'+title+(a.series?.label?'<small>↻ '+a.series.label+'</small>':'')+(n===3?feelings.label(a.day||today):'')+(detail&&typeof info==='string'?'<small>'+info+'</small>':!task?'<small>'+names[n]+'</small>':'')+(p&&detail?'<progress value="'+p+'" max="100"></progress> '+p+'%':'')+'</span><time>'+t+'</time></button>'
}
function toggle(k){entries[k][3]=!entries[k][3];render()}
function modal(title,html){dialog.innerHTML='<div class="row"><h2>'+title+'</h2><button aria-label="Закрыть" onclick="dialog.close()">'+icon(15)+'</button></div>'+html;dialog.showModal()}
function readEntry(k){if(entries[k][0]===9)return habits.inspect(entries.filter(a=>a[0]===9).indexOf(entries[k]),entries[k].day||today);if(entries[k].material)return openMaterial(library.indexOf(entries[k].material));if(entries[k].training)return training(entries[k]);if(!entries[k].scheduled&&([6,7,10].includes(entries[k][0])||entries[k][0]===8&&entries[k].attributes))return activity.open(entries[k][0],entries[k]);if(entries[k].measureRef)return collections.edit(40,collections.data[40].indexOf(entries[k].measureRef));if(entries[k].payment)return money.detail(money.log.indexOf(entries[k].payment));if(entries[k].plan)return routines.confirm(k);if(entries[k][0]===2)return tasksHub.edit(tasksHub.register(entries[k]).uid);if(entries[k][0]===3)return feelings.edit(k);let [n,t,title,info]=entries[k];modal(names[n],'<small>'+format(entries[k].day||today)+' · '+t+'</small><h3 style="margin:16px 0;overflow-wrap:anywhere">'+title+'</h3><p>'+(n===2||n===9?(info?'Выполнено':'По плану'):info||'')+'</p><button class="link" onclick="dialog.close();go('+n+')">К разделу →</button>');if(entries[k].scheduled&&[5,7].includes(n))weekView.practiceLink(n,entries[k].day,t,title);if(entries[k].custom||entries[k].trained||entries[k].scheduled){editSimple(entries[k]);removeAction('Удалить запись',()=>forgetEntry(entries[k]))}}
function format(d){return new Date(d+'T12:00').toLocaleDateString('ru',{day:'numeric',month:'long',year:'numeric'})}
const modules=names.map((_,n)=>n).slice(2,12)
function create(){
 const options=[2,3,4,5,6,7,8,9,10,11,18,19,20,22,24,25,34,40,41].filter(visible)
 modal('Новая запись','<label>Раздел<select aria-label="Раздел" onchange="if(this.value)daily.start(+this.value)"><option value="">Что хотите добавить?</option>'+options.map(n=>'<option value="'+n+'">'+names[n]+'</option>').join('')+'</select></label>')
}
function list(arr,detail=true){return arr.map(a=>row(a,detail)).join('')||'<p>На эту дату записей нет.</p>'}
function day(d){return active().filter(a=>(a.day||today)===d).sort((a,b)=>b[1].localeCompare(a[1]))}
function section(title,html,link=''){return '<section><div class="row"><h2>'+title+'</h2>'+link+'</div>'+html+'</section>'}
function link(title,n,d=today){return '<button class="link" onclick="go('+n+',\''+d+'\')">'+title+' →</button>'}
function summary(n){
 let [value,caption]=stats[n],c=colors[n],points={6:'0,32 16,18 33,25 50,11 67,23 84,8 100,15',5:'0,39 16,32 33,36 50,16 67,26 84,18 100,6',4:'0,14 16,25 33,19 50,34 67,18 84,23 100,11'}[n]
 return '<button class="card" onclick="go('+n+')"><div class="label">'+badge(n)+names[n]+'</div><div class="num">'+value+'</div><small>'+caption+'</small>'+(points?'<svg class="spark" viewBox="0 0 100 50"><defs><linearGradient id="g'+n+'" x2="0" y2="1"><stop stop-color="'+c+'" stop-opacity=".23"/><stop offset="1" stop-color="'+c+'" stop-opacity="0"/></linearGradient></defs><polygon points="0,50 '+points+' 100,50" fill="url(#g'+n+')"/><polyline points="'+points+'" stroke="'+c+'" stroke-linejoin="round" stroke-width="3" fill="none"/></svg>':'')+'</button>'
}
function moduleView(n){
 if(n===2)return tasksHub.show()
 if(n===3)return notebook.show()
 let rows=day(today).filter(a=>a[0]===n),task=n===2||n===9
 if(task)rows.reverse()
 return '<div class="pair">'+section('18 июня', (task?'<p>Выполнено '+rows.filter(a=>a[3]).length+' из '+rows.length+'</p>':'')+list(rows)+(n===2?''+(visible(34)?link('Заметки',34):'')+'':''))+ '<div>'+(stats[n]?summary(n):'')+section('По датам',[...new Set(active().filter(a=>a[0]===n).map(a=>a.day||today))].sort().reverse().map(d=>link(format(d),1,d)).join(''))+'</div></div>'
}
function render(){
 ;[...money.log,...food.rows,...people.book,...Object.values(collections.data).flat(),...library,...projects].forEach(identify)
 tasksHub.all()
 shell()
 let body=page>=40?collections.show(page):page===24?weekView.full():families[page]?overviewGroup(page):page===34?notesView():page===0?daily.home():page===9?habits.show():page===1?archiveView():page===12?prefs():page===25?people.show():page===22?food.show():page===21?review()+balance():page>=18?[work,personal,knowledge][page-18]():page===4?money.show():page===8?roadmap.show():moduleView(page)
 $('article').innerHTML=daily.header()+(page?routines.bar(page):'')+body
 design.identity(); if(page===4)money.restore()
 if(page===20)document.getElementById('search').value=query
}






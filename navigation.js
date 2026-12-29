// Existing page IDs remain the targets of deep links.
names[2]='Задачи и планы'
names[11]='Самочувствие'
names[1]='Хронология и воспоминания'
names[24]='Календарь'
names[30]='Планирование'
names[31]='Здоровье'
names[32]='Развитие'
names[33]='Моя жизнь'
names[34]='Заметки'
paths[30]=paths[24];paths[31]=paths[11];paths[32]=paths[10];paths[33]=paths[3]
paths[34]='M5 3h14v13l-5 5H5zM14 21v-5h5M8 8h8M8 12h5'
colors[34]='#a86632';colors[1]='#886299';colors[24]='#31706a'
names[40]='Показатели';names[41]='Документы и имущество'
paths[40]=paths[21];paths[41]=paths[34];colors[40]='#14766b';colors[41]='#74528c'
const families={30:[2,18,19,8,9],31:[5,22,6,7,11,40],32:[10,34,20],33:[3,25,21,41]}
const roots=[0,30,4,31,32,33]
let shortcuts=[30,4,31,32,33]
modules.splice(0,modules.length,...families[30],4,...families[31],...families[32],...families[33])
addDay('2026-06-16',[[34,'18:15','Для похода взять налобный фонарь и запасные батарейки.']])
function parentPage(n){
 if(n===24)return 30
 if(n===1)return 33
 return roots.find(g=>families[g]?.includes(n))??n
}
function children(g){
 const ordered=modules.filter(n=>families[g]?.includes(n)&&visible(n))
 if(g===30)ordered.unshift(24)
 if(g===33)ordered.splice(visible(3)?1:0,0,1)
 return ordered
}
function enabled(n){return visible(n)&&(!families[n]||children(n).length)}
function primary(n,short=false){
 const label=short&&n===30?'Планы':names[n]
 const active=parentPage(page)===n
 return `<button data-root="${n}" ${active?'class="on" aria-current="page"':''} onclick="go(${n})">${icon(n)}${label}</button>`
}
function shell(){
 const g=parentPage(page),available=shortcuts.filter(enabled),pins=available.slice(0,3)
 const tools='<small>ИНСТРУМЕНТЫ</small><button onclick="closeMenu();capture()">'+icon(14)+'Входящие · '+inbox.length+'</button>'+nav(12)
 function group(n){
 const links=children(n).map(i=>i===24?'<button class="'+(page===24?'on':'')+'" onclick="closeMenu();calendarAll()">Календарь</button>':nav(i)).join('')
 return primary(n)+(links?'<div class="subLinks">'+links+'</div>':'')
 }
 $('aside').innerHTML='<strong>'+icon(13)+'Sirius Life</strong><div class="desktopRoots">'+roots.filter(enabled).map(group).join('')+'</div><div class="moreRoots"><button class="dismiss" onclick="closeMenu()">Закрыть ×</button>'+available.slice(3).map(group).join('')+'<button onclick="closeMenu();universal()">'+icon(23)+'Поиск</button></div>'+tools
 $('nav').innerHTML=[0,...pins].map(n=>primary(n,true)).join('')+`<button class="${g!==0&&!pins.includes(g)?'on':''}" onclick="menu()">${icon(17)}Ещё</button>`
}
function closeMenu(){document.body.classList.remove('open')}
function pathBack(){
 const g=parentPage(page)
 return page===g?'':`<button class="link return" onclick="go(${g})">← ${names[g]}</button>`
}
function hints(){
 const tasks=day(today).filter(e=>e[0]===2)
 return {40:'Вес, шаги, пульс, давление и температура',41:'Сроки, гарантия и обслуживание',24:'Все события по датам',2:'На сегодня осталось · '+tasks.filter(e=>!e[3]).length,18:'Сегодня · '+jobs.filter(due).length,19:projects.map(p=>p[0]).join(' · '),8:'Карта долгосрочных целей',9:'Серии и отметки за неделю',5:stats[5][0]+' · '+stats[5][1],22:stats[22][0]+' за сегодня',6:stats[6][0]+' · ночной сон',7:stats[7][0]+' · '+stats[7][1],11:stats[11][0]+' · в покое',10:'Фотография · '+stats[10][0],34:'Записей · '+active().filter(e=>e[0]===34).length,20:'Материалов · '+library.length,3:'Записей · '+active().filter(e=>e[0]===3).length,1:'Лента по датам',25:'В адресной книге · '+people.book.length,21:'Неделя, месяц и год'}
}
function overviewGroup(g){
 const items=children(g),desc=hints()
 return '<div class="overview">'+items.map(n=>`<button class="portal" data-child="${n}" onclick="${n===24?'calendarAll()':'go('+n+')'}">${badge(n)}<span>${names[n]}<small>${desc[n]}</small></span>→</button>`).join('')+'</div>'
}
function notesView(){
 return section('Все заметки',list(active().filter(e=>e[0]===34).sort((a,b)=>(b.day||today).localeCompare(a.day||today))))
}
function swapShortcut(i,d){
 const j=i+d;[shortcuts[i],shortcuts[j]]=[shortcuts[j],shortcuts[i]];render()
}
function navSettings(){
 return section('Нижнее меню','<p>Первые три доступные группы идут после «Сегодня». Остальные находятся в «Ещё».</p>'+shortcuts.map((n,i)=>`<div class="item">${icon(n)}<span>${names[n]}${enabled(n)?'':' · скрыто'}</span><button aria-label="Выше" ${i?'':'disabled'} onclick="swapShortcut(${i},-1)">↑</button><button aria-label="Ниже" ${i===shortcuts.length-1?'disabled':''} onclick="swapShortcut(${i},1)">↓</button></div>`).join(''))
}
function groupedSettings(){
 return [30,4,31,32,33].map(g=>section(names[g],order(g===4?[4]:modules.filter(n=>families[g].includes(n)),false))).join('')
}
Object.assign(paths,{
0:'M3 10 12 3l9 7v10h-6v-7H9v7H3Z',
1:'M4 6h16v15H4zM7 3h10M4 17l5-6 4 4 3-3 4 5M15 9h1',
2:'M9 5h12M9 12h12M9 19h12M2 5l2 2 3-4M2 12l2 2 3-4M3 19h2',
3:'M6 3h13v18H6q-3-2 0-4h13M4 19V5q0-2 2-2M9 8h6m-6 4h4',
4:'M4 7l13-4v4M4 7h16v13H4zM20 11h-5a2 2 0 0 0 0 4h5',
6:'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11M17 3v6M14 6h6',
8:'M20 11a8 8 0 1 1-7-7m3 8a4 4 0 1 1-4-4m0 4 6-6m-1 1V4l3-2v3h3l-3 3Z',
9:'M4 8a9 9 0 0 1 16 0l1-4m-1 4-4-1M20 16a9 9 0 0 1-16 0l-1 4m1-4 4 1M9 12l2 2 4-5',
10:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14M6 9l3 1m-3 3 3 1',
21:'M3 20h18M5 16l5-6 4 3 6-9M15 4h5v5',
22:'M3 11h18q-1 9-9 9t-9-9ZM8 7q-2-2 0-4m5 4q-2-2 0-4m5 4q-2-2 0-4',
25:'M4 3h16v18H4zM2 7h3m-3 5h3m-3 5h3M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0M8 17q4-7 8 0',
40:'M2 12h5l3-8 4 16 3-8h5',
41:'M3 6h7l2 2h9v12H3zM6 3h12v4M8 14h8',
42:'M4 7h16l1 14H3zM8 9V6a4 4 0 0 1 8 0v3',
43:'M4 10V5h16v14H4v-4M4 9h16M2 13h10m-3-3 3 3-3 3',
44:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
45:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
46:'M3 11q2-6 10-5l4-2v4l3 2h2v5l-4 1-1 4h-3v-2H9v2H6v-4q-4-2-3-5ZM9 9h4m3 2h.2'
})
window.journalReady=true
render()

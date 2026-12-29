const extra=[18,19,20,21]
modules.push(...extra)
names.splice(13,0,'','','','','','Работа','Личные проекты','База знаний','Итоги жизни')
paths.push('M3 7h18v13H3zM8 7V4h8v3M3 12q9 4 18 0M12 12v4','M2 5h8l2 3h10v12H2z','M3 4h5v16H3zM9 4h4v16H9zM14 6l4-1 4 14-4 1z','M3 20h18M6 16v-5m6 5V4m6 12V8')
extra.forEach((n,i)=>colors[n]=['#346fa0','#be6a34','#8856af','#13816d'][i])
const tabs=(labels,current,action)=>'<div class="tabs">'+labels.map((s,i)=>'<button aria-pressed="'+(i===current)+'" class="'+(i===current?'on':'')+'" onclick="'+action+'('+i+')">'+s+'</button>').join('')+'</div>'
const states=['Запланировано','В работе','Ожидаю ответа','Выполнено']
const jobs=[
 ['Согласовать обложку','Атлас',18,1,true,'Проверить два варианта шрифта.'],
 ['Уточнить тираж','Атлас',19,2,true,'Типография обещала расчёт к полудню.'],
 ['Подготовить интервью','Маяк',20,0,false,'Собрать вопросы для автора.'],
 ['Отправить макет','Маяк',17,3,false,'Превью принято редактором.'],
 ['Обновить смету','Атлас',22,1,false,'Добавить доставку.']]
jobs.forEach(j=>j.push(['16 июня · Создана задача','17 июня · '+states[j[3]]]))
let view=0,filter=0,chosen=18,share=true
function setView(i){view=i;filter=0;render()}
function setFilter(i){filter=i;render()}
function pickDay(d){chosen=d;render()}
const due=j=>j[2]===18&&j[3]!==3
function workLink(){
 let n=jobs.filter(due).length
 return visible(18)&&share&&n?'<button class="link" onclick="view=0;filter=1;go(18)">'+icon(18)+'Работа сегодня · '+n+' →</button>':''
}
function jobRow(j){
 tasksHub.register(j,true)
 return '<button class="item" data-job="'+j.uid+'" onclick="editJob('+jobs.indexOf(j)+')"><i class="grip" aria-hidden="true">⠿</i><span><small>'+j[1]+' · '+j[2]+' июня</small><b>'+j[0]+'</b><small>'+states[j[3]]+(j.series?.label?' · ↻ '+recurrence.describe(j.series):'')+(j[4]?' · <em>Срочно</em>':'')+'</small></span>›</button>'
}
function editJob(k){
 const j=jobs[k]
 modal(j[0],'<p>'+j[1]+' · до '+j[2]+' июня · '+(j[4]?'Высокий':'Обычный')+' приоритет</p><label>Статус<select>'+states.map((s,i)=>'<option '+(i===j[3]?'selected':'')+'>'+s+'</option>').join('')+'</select></label><label>Заметки<textarea rows="3"></textarea></label><h3>История</h3><div class="log"></div><button class="primary">Сохранить</button>')
 removeAction('Удалить рабочую задачу',()=>{tasksHub.drop(j);jobs.splice(k,1)})
 const note=$('dialog textarea')
 note.value=j[5]
 $('.log').textContent=j[6].join('\n')
 $('dialog .primary').onclick=()=>{
 const i=$('dialog select').selectedIndex
 jobBoard.move(j,i)
 if(note.value!==j[5])j[6].push('18 июня · Изменены заметки')
 j[5]=note.value;dialog.close();render()
 }
}
function work(){
 const rows=a=>a.map(jobRow).join('')||'<small>Нет задач</small>'
 let html=shifts.bar(view===2?'2026-06-'+String(chosen).padStart(2,'0'):today)+tabs(['Список','Доска','Календарь'],view,'setView')
 if(!view)html+=section('Задачи',tabs(['Все','Сегодня','Срочно',...states.slice(1)],filter,'setFilter')+rows(jobs.filter(j=>[true,due(j),j[4]&&j[3]!==3,j[3]===1,j[3]===2,j[3]===3][filter])))
 if(view===1)html+='<p class="boardHelp">Перетащите карточку за ⠿ или откройте её и выберите статус. Для отмены отпустите вне колонок.</p><div class="board">'+states.map((s,i)=>section(s,rows(jobs.filter(j=>j[3]===i)))).join('')+'</div>'
 if(view===2)html+='<div class="pair">'+section('Июнь 2026','<div class="month">'+'Пн Вт Ср Чт Пт Сб Вс'.split(' ').map(s=>'<small>'+s+'</small>').join('')+Array.from({length:30},(_,i)=>'<button class="'+(chosen===i+1?'on ':'')+(jobs.some(j=>j[2]===i+1)?'marked':'')+'" onclick="pickDay('+(i+1)+')">'+(i+1)+'</button>').join('')+'</div>')+section(chosen+' июня',rows(jobs.filter(j=>j[2]===chosen)))+'</div>'
 return html+'<label class="item"><input type="checkbox" '+(share?'checked':'')+' onchange="share=this.checked">Показывать число рабочих задач на экране «Сегодня»</label>'
}
const projects=[
 ['Ремонт кухни','30 июля',120000,[['Краска',5600],['Столешница',36000]],['Замерить нишу','Выбрать светильники','Установить полки']],
 ['Поездка на Алтай','12 августа',90000,[['Билеты',27000],['Бронь домика',8000]],['Купить билеты','Собрать аптечку','Скачать карту']]]
projects[0].date='2026-07-30'
projects[1].date='2026-08-12'
let project=0
function setProject(i){project=i;render()}
function personal(){
 const [,deadline,budget,costs]=projects[project],sum=costs.reduce((n,c)=>n+c[1],0),flags=tasksHub.flags(project)
 const rub=n=>n.toLocaleString('ru')+' ₽'
 return '<div class="projectActions"><button class="link" onclick="daily.start(2)">＋ Задача в проект</button>'+(project>=2?'<button class="link" onclick="projectForm(project)">Изменить проект</button>':'')+'</div>'+tabs(projects.map(p=>p[0]),project,'setProject')+'<div class="pair">'+section('До '+deadline,'<small>Готово '+flags.filter(Boolean).length+' из '+flags.length+'</small>'+tasksHub.rows(tasksHub.group(project)))+section('Расходы','<div class="num">'+rub(sum)+'</div>'+(budget?'<small>из '+rub(budget)+'</small><progress value="'+sum+'" max="'+budget+'"></progress>':'<small>Бюджет не задан</small>')+costs.map(([s,n])=>'<div class="item"><span>'+s+'</span>'+rub(n)+'</div>').join(''))+'</div>'+materials.card(project)
}
const library=[
 ['Заметки','Свет в портрете','Мягкий свет у окна. Повернуть модель на 45 градусов к окну и сравнить тени.'],
 ['Ссылки','Карта Алтая','maps.example/altai · Демо-ссылка на точки маршрута'],
 ['Инструкции','Как выбрать краску','Сделать два выкраса и сравнить оттенки утром и вечером.'],
 ['Идеи','Фотопроект «Дворы»','Снять один двор в разное время года с одной точки.'],
 ['Документы','Памятка путешественника.pdf','Демо-документ · Перед отъездом скачать билеты и проверить бронь.']]
let category=0,query=''
function chooseCategory(i){category=i;render()}
function results(){
 return library.map(([c,t,b],i)=>(!category||[...new Set(library.map(x=>x[0]))][category-1]===c)&&[c,t,b].join(' ').toLowerCase().includes(query.trim().toLowerCase())?'<button class="item" onclick="openMaterial('+i+')">'+badge(20)+'<span>'+t+'<small>'+c+'</small></span>›</button>':'').join('')||'Ничего не найдено. Измените запрос или категорию.'
}
function openMaterial(i){modal(library[i][1],'<p>'+library[i][2]+'</p>');dialog.insertAdjacentHTML('beforeend','<button class="link" onclick="activity.open(20,library['+i+'])">Изменить</button>');removeAction('Удалить материал',()=>removeMaterial(library[i]))}
function knowledge(){
 return section('Мои материалы','<input id="search" type="search" aria-label="Поиск" placeholder="Найти по названию или тексту" oninput="query=this.value;document.getElementById(\'matches\').innerHTML=results()">'+tabs(['Все',...new Set(library.map(a=>a[0]))],category,'chooseCategory')+'<div id="matches">'+results()+'</div>')
}
let period=0
function setPeriod(i){period=i;priorWeek=0;timeWindow=1;render()}
function story(d,t,title,text){
 addDay(d,[[3,t,title,text]])
}
story(today,'12:10','К пруду','Мы с сестрой гуляли у пруда и кормили уток. На обратном пути нашли старую лодочную станцию.')
story('2026-06-17','16:30','В старом городе','Встретились у фонтана. Снова открылась наша любимая кофейня.')
story('2026-06-15','19:00','Вечер настольных игр','Собрались всей семьёй. Папа впервые выиграл в слова и теперь требует реванша.')
story('2026-06-13','11:00','Гамак и книга','Записал в дневник 45 минут отдыха в саду. Наконец дочитал последнюю главу.')
story('2026-05-24','20:00','Домашняя премьера','Показали семье первый фильм из старых видео. Мама узнала двор своего детства.')
story('2025-08-09','18:00','Тропа к озеру','В отпуске впервые сам спланировал поход. На перевале увидели сразу два озера.')
const periods=[
 ['12–18 июня 2026','2026-06-12',today,'Вечер настольных игр','Портрет при естественном свете','Хочу сохранить папино победное слово на обороте семейной фотографии.'],
 ['Май 2026','2026-05-01','2026-05-31','Домашняя премьера','Монтаж коротких видео','Следующий фильм хочется начать с маминого рассказа о старом дворе.'],
 ['2025 год','2025-01-01','2025-12-31','Тропа к озеру','Планирование горных маршрутов','В следующий поход возьму блокнот, чтобы зарисовать перевал.']
]
function memoryPanel(start,end){
 const records=active().filter(e=>e[0]===3&&!e.scheduled&&(e.day||today)>=start&&(e.day||today)<=end)
 records.sort((a,b)=>((b.day||today)+b[1]).localeCompare((a.day||today)+a[1])||b.uid-a.uid)
 return records.map(e=>`<button class="item story" onclick="readEntry(${entries.indexOf(e)})">${badge(3)}<span><small>${format(e.day||today)} · ${e[1]}</small><b>${e[2]}</b>${e[3]?'<small>'+e[3]+'</small>':''}${feelings.label(e.day||today)}</span>›</button>`).join('')||'<p>Нет записей дневника за этот период</p>'
}
function review(){
 const [range,start,end,win,skill,thought]=reviewDates()
 return tabs(['Неделя','Месяц','Год'],period,'setPeriod')+recaps.banner()+(period===0?'<div class="pair">'+weekReport()+'</div>':'')+'<div class="pair">'+section('Что запомнилось',memoryPanel(start,end))+section('Чему удалось научиться',active().filter(e=>e[0]===10&&!e.scheduled&&(e.day||today)>=start&&(e.day||today)<=end).map(e=>row(e,true)).join('')||'<p>Нет записей об обучении</p>')+'</div>'
}



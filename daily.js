const daily=(()=>{
const actions={2:'Задача',3:'Дневник',4:'Расход',22:'Еда',25:'Контакт',34:'Заметка',9:'Привычка'}
const createLabel={18:"Задачу",40:"Замер",41:"Напоминание",19:"Новый проект",5:"Тренировку",11:"Замер",6:"Запись сна",7:"Практику",8:"Цель",10:"Урок",20:"Материал",2:'Задачу',3:'Запись',4:'Операцию',22:'Еду',25:'Контакт',34:'Заметку',9:'Привычку'}
let timer
function saved(text,n){
 render()
 clearTimeout(timer)
 let el=$('#receipt')
 if(!el){el=document.createElement('div');el.id='receipt';el.setAttribute('role','status');document.body.append(el)}
 el.innerHTML=`${text}<button onclick="this.parentNode.remove();go(${n})">Открыть →</button>`
 timer=setTimeout(()=>el.remove(),3600)
}
function write(n){
 if(n===9)return habits.editor()
 const title={2:'Новая задача',3:'Запись в дневнике',9:'Новая привычка',34:'Новая заметка'}[n]
 modal(title,`<form id="compose"><textarea aria-label="${title}" required rows="${n===3?5:2}" maxlength="250" placeholder="${n===2?'Что нужно сделать?':n===3?'Что хочется запомнить?':n===9?'Например, читать каждый день':'Текст заметки'}"></textarea><div class="row"><label>Дата<input required type="date" value="${today}"></label><label>Время<input required type="time" value="14:00"></label></div><button class="primary">Сохранить</button></form>`)
 const field=$('#compose textarea'),dateInput=$('#compose [type=date]')
 if(n===2||n===3){
 $('#compose .primary').insertAdjacentHTML('beforebegin',n===2?tasksHub.fields(page===19?project:-1):feelings.fields(today))
 if(n===3)dateInput.onchange=()=>$('#feel').outerHTML=feelings.fields(dateInput.value)
 }
 if(n===2){recurrence.setup($('#compose'));materials.taskPicker($('#compose'))}
 field.focus()
 $('#compose').onsubmit=e=>{
 e.preventDefault()
 const [v,d,t]=e.target.elements
 if(!v.value.trim())return
 const item=[n,t.value,escapeText(v.value.trim())]
 const when=e.target.series?.first||d.value
 if(n===2)item.series=e.target.series
 addDay(when,[item])
 if(n===2){tasksHub.bind(item,e.target);tasksHub.reset()}
 if(n===3){feelings.save(d.value);if(page===3)notebook.reset()}
 dialog.close()
 if(when!==today){go(1,when);return}
 saved({2:'Задача добавлена',3:'Запись в дневнике сохранена',34:'Заметка сохранена',9:'Привычка добавлена'}[n],n)
 }
}
function start(n){
 if(dialog.open)dialog.close()
 if(n===11)return collections.measure()
 if([6,7,8,10,20].includes(n))return activity.open(n)
 if(n===18)return tasksHub.newWork()
 if(n>=40)return collections.edit(n)
 if(n===19)return projectForm()
 if(n===5)return training()
 if(n===24)return weekView.add()
 if(dialog.open)dialog.close()
 if(n===4){money.add();const amount=$('#payment [name=amount]');amount.focus();amount.select()}
 else if(n===22){if(!page)food.selectDate(today);food.open(-1,page===0?1:0)}
 else if(n===25)people.edit()
 else if(actions[n])write(n)

 else chooser()
}
function chooser(){
 modal('Добавить',Object.keys(actions).map(Number).filter(visible).map(n=>`<button class="item" onclick="daily.start(${n})">${badge(n)}${actions[n]}</button>`).join('')+'<button class="item" onclick="dialog.close();capture()">Во входящие</button>')
}
function header(){
 const label=page===24?'Событие':createLabel[page]||'Добавить'
 const title=page===0?'Сегодня':names[page]
 return `<header><div class="heading">${pathBack()}<h1>${title}</h1></div>
 <button title="Поиск" aria-label="Поиск" onclick="universal()">${icon(23)}</button>
 ${page===0?`<button class="inbox mobile" aria-label="Входящие" onclick="capture()">Входящие · ${inbox.length}</button>`:page===12||(page===24&&!weekView.listMode)?'':`<button class="primary" aria-label="Добавить · ${label}" onclick="daily.start(${page})">${icon(14)}<span>${label}</span></button>`}</header>`
}
function home(){
 const tasks=day(today).filter(e=>e[0]===2).reverse(),pending=tasks.filter(e=>!e[3]),completed=tasks.filter(e=>e[3])
 const dates=people.near()
 const quick=[4,22,2,3].filter(visible).map(n=>`<button data-action="${n}" onclick="daily.start(${n})">${badge(n)}${actions[n]}<span>＋</span></button>`).join('')
 const plans=visible(2)?section('Задачи на сегодня',(pending.length?pending.slice(0,3).map(e=>row(e)).join(''):'<p>Все дела на сегодня закончены</p>')+(pending.length>3?link('Ещё '+(pending.length-3),2):'')+(completed.length?`<details><summary>Выполнено · ${completed.length}</summary>${list(completed)}</details>`:'')+workLink(),link('Все',2)):workLink()
 return `<div class="hero skyline">${art}<button onclick="weekView.show(today)">${icon(24)}Четверг, 18 июня ›</button></div>
 ${dashboard.snapshotCards()}
 <div class="quickActions">${quick}</div><div class="pair focusDay">${plans}${habits.show(true)}</div>
 ${routines.bar(0)}
 ${dates?'<div class="nearDates"><h3>Ближайшие даты</h3>'+dates+'</div>':''}
 ${weekView.home()}`
}
return {start,home,header,saved}
})()

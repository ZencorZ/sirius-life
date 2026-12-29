paths[50]='M8 7h12v14H8zM4 17V3h12M11 11h6m-6 4h4'
paths[35]='M5 5l14 14M6 19h13V6'
paths[36]='M5 19L19 5M6 5h13v13'
paths[37]='M3 8h17l-4-4m5 12H4l4 4'
paths[38]='M4 10l5-5M4 10l5 5M4 10h11a5 5 0 0 1 0 10h-3'
const design=(()=>{
const accents={0:'#12695e',24:'#14695d',1:'#56659c',2:'#a85427',3:'#8c5574',4:'#14685c',5:'#b7512e',6:'#575399',7:'#8e4877',8:'#136a82',9:'#17695e',10:'#94651a',11:'#b13f55',12:'#405771',18:'#36598d',19:'#a05921',20:'#74528c',21:'#2c686e',22:'#a65928',25:'#87466a',30:'#a4542b',31:'#136e66',32:'#695698',33:'#965173',34:'#98671d'}
const hints={2:'Нажмите на задачу, чтобы отметить выполнение',3:'Откройте запись, чтобы изменить текст и настроение',4:'',5:'Откройте пробежку для подробностей',6:'Начало и конец ночного сна по записи',7:'Длительность практики',8:'Выберите шаг на карте, чтобы открыть связанный раздел',10:'Отмечено в курсе «Основы фотографии»',11:'Последний ручной замер',12:'Изменения действуют до обновления страницы',18:'Откройте задачу, чтобы изменить статус и заметки',19:'Отмечайте задачи по мере выполнения',20:'Ищите по названию и тексту материала',22:'Нажмите на блюдо для изменения порции',25:'Откройте карточку, чтобы связать человека с записью',34:'Нажмите на заметку, чтобы прочитать её целиком'}
const icons={30:24,31:11,32:10,33:3}
const ring=(x,max)=>`<div class="arc" style="--value:${Math.min(100,Math.max(0,100*x/max))}%"><b>${Math.round(100*x/max)}%</b></div>`
function panel(n,title,sub,visual='',note=hints[n]){
 return `<div class="feature"><div class="featureCopy"><div class="kicker">${icon(icons[n]??n)}${sub}</div><h2>${title}</h2>${note?'<p>'+note+'</p>':''}</div>${visual||`<div class="stamp">${icon(icons[n]??n)}</div>`}</div>`
}
function health(n){
 const e=activity.latest(n)
 if(!e)return panel(n,'Нет данных',names[n],'','Добавьте первую запись.')
 const date=format(e.day||today)
 if(n===11)return panel(n,e.measureRef?collections.reading(e.measureRef):e[2],e[2]+' · '+date+' · '+e[1],'','Ручной замер')
 if(n===6)return panel(n,activity.duration(e.minutes),e[2]+' · '+date,'<div class="night"><span>'+e.startAt.slice(11,16)+'</span><div></div><span>'+e[1]+'</span></div>')
 if(n===7)return panel(n,e[2],date+(e.minutes?' · '+activity.duration(e.minutes):''),'<div class="breath">'+icon(7)+'</div>','')
 if(n===10)return panel(n,e[2],e[3]||date,e.attributes?ring(+e.attributes.count,+e.attributes.total):'','')
 return panel(n,e[2],e[3]||date,'','Откройте тренировку для подробностей.')
}
function identity(){
 const a=$('article')
 a.dataset.page=page
 a.style.setProperty('--tone',accents[page]||accents[0])
 const title=$('h1')
 if(page!==0)title.insertAdjacentHTML('afterbegin',icon(icons[page]??page))
 if(page===0)a.querySelector('.skyline')?.insertAdjacentHTML('beforeend','<small class="demoTag">Демо</small>')
 else a.insertAdjacentHTML('beforeend','<small class="demoFoot">Sirius Life · демонстрационные данные</small>')
 const pair=a.querySelector('.pair')
 if([5,6,7,10,11].includes(page)){
 pair.querySelector('.card')?.remove()
 pair.insertAdjacentHTML('beforebegin',health(page))
 }
 if(page===2){
 const tasks=day(today).filter(e=>e[0]===2),done=tasks.filter(e=>e[3]).length
 pair.querySelector('section>p')?.remove()
 pair.insertAdjacentHTML('beforebegin',panel(2,'Готово '+done+' из '+tasks.length,'18 июня · личные планы',ring(done,tasks.length||1)))
 }
 if(page===18){
 const pending=jobs.filter(due)
 a.querySelector('.tabs').insertAdjacentHTML('afterend',panel(18,pending.length?pending[0][0]:'Нет открытых задач на сегодня','В срок сегодня · '+pending.length))
 }
 if(page===19){
 const flags=tasksHub.flags(project)
 pair.insertAdjacentHTML('beforebegin',panel(19,projects[project][0],'Срок · '+projects[project][1],ring(flags.filter(Boolean).length,flags.length||1)))
 }
 if(page===25){
 const next=people.upcoming()[0]
 if(next)a.querySelector('section').insertAdjacentHTML('beforebegin',`<button class="dateCard" onclick="people.card(${next.i})"><span>${+next.next.slice(-2)}<small>${new Date(next.next).toLocaleDateString('ru',{month:'short',timeZone:'UTC'})}</small></span><div><small>Ближайшая дата</small><b>${next.title}</b></div>→</button>`)
 }
 if([12,20,22,34].includes(page)){
 const el=a.querySelector('section')
 el.querySelector('h2').insertAdjacentHTML('afterend','<small class="guide">'+hints[page]+'</small>')
 }
 if(page===20){
 const input=a.querySelector('#search')
 input.placeholder='Например, «свет» или «Алтай»'
 }
 if(page===21) a.querySelectorAll('.pair section h2').forEach((el,i)=>el.insertAdjacentHTML('afterbegin',icon(/науч|навык/.test(el.textContent)?10:/запом/.test(el.textContent)?1:/врем/.test(el.textContent)?45:21)))
 const head=a.querySelector('header')
 const template=a.querySelector(':scope > .routineLink')
 if(page&&template){
 template.setAttribute('aria-label','Шаблоны')
 template.title='Шаблоны'
 template.innerHTML=icon(50)+'Шаблоны'
 head.querySelector('button[aria-label="Поиск"]').before(template)
 }
 const feature=a.querySelector(':scope > .feature')
 if(feature)head.after(feature)

}
return {identity,ring}
})()

const people=(()=>{
names[25]='Контакты';modules.push(25);colors[25]='#85649f'
paths[25]='M5 21v-2a7 6 0 0 1 14 0v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0'
const book=[
 {name:'Вера Лесная',group:'Близкие',birth:'1997-06-19',time:'09:00',notes:'Любит прогулки и настольные игры',gift:'Набор акварели',links:[entries.find(e=>e[0]===3&&e[2]==='К пруду')],dates:[['2020-06-26','Годовщина переезда']]},
 {name:'Миша Север',group:'Друзья',birth:'1994-08-21',email:'misha@example.invalid',time:'10:30',links:[],dates:[]},
 {name:'Лена Речная',group:'Работа',notes:'Редактор проекта «Атлас»',time:'11:00',links:[],dates:[]}]
let group=0,queryText='',editing=-1
const groups=()=>[...new Set(['Все','Близкие','Друзья','Работа',...book.map(p=>p.group)])]
function listPeople(){
 return book.map((p,i)=>!p||group&&p.group!==groups()[group]||!decode([p.name,p.group,p.email,p.phone,p.notes].join(' ')).toLowerCase().includes(queryText.toLowerCase())?'':`<button class="item" onclick="people.card(${i})">${badge(25)}<span>${p.name}<small>${p.group}</small></span>›</button>`).join('')||'Нет совпадений'
}
function filterPeople(i){group=i;render()}
function searchPeople(q){queryText=q;$('#directory').innerHTML=listPeople()}
function show(){
 return section('Адресная книга',`<input style="width:100%" type="search" placeholder="Имя, группа или заметка" value="${escapeText(queryText)}" oninput="people.searchPeople(this.value)">`+tabs(groups(),group,'people.filterPeople')+'<div id="directory">'+listPeople()+'</div>')
}
function dates(p){return [...(p.birth?[[p.birth,'День рождения']]:[]),...p.dates]}
function upcoming(){
 if(!visible(25))return []
 return book.flatMap((p,i)=>dates(p).map(([day,title])=>{
 let md=day.slice(5),year=Math.max(+today.slice(0,4),+day.slice(0,4))
 while(year+'-'+md<today||md==='02-29'&&new Date(Date.UTC(year,1,29)).getUTCMonth()!==1)year++
 const next=year+'-'+md
 return {next,md,i,day,title:title+' · '+p.name,time:p.time}
 })).sort((a,b)=>a.next.localeCompare(b.next))
}
function near(){
 const a=upcoming().filter(r=>r.next<='2026-07-02').slice(0,2)
 return a.map(r=>`<button class="item upcoming" onclick="people.card(${r.i})">${badge(25)}<span>${r.title}<small>${format(r.next)} · ${r.time}</small></span>›</button>`).join('')
}
function card(i){
 const p=book[i]
 modal(p.name,`<div class="person"><small>${p.group}</small><p>${[p.phone,p.email,p.notes].filter(Boolean).join('<br>')}</p>${dates(p).map(([d,t])=>'<p>'+t+' · '+format(d)+'</p>').join('')}<small>Напоминание · ${p.time} · демо</small>${p.gift?'<h3>Идеи подарка</h3>'+p.gift:''}${visible(3)?p.links.map(e=>`<button class="item" onclick="dialog.close();readEntry(${entries.indexOf(e)})">${badge(3)}<span>${e[2]}</span></button>`).join(''):''}<div class="row"><button class="primary" onclick="people.edit(${i})">Изменить</button><button onclick="people.remove(${i})">Удалить</button></div></div>`)
}
function remove(i){
 dialog.close();modal('Удалить контакт?',`<p class="person">${book[i].name} · даты исчезнут из календаря. Записи дневника останутся.</p><button class="primary" onclick="people.confirmDelete(${i})">Да, удалить</button><button onclick="dialog.close();people.card(${i})">Отмена</button>`)
}
function confirmDelete(i){book.splice(i,1);dialog.close();group=0;queryText='';render()}
function addDate(d='',t=''){
 $('#special').insertAdjacentHTML('beforeend',`<div class="nutri"><input placeholder="Годовщина" name="occasion" value="${t}"><input type="date" name="when" value="${d}"></div>`)
}
function edit(i=-1){
 editing=i
 if(dialog.open)dialog.close()
 const p=book[i]||{group:'Друзья',time:'09:00',links:[],dates:[]}
 modal('Контакт · демо',`<form id="person"><small>Используйте только вымышленные данные.</small>${[['Имя','name','text','required'],['Группа или своя категория','group','text','list="groupNames" required'],['Телефон','phone','tel'],['Email','email','email'],['День рождения','birth','date'],['Время напоминания','time','time','required'],['Заметки','notes'],['Идеи подарка','gift']].map(([s,k,t='text',attr=''])=>`<label>${s}<input maxlength="120" name="${k}" type="${t}" value="${p[k]||''}" ${attr}></label>`).join('')}<datalist id="groupNames">${groups().slice(1).map(s=>'<option value="'+s+'">').join('')}</datalist><div id="special"></div><button type="button" class="link" onclick="people.addDate()">＋ Важная дата</button>${visible(3)?'<details><summary>Связать записи дневника</summary>'+entries.map((e,k)=>e[0]===3?`<label class="item"><input style="width:20px" type="checkbox" name="entry" value="${k}" ${p.links.includes(e)?'checked':''}><span>${e[2]}</span></label>`:'').join('')+'</details>':''}<button class="primary">Сохранить</button></form>`)
 p.dates.forEach(a=>addDate(...a))
 $('#person').onsubmit=e=>{
 e.preventDefault()
 const f=new FormData(e.target),v={}
 for(const key of ['name','group','phone','email','birth','time','notes','gift'])v[key]=escapeText(f.get(key).trim())
 if(!v.name||!v.group)return
 v.links=visible(3)?f.getAll('entry').map(k=>entries[k]):p.links
 v.dates=f.getAll('when').map((d,k)=>[d,escapeText(f.getAll('occasion')[k])||'Важная дата']).filter(a=>a[0])
 const k=editing<0?book.length:editing
 if(book[k])Object.assign(book[k],v);else book[k]=identify(v);group=0;queryText='';dialog.close();render();card(k)
 }
}
return {show,card,edit,remove,confirmDelete,addDate,searchPeople,filterPeople,book,upcoming,near}
})()



const dashboard=(()=>{
 function snapshotCards(){
 const {plannedNow,done}=habits.counts(),foodToday=food.rows.filter(r=>r.day===today)
 const tasks=day(today).filter(e=>e[0]===2),steps=collections.data[40].find(r=>r[0]==='Шаги'&&r[2]===today)
 const data=[
 [4,'Свободно до зарплаты',money.free().toLocaleString('ru')+' ₽','money.go(0)'],
 [6,'Сон',activity.sleep(today)?activity.duration(activity.sleep(today)):null],
 [22,'Питание · ккал',foodToday.length?food.fmt(food.total(foodToday)[0])+' / '+food.goal[0]:null,'food.selectDate(today)'],
 [9,'Привычки',plannedNow.length?done.length+' из '+plannedNow.length:null],
 [2,'Личные задачи · готово',tasks.length?tasks.filter(e=>e[3]).length+' из '+tasks.length:null,'tasksHub.reset();render()'],
 [40,'Шаги',steps?.[1].toLocaleString('ru')]
 ].filter(([n])=>visible(n)&&!hiddenTiles.has(n)).sort((a,b)=>tiles.indexOf(a[0])-tiles.indexOf(b[0]))
 return '<div class="snapshot">'+data.map(([n,t,v,action])=>`<button onclick="go(${n});${action||''}">${badge(n)}<span><small>${t}</small><strong>${v??'Нет данных'}</strong></span></button>`).join('')+'</div>'+(data.length?'':link('Выбрать модули',12))
 }
 return {snapshotCards}
})()

const jobBoard=(()=>{
 let drag=null,frame,hold,block=false
 function move(job,to){
 if(job[3]===to)return
 job[3]=to
 job[6].push('18 июня · '+states[to])
 }
 function paint(){
 const d=drag
 if(!d?.ghost)return
 d.ghost.style.transform=`translate(${Math.min(innerWidth-d.ghost.offsetWidth-6,Math.max(6,d.x-55))}px,${d.y-28}px)`
 const target=document.elementFromPoint(d.x,d.y)?.closest('.board section')
 if(d.target!==target){
 d.target?.classList.remove('dropHere');d.target=target
 target?.classList.add('dropHere')
 }
 const edge=innerWidth<940?122:68
 if(d.y>innerHeight-edge)scrollBy(0,10)
 else if(d.y<80)scrollBy(0,-10)
 frame=requestAnimationFrame(paint)
 }
 function begin(){
 if(!drag)return
 const d=drag
 d.ghost=document.createElement('div')
 d.ghost.className='jobGhost'
 d.ghost.innerHTML=d.job[0]
 document.body.append(d.ghost)
 d.card.classList.add('pickedJob')
 d.card.setPointerCapture(d.id)
 paint()
 }
 function finish(commit){
 if(!drag)return
 const d=drag;drag=null
 clearTimeout(hold);cancelAnimationFrame(frame)
 if(!d.ghost)return
 d.card.classList.remove('pickedJob');d.target?.classList.remove('dropHere');d.ghost.remove()
 block=true;setTimeout(()=>block=false,250)
 if(!commit||!d.target)return
 const to=[...document.querySelectorAll('.board section')].indexOf(d.target)
 if(to<0||to===d.job[3])return
 move(d.job,to);render()
 const el=$('[data-job="'+d.job.uid+'"]')
 el?.focus({preventScroll:true});el?.scrollIntoView({block:'nearest'})
 }
 document.addEventListener('pointerdown',e=>{
 const card=e.target.closest('.board [data-job]')
 if(!card||drag||!e.isPrimary||e.button!==0)return
 const touch=e.pointerType==='touch'
 if(touch&&!e.target.closest('.grip'))return
 drag={id:e.pointerId,card,job:jobs.find(j=>j.uid===+card.dataset.job),x:e.clientX,y:e.clientY}
 if(touch)hold=setTimeout(begin,230)
 })
 document.addEventListener('pointermove',e=>{
 if(drag?.id!==e.pointerId)return
 const distance=Math.hypot(e.clientX-drag.x,e.clientY-drag.y)
 if(!drag.ghost&&distance<6)return
 drag.x=e.clientX;drag.y=e.clientY
 if(!drag.ghost){clearTimeout(hold);begin()}
 })
 document.addEventListener('pointerup',e=>{
 if(drag?.id!==e.pointerId)return
 if(drag.ghost){drag.target?.classList.remove('dropHere');drag.target=document.elementFromPoint(e.clientX,e.clientY)?.closest('.board section')}
 finish(true)
 })
 document.addEventListener('click',e=>{if(block&&e.target.closest('.board')){e.preventDefault();e.stopImmediatePropagation()}},true)
 document.addEventListener('keydown',e=>{if(e.key==='Escape')finish(false)})
 for(const t of ['pointercancel','lostpointercapture'])document.addEventListener(t,e=>{if(e.pointerId===drag?.id)finish(false)})
 window.addEventListener('blur',()=>finish(false))
 return {move}
})()

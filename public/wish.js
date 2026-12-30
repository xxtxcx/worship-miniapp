'use strict';
/* Побажання: голосування «хочу / можу / вихідний», створення збору й зведення для адміна, підказки при асайні. */
(function(){var st=document.createElement('style');st.textContent=
".wseg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:10px}"
+".wseg button{height:40px;border-radius:10px;border:1px solid var(--line);background:var(--surface2);color:var(--ink);font:inherit;font-size:13px;font-weight:600;cursor:pointer}"
+".wseg button[aria-pressed=true][data-wv=y]{background:var(--ok);border-color:var(--ok);color:var(--surface)}"
+".wseg button[aria-pressed=true][data-wv=k]{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}"
+".wseg button[aria-pressed=true][data-wv=n]{background:var(--warn);border-color:var(--warn);color:var(--surface)}"
+".wcard{padding:14px 16px}.wcard .t2{font-weight:700}.wcard .meta{color:var(--ink2);font-size:13px;margin-top:2px}"
+".wtext{width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:10px;background:var(--surface2);color:var(--ink);font:inherit;padding:10px 12px}"
+".wtag{font-size:12px;font-weight:600;border-radius:7px;padding:3px 8px;white-space:nowrap;background:var(--surface2);color:var(--ink2)}"
+".wtag.y{background:color-mix(in srgb,var(--ok) 16%,transparent);color:var(--ok)}.wtag.k{background:var(--accent-soft);color:var(--accent)}.wtag.n{background:var(--warn-soft);color:var(--warn)}"
+".wnames{font-size:13px;margin-top:6px;line-height:1.5}.wcheck{display:flex;gap:12px;align-items:center;padding:12px 16px;border-top:1px solid var(--line)}.wcheck:first-child{border-top:0}.wcheck input{width:20px;height:20px;accent-color:var(--accent)}";
document.head.appendChild(st)})();

var WISH_L={y:'Хочу',k:'Можу',n:'Вихідний'};
var WMON=['січня','лютого','березня','квітня','травня','червня','липня','серпня','вересня','жовтня','листопада','грудня'];
var WMONN=['Січень','Лютий','Березень','Квітень','Травень','Червень','Липень','Серпень','Вересень','Жовтень','Листопад','Грудень'];
function wDay(d){return wds(d).replace(/^./,function(c){return c.toUpperCase()})+', '+(+d.slice(8,10))+' '+WMON[+d.slice(5,7)-1]}
function wShort(d){return (+d.slice(8,10))+' '+WMON[+d.slice(5,7)-1]}
function wIso(x){return x.getFullYear()+'-'+('0'+(x.getMonth()+1)).slice(-2)+'-'+('0'+x.getDate()).slice(-2)}

function loadWish(openIfAsked){
  api('/api/poll').then(function(r){S.wish=r;
    if(openIfAsked&&r.poll){S.tab='cal';wishOpen()}
    else if(openIfAsked){toast('Зараз немає активного голосування')}
    render()}).catch(function(){if(openIfAsked)toast('Не вдалося завантажити голосування')})}
function wishStartParam(){var p=tg&&tg.initDataUnsafe&&tg.initDataUnsafe.start_param;return p||new URLSearchParams(location.search).get('startapp')||''}

function wishOpen(){
  var W=S.wish,m=W.mine;
  S.stack.push({type:'wvote',pollId:W.poll.id,answers:m?Object.assign({},m.answers):{},comment:m?m.comment:'',busy:false});render()}

/* Картка у «Графіку» та на порожній «Неділі» */
function wishCard(noAdmin){
  var W=S.wish;if(!W)return '';
  var p=W.poll,out='';
  if(p&&p.open){out+='<div class="card wcard"><div class="t2">'+esc(p.title)+'</div><div class="meta">'+(W.mine?'Відповідь надіслано. Змінити можна':'Проголосуй')+' до '+wShort(p.deadline)+' включно</div><button class="btn'+(W.mine?' soft':'')+' wide" style="margin-top:10px" data-wact="open">'+(W.mine?'Змінити відповідь':'Проголосувати')+'</button></div>'}
  if(S.me.isAdmin&&!noAdmin){out+=wishAdmin()}
  return out}
function wishAdmin(){
  var W=S.wish;if(!W||!S.me.isAdmin)return '';var p=W.poll,out='';
  {out+='<div class="schedbar">'+(p?'<button class="btn soft" data-wact="results">Побажання'+(W.admin?' · '+(W.admin.total-W.admin.waiting.length)+' з '+W.admin.total:'')+'</button>':'')+'<button class="btn ghost" data-wact="new">Зібрати побажання</button></div>'}
  return out}

/* ---------- Голосування ---------- */
function wCount(L){return S.wish.poll.dates.filter(function(d){return L.answers[d.d]}).length}
function wSendLabel(L){var n=wCount(L),all=S.wish.poll.dates.length;return L.busy?'Надсилаю…':n<all?'Відмічено '+n+' з '+all:(S.wish.mine?'Зберегти зміни':'Надіслати')}
function wvoteLayer(L){
  var p=S.wish.poll;
  return '<div class="layer" data-layer="wvote"><div class="lhead"><button class="iconbtn" data-back aria-label="Назад">←</button><div class="t">'+esc(p.title)+'</div></div>'
  +'<div class="screen" id="wscreen"><div class="pad"><div class="note">'+esc(S.me.name)+', відміть кожну дату. Відповіді бачить лише адмін. До '+wShort(p.deadline)+' включно.</div>'
  +p.dates.map(function(d){return '<div class="card wcard"><div class="t2">'+wDay(d.d)+'</div>'+(d.t?'<div class="meta">'+esc(d.t)+'</div>':'')+'<div class="wseg" role="group" aria-label="'+wDay(d.d)+'">'+['y','k','n'].map(function(v){return '<button data-wd="'+d.d+'" data-wv="'+v+'" aria-pressed="'+(L.answers[d.d]===v)+'">'+WISH_L[v]+'</button>'}).join('')+'</div></div>'}).join('')
  +'<textarea class="wtext" id="wcomment" rows="2" maxlength="500" placeholder="Коментар, напр.: 13-го тільки вокал">'+esc(L.comment)+'</textarea></div></div>'
  +'<div class="lfoot"><button class="btn" id="wsend" data-wact="send" style="flex:1"'+(p.open?'':' disabled')+'>'+(p.open?wSendLabel(L):'Голосування закрите')+'</button></div></div>'}

/* ---------- Зведення для адміна ---------- */
function wNames(ids){return ids.map(function(i){return esc(personName(i))}).join(', ')}
function wresLayer(){
  var W=S.wish,p=W.poll,A=W.admin,done=A.total-A.waiting.length;
  var dates=p.dates.map(function(d){var v=(A.byDate[d.d]||{}).votes||{},g={y:[],k:[],n:[]};Object.keys(v).forEach(function(i){if(g[v[i]])g[v[i]].push(i)});
    return '<details class="card wcard"><summary style="cursor:pointer;list-style:none"><div class="t2">'+wDay(d.d)+(d.t?' <span class="voc">'+esc(d.t)+'</span>':'')+'</div><div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">'+['y','k','n'].map(function(k){return '<span class="wtag '+k+'">'+WISH_L[k]+' '+g[k].length+'</span>'}).join('')+'</div></summary>'
     +['y','k','n'].map(function(k){return g[k].length?'<div class="wnames"><b>'+WISH_L[k]+':</b> '+wNames(g[k])+'</div>':''}).join('')+'</details>'}).join('');
  return '<div class="layer" data-layer="wres"><div class="lhead"><button class="iconbtn" data-back aria-label="Назад">←</button><div class="t">'+esc(p.title)+'</div></div>'
  +'<div class="screen" id="wscreen"><div class="pad"><div class="card wcard"><div class="t2">Відповіли '+done+' з '+A.total+'</div><div class="meta">'+(p.open?'Відкрите до '+wShort(p.deadline)+' включно':'Голосування закрите')+'</div><span class="bar" style="display:block;height:5px;border-radius:3px;background:var(--surface2);margin-top:8px;overflow:hidden"><i style="display:block;height:100%;background:var(--accent);width:'+(A.total?Math.round(done/A.total*100):0)+'%"></i></span></div>'
  +(A.waiting.length?'<div class="card wcard"><div class="t2">Ще не відповіли ('+A.waiting.length+')</div><div class="wnames">'+wNames(A.waiting)+'</div></div>':'')
  +dates+(A.comments.length?'<div class="card wcard"><div class="t2">Коментарі</div>'+A.comments.map(function(c){return '<div class="wnames"><b>'+esc(personName(c.id))+':</b> '+esc(c.text)+'</div>'}).join('')+'</div>':'')
  +'<div class="note">Натисніть на дату, щоб побачити імена.</div>'
  +(p.open?'<button class="btn soft wide" data-wact="share">Поділитися в чат</button>'+(A.waiting.length?'<button class="btn soft wide" data-wact="remind">Нагадати тим, хто не відповів</button>':'')+'<button class="btn ghost danger wide" data-wact="close">'+(S.wclose?'Точно закрити?':'Закрити голосування')+'</button>':'')
  +'</div></div></div>'}

/* ---------- Новий збір ---------- */
function wMonthDates(ym){
  var list=S.services.filter(function(s){return s.date.slice(0,7)===ym}).map(function(s){return{d:s.date,t:s.type||'',on:true}});
  var seen={};list=list.filter(function(x){return !seen[x.d]&&(seen[x.d]=1)});
  var x=new Date(ym+'-01T12:00:00'),today=wIso(new Date());
  while(wIso(x).slice(0,7)===ym){var d=wIso(x);if(x.getDay()===0&&!seen[d]&&d>=today)list.push({d:d,t:'',on:true});x.setDate(x.getDate()+1)}
  return list.sort(function(a,b){return a.d.localeCompare(b.d)})}
function wnewState(){
  var n=new Date(),months=[0,1,2].map(function(i){var x=new Date(n.getFullYear(),n.getMonth()+i,1,12);return wIso(x).slice(0,7)});
  var ym=n.getDate()>15?months[1]:months[0],dl=new Date(Date.now()+3*864e5);
  return{type:'wnew',months:months,ym:ym,dates:wMonthDates(ym),deadline:wIso(dl),busy:false}}
function wnewLayer(L){
  return '<div class="layer" data-layer="wnew"><div class="lhead"><button class="iconbtn" data-back aria-label="Назад">←</button><div class="t">Зібрати побажання</div></div>'
  +'<div class="screen" id="wscreen"><div class="pad"><div class="card"><div class="sform"><label>Місяць<select data-wmonth>'+L.months.map(function(m){return '<option value="'+m+'"'+(m===L.ym?' selected':'')+'>'+WMONN[+m.slice(5,7)-1]+' '+m.slice(0,4)+'</option>'}).join('')+'</select></label><label>Дедлайн<input type="date" data-wdl value="'+L.deadline+'" min="'+wIso(new Date())+'"></label></div></div>'
  +'<div class="card">'+(L.dates.length?L.dates.map(function(x,i){return '<label class="wcheck"><input type="checkbox" data-wi="'+i+'"'+(x.on?' checked':'')+'><span><b>'+wDay(x.d)+'</b>'+(x.t?'<br><span class="rowsub">'+esc(x.t)+'</span>':'')+'</span></label>'}).join(''):'<div class="empty">Дат поки немає. Додайте нижче.</div>')+'</div>'
  +'<div class="card"><div class="sform"><label>Додати дату<input type="date" data-wadd min="'+wIso(new Date())+'"></label></div></div>'
  +(S.wish&&S.wish.poll&&S.wish.poll.open?'<div class="note">Поточне голосування «'+esc(S.wish.poll.title)+'» закриється, коли ви створите нове.</div>':'')+'</div></div>'
  +'<div class="lfoot"><button class="btn" data-wact="create" style="flex:1"'+(L.busy?' disabled':'')+'>'+(L.busy?'Створюю…':'Створити')+'</button></div></div>'}

function wishLayer(l){if(l.type!=='wnew'&&!(S.wish&&S.wish.poll))return '';return l.type==='wvote'?wvoteLayer(l):l.type==='wres'?wresLayer():wnewLayer(l)}

/* ---------- Асайн ---------- */
function wishDay(date){return S.wish&&S.wish.admin&&S.wish.admin.byDate[date]||null}
function wishVote(date,id){var d=wishDay(date);return d&&d.votes[id]||''}
function wishMonthLoad(id,date){var n=0;S.services.forEach(function(u){if(!date||u.date.slice(0,7)!==date.slice(0,7)||(S.sched&&u.id===S.sched.id))return;if((u.lineup||[]).some(function(r){return(r.ids||[]).indexOf(id)>-1}))n++});return n}
/* Групує людей за відповіддю на дату служіння; row(p, tag, note) малює рядок */
function wishGroups(date,list,row){
  var d=wishDay(date);if(!d)return null;
  return [['y','Хочуть'],['k','Можуть'],['','Без відповіді'],['n','Вихідний']].map(function(g){
    var l=list.filter(function(p){return (d.votes[p.id]||'')===g[0]});if(!l.length)return '';
    return '<div class="mon" style="padding:10px 16px 2px">'+g[1]+' · '+l.length+'</div>'+l.map(function(p){return row(p,g[0]?'<span class="wtag '+g[0]+'">'+WISH_L[g[0]]+'</span>':'',d.notes[p.id]||'')}).join('')}).join('')}

/* ---------- Дії ---------- */
function wPost(body){return api('/api/poll',{method:'POST',body:body})}
function wFail(e){hap('err');toast((e.data&&e.data.message)||'Не вдалося. Спробуйте ще раз');}
document.addEventListener('click',function(e){
  var b=e.target.closest('button');if(!b||b.disabled)return;var d=b.dataset,L=S.stack[S.stack.length-1];
  if(d.wd&&L&&L.type==='wvote'){L.answers[d.wd]=d.wv;b.parentNode.querySelectorAll('button').forEach(function(x){x.setAttribute('aria-pressed',x===b)});$('#wsend').textContent=wSendLabel(L);hap('sel');return}
  var a=d.wact;if(!a)return;hap('light');
  if(a==='open'){wishOpen();return}
  if(a==='results'){S.wclose=false;S.stack.push({type:'wres'});render();loadWish();return}
  if(a==='new'){S.stack.push(wnewState());render();return}
  if(a==='send'){
    if(L.busy)return;var miss=S.wish.poll.dates.filter(function(x){return !L.answers[x.d]});
    if(miss.length){hap('err');toast('Ще не відмічено: '+wShort(miss[0].d));var el=document.querySelector('[data-wd="'+miss[0].d+'"]');if(el)el.closest('.card').scrollIntoView({block:'center',behavior:'smooth'});return}
    L.busy=true;render();
    wPost({action:'vote',pollId:L.pollId,answers:L.answers,comment:L.comment}).then(function(r){S.wish=r;S.stack=S.stack.filter(function(x){return x!==L});hap('ok');toast('Дякуємо, відповідь надіслано');render()}).catch(function(err){L.busy=false;render();wFail(err);if(err.status===409)loadWish()});return}
  if(a==='create'){
    var dates=L.dates.filter(function(x){return x.on}).map(function(x){return{d:x.d,t:x.t}});
    if(!dates.length){toast('Оберіть хоча б одну дату');return}
    L.busy=true;render();
    wPost({action:'create',dates:dates,deadline:L.deadline}).then(function(r){S.wish=r;S.wclose=false;S.stack=S.stack.filter(function(x){return x!==L});S.stack.push({type:'wres'});hap('ok');toast('Готово. Поділіться в чат');render()}).catch(function(err){L.busy=false;render();wFail(err)});return}
  if(a==='share'){
    if(!(tg&&tg.initData&&tg.shareMessage)){toast('Поділитись можна лише в оновленому Telegram');return}
    wPost({action:'share'}).then(function(r){tg.shareMessage(r.id,function(ok){if(ok)toast('Надіслано в чат')})}).catch(wFail);return}
  if(a==='remind'){b.disabled=true;wPost({action:'remind'}).then(function(r){hap('ok');toast('Нагадування: '+r.sent+' з '+r.total+'. Деталі в «Розсилках»')}).catch(function(err){b.disabled=false;wFail(err)});return}
  if(a==='close'){if(!S.wclose){S.wclose=true;b.textContent='Точно закрити?';return}wPost({action:'close'}).then(function(r){S.wish=r;S.wclose=false;toast('Голосування закрите');render()}).catch(wFail);return}
});
document.addEventListener('input',function(e){var L=S.stack[S.stack.length-1];if(L&&L.type==='wvote'&&e.target.id==='wcomment')L.comment=e.target.value});
document.addEventListener('change',function(e){
  var L=S.stack[S.stack.length-1],t=e.target;if(!L||L.type!=='wnew')return;
  if(t.dataset.wi!==undefined){L.dates[+t.dataset.wi].on=t.checked;return}
  if(t.dataset.wdl!==undefined){L.deadline=t.value;return}
  if(t.dataset.wmonth!==undefined){L.ym=t.value;L.dates=wMonthDates(t.value);render();return}
  if(t.dataset.wadd!==undefined&&t.value){if(!L.dates.some(function(x){return x.d===t.value}))L.dates.push({d:t.value,t:'',on:true});L.dates.sort(function(a,b){return a.d.localeCompare(b.d)});render()}
});

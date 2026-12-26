'use strict';
const $=s=>document.querySelector(s), all=s=>Array.from(document.querySelectorAll(s));
const num=n=>String(n).padStart(2,'0');
const ico=id=>`<svg aria-hidden="true"><use href="#${id}"/></svg>`;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const img=o=>`/figures/${o.image}.png`;
const letters=['A','B'];
const view=$('#view'), zoom=$('#zoom'), help=$('#details'), notice=$('#alert');
let data=null,index=0,saving=false,ready=false,mono=false,enlarged=0,version=0;
function status(text,ok=false){
  $('#sync').classList.toggle('saved',ok);
  $('#sync').innerHTML=ico(ok?'check':'lock')+esc(text);
}
function fail(msg){
  notice.querySelector('span').textContent=msg;
  notice.hidden=false;
  status('请核对状态');
}
async function load(){
  if(saving)return;
  try{
    const r=await fetch('/api/state',{cache:'no-store'}); if(!r.ok)throw Error();
    data=await r.json();
    notice.hidden=true;
    status('仅存本机');
    route();
  }catch{view.innerHTML='<div class="waiting">暂时无法读取选图记录。</div>';fail('连接失败，请启动本机偏好库后重试。')}
}
function getChoice(p){return p.options.findIndex(o=>o.image===p.choice)}
function first(){const n=data.cards.findIndex(p=>!p.choice);return n===-1?0:n}
function current(){return data.cards[index]}
function dest(i){return '#'+data.cards[i].id}
function go(url){
  if(saving)return;
  if(location.hash!==url)location.hash=url;
  else route();
}
function route(){
  if(!data)return;
  zoom.close();help.close();
  const profile=location.hash==='#profile',i=data.cards.findIndex((_,j)=>dest(j)===location.hash);
  if(i>=0)index=i;

  else if(!profile)index=first();
  if(!profile&&current().axis==='配色')mono=false;
  if(!profile && i<0)history.replaceState(null,'',dest(index));
  $('#back').href=dest(index);
  for(const a of all('nav a')){
    if((a.id==='my')===profile)a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
  render();
  window.scrollTo(0,0);
}
function render(){
  const v=++version;
  ready=false;
  view.setAttribute('aria-busy',String(saving));
  if(location.hash==='#profile'){profilePage();return}
  const {cards,profile}=data,p=current(),chosen=getChoice(p);
  document.title=`${p.title} · 选图偏好`;
  const last=index===cards.length-1;
  const progress=cards.map((q,i)=>`<button data-index="${i}" ${i===index?'aria-current="step"':''}
    aria-label="第 ${i+1} 组，${esc(q.title)}，${q.choice?'已选':'待选'}" class="${q.choice?'done':''}" title="${num(i+1)}  ${esc(q.title)} · ${q.axis}"></button>`).join('');
  const figures=p.options.map((o,i)=>{
    const code=letters[i],on=chosen===i;
    return `<article class="${on?'chosen':''}">
      <div class="between"><strong><b>${code}</b>${on?'你的选择':'候选图'}</strong><button class="quiet" data-zoom="${i}" aria-label="放大候选 ${code}">${ico('expand')}放大</button></div>
      <button class="preview" data-zoom="${i}" aria-label="查看图 ${code} 细节"><img src="${img(o)}" alt="${esc(p.title)}，图 ${code}"></button>
      <button class="pick" disabled data-vote="${o.image}" aria-pressed="${on}">${on?ico('check')+'已选':'选'} ${code}</button>
    </article>`;
  }).join('');
  let decision='';
  if(p.choice){
    const label=chosen>=0?`已选 ${letters[chosen]} · ${esc(p.options[chosen].label)}`:
      (p.choice==='tie'?'无偏好，未提取风格':'两张都不喜欢，未提取风格');
    decision=`<div class="decision"><strong>${label}</strong>
      ${chosen>=0?`<label class="scoped"><input id="apply" type="checkbox" ${p.apply?'checked':''}>用于同类图</label>`:''}
      <button id="clear">${ico('undo')}撤销本组</button></div>`;
  }
  const finished=profile.answered===profile.total;
  view.innerHTML=`<div class="between intro">
     <h1>哪张图更适合放进论文？</h1>
     <div class="progress"><div class="between"><b>已选 ${profile.answered} / ${profile.total} 组</b><span>${finished?'已全部完成':'可随时返回改选'}</span></div>
     <div class="steps" role="group" aria-label="选择组别">${progress}</div></div>
    </div>
    <div class="caption">
     <div class="prompt"><span class="tag">${num(index+1)}<span>${esc(p.axis)}</span></span><p>${esc(p.question)}</p></div>
     <div class="bar"><span class="num">${p.width} mm</span>
      <div class="switch" role="group" aria-label="切换预览"><button data-mode="color" aria-pressed="${!mono}">彩色</button><button data-mode="gray" aria-pressed="${mono}">灰度</button></div>
     </div>
    </div>
    <section class="pair ${mono?'gray':''}" aria-label="同宽对照">${figures}</section>
    <div class="actions">
      <div class="bar"><button disabled class="secondary" data-vote="tie" aria-pressed="${p.choice==='tie'}">无偏好</button><button disabled class="secondary" data-vote="neither" aria-pressed="${p.choice==='neither'}">都不喜欢</button></div>
      <div class="bar">
       <button id="previous" class="quiet" ${index===0?'disabled':''}>${ico('prev')}上一组</button>
       <button id="next" class="primary">${last?(p.choice&&!finished?'继续未选':'查看偏好'):(p.choice?'下一组':'跳过本组')}${ico('forward')}</button>
      </div>
    </div>
    ${decision}
    <div class="between foot">
      <div class="source"><a href="${esc(p.url)}" target="_blank" rel="noreferrer">${esc(p.source)}${ico('open')}</a>·<span>${p.layout?'Muse 历史候选':'单项对照'} · ${esc(p.title)}</span></div>
      <span class="minor" id="hint">${mono&&p.axis==='配色'?'本组比较配色，请切回彩色再选择。':'点图放大，选择自动保存到本机'}</span>
      <div class="shortcuts"><kbd>A</kbd><kbd>B</kbd>选图<span class="shortcut-gap"></span><kbd>←</kbd><kbd>→</kbd>切换组别</div>
    </div>`;
  const shots=all('.preview img');
  Promise.all(shots.map(el=>el.decode())).then(()=>{
    if(v!==version)return;
    ready=true;
    buttons();
  }).catch(()=>{if(v===version)fail('图稿没有完整加载，请重新加载后再选。')});
  if(index+1<cards.length)cards[index+1].options.forEach(o=>{new Image().src=img(o)});
}
function buttons(){
  if(!current())return;
  for(const b of all('[data-vote]'))b.disabled=!ready||saving||(mono&&current().axis==='配色');
  for(const b of all('#next,#clear,#apply'))b.disabled=saving;
}
function advance(){
  if(index+1<data.cards.length)go(dest(index+1));
  else if(current().choice&&data.profile.answered<data.profile.total)go(dest(first()));
  else go('#profile');
}
function previous(){if(index>0)go(dest(index-1))}
async function save(choice,apply=current().apply){
  if(saving||!data)return;
  const p=current();
  if(choice===p.choice&&apply===p.apply)return;
  if(choice!==null&&choice!==p.choice&&(!ready||(mono&&p.axis==='配色')))return;
  saving=true;notice.hidden=true;buttons();status('保存中…');view.setAttribute('aria-busy','true');
  const body={id:p.id,revision:p.revision,version:p.version,choice,apply};
  let issue='';
  try{
    const r=await fetch('/api/vote',{method:'POST',headers:{'Content-Type':'application/json','X-Preference-Key':data.token},body:JSON.stringify(body)});
    const result=await r.json();
    if(r.ok){ data=result;status(choice?'已保存到本机':'已撤销本组',true) }
    else{
      issue=result.error;
      if(r.status===409||r.status===403){
        const fresh=await fetch('/api/state',{cache:'no-store'}); if(fresh.ok)data=await fresh.json();
      }
    }
  }catch{issue='连接中断，保存状态未知。请重新加载后核对。'}
  finally{
    saving=false;
    const focused=document.activeElement?.dataset.vote;
    render();
    if(focused)requestAnimationFrame(()=>all('[data-vote]').find(b=>b.dataset.vote===focused)?.focus({preventScroll:true}));
    if(issue)fail(issue);
  }
}

function profilePage(){
  const {cards,profile:p}=data;
  document.title='我的偏好 · Research Figures';
  const action=p.answered<p.total?`<a class="btn primary" href="${dest(first())}">${p.answered?'继续选图':'开始选图'}${ico('forward')}</a>`:'';
  const summary=p.answered?`已选 ${p.answered} / ${p.total} 组，其中 ${p.positive} 组有明确胜者。可随时改选。`:'还没有选图。每次选择都会保存在本机，无需一次选完。';
  const rules=p.rules.map(r=>`<div>
    <b>${esc(r.dimension)}</b><span>${esc(r.label)}</span>
    <span class="minor">${esc(r.scope)}${r.width?' · 相近栏宽':''}</span><small class="minor">${r.examples} 份数据</small>
    </div>`).join('');
  const history=cards.map((q,i)=>{
    const k=getChoice(q);
    const name=k>=0?`选了 ${letters[k]}`:q.choice==='tie'?'无偏好':q.choice==='neither'?'都不喜欢':'还没选';
    const desc=k>=0?esc(q.options[k].label):q.choice?'不推断风格':'';
    return `<a class="entry" href="${dest(i)}" aria-label="回看第 ${i+1} 组，${esc(q.title)}，${name}">
      <span class="num">${num(i+1)}</span>
      ${k>=0?`<img src="${img(q.options[k])}" alt="所选图 ${letters[k]}">`:`<span class="nochoice">${name}</span>`}
      <span><b>${esc(q.title)}</b><small>${q.axis}</small></span>
      <span class="desc">${desc}${k>=0?`<small>${name}${q.apply?'':' · 仅限原图'}</small>`:''}</span>
      <span class="review">${q.choice?'回看':'去选'}${ico('forward')}</span>
    </a>`
  }).join('');
  view.innerHTML=`<div class="profile">
    <div class="between intro">
      <div><h1>我的偏好</h1><p class="explain">${summary}</p></div>
      <div class="bar"><a href="/api/export" class="btn" download>${ico('down')}导出记录</a>${action}</div>
    </div>
    <h2>后续选图会参考什么</h2>
    <p class="explain">同类任务先参考各自的选择。单项细节在两份数据上都选得一致，才会跨任务参考。意见冲突时保留记录，能区分任务才分别采用。数据正确和清晰可读始终优先。</p>
    ${rules?`<div class="rulelist">${rules}</div>`:'<p class="empty">暂时没有可用于新图的偏好。</p>'}
    <section class="history"><h2>逐组回看</h2>${history}</section>
    </div>`;
}
function displayZoom(i){
  enlarged=i;
  if(!$('#large')){
    const photo=new Image();
    photo.id='large';
    $('.pan').append(photo);
  }
  const p=current();
  $('#large').src=img(p.options[i]);
  $('#large').alt=p.title+'，图 '+letters[i];
  $('#zoomtitle').textContent=p.title+' · '+p.axis+(mono?' · 灰度':'');
  zoom.classList.toggle('gray',mono);
  for(const el of all('[data-show]'))el.setAttribute('aria-pressed',String(Number(el.dataset.show)===i));
  if(!zoom.open)zoom.showModal();
}
function scale(){
  const on=$('#large').classList.toggle('original');
  $('#scale').textContent=on?'适应窗口':'原始尺寸';
}
document.addEventListener('click',e=>{
  const b=e.target.closest('button');
  if(e.target===zoom||e.target===help){
    const r=e.target.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();
  }
  if(e.target.id==='large')return scale();
  if(!b||b.disabled)return;
  const d=b.dataset;
  if(b.classList.contains('dismiss'))return b.closest('dialog').close();
  if(b.id==='help')return help.showModal();
  if(b.id==='retry')return load();
  if(!data)return;
  if(d.index!==undefined)return go(dest(Number(d.index)));
  if(d.zoom!==undefined)return displayZoom(Number(d.zoom));
  if(d.show!==undefined)return displayZoom(Number(d.show));
  if(d.vote)return save(d.vote);
  if(d.mode){
    mono=d.mode==='gray';
    render();
    $('[data-mode='+d.mode+']').focus({preventScroll:true});
  }
  if(b.id==='next')advance();
  if(b.id==='previous')previous();
  if(b.id==='scale')scale();
  if(b.id==='clear')save(null,true);
});
document.addEventListener('change',e=>{if(e.target.id==='apply')save(current().choice,e.target.checked)});
document.addEventListener('keydown',e=>{
  if(!data||e.altKey||e.ctrlKey||e.metaKey||e.isComposing||e.repeat||help.open||location.hash==='#profile')return;
  if(zoom.open){
    if(['ArrowLeft','ArrowRight'].includes(e.key)&&!$('#large').classList.contains('original')){e.preventDefault();displayZoom(1-enlarged)}
    return;
  }
  if(saving)return;
  if(e.key==='ArrowRight'){e.preventDefault();advance()}
  if(e.key==='ArrowLeft'){e.preventDefault();previous()}
  const n=letters.indexOf(e.key.toUpperCase());
  if(n>=0&&ready)save(current().options[n].image);
});
zoom.addEventListener('close',()=>{if($('#large').classList.contains('original'))scale()});
window.addEventListener('hashchange',route);
load();

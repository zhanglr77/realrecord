// RealRecord 页面脚本。数据来自 DATA（构建时内嵌）。
const $=(s,r)=>(r||document).querySelector(s);
function h(tag,attrs,kids){const e=document.createElement(tag);
  if(attrs)for(const k in attrs){const v=attrs[k];if(v==null||v===false)continue;
    if(k==='class')e.className=v;else if(k==='text')e.textContent=v;else if(k==='html')e.innerHTML=v;
    else if(k.startsWith('on'))e.addEventListener(k.slice(2),v);else e.setAttribute(k,v===true?'':v)}
  (kids||[]).forEach(c=>{if(c==null||c===false)return;e.appendChild(typeof c==='string'?document.createTextNode(c):c)});return e}
const store={get(k){try{return localStorage.getItem(k)}catch(e){return null}},set(k,v){try{localStorage.setItem(k,v)}catch(e){}}};

const RUNS={},EVALS={},RECIPES={};
DATA.runs.forEach(r=>RUNS[r.id]=r);DATA.evals.forEach(e=>EVALS[e.id]=e);(DATA.recipes||[]).forEach(c=>RECIPES[c.id]=c);
const KIND={scratch:'从头训',pretrain:'预训练',finetune:'微调',posttrain:'后训练'};
const STATUS={finished:'已完成',running:'进行中',failed:'失败',stopped:'已停止',superseded:'已被取代'};
const RESULT={success:'成功',fail:'失败',partial:'部分',invalid:'无效',unlabeled:'未标注'};
/* CAMS 必须在首次 render() 之前定义：直接打开评测详情链接时，未初始化也会白屏 */
const CAMS=[['head','头部'],['left_wrist','左腕'],['right_wrist','右腕']];

function fmtLr(x){return x==null?'未记录':x.toExponential(0).replace('e-0','e-').replace('e+0','e')}
function fmtNum(x,d){return x==null?'—':Number(x).toLocaleString('en-US',{maximumFractionDigits:d==null?0:d})}
function fmtLoss(x){return x==null?'—':x.toFixed(x<0.1?4:3)}
function dateOf(iso){return iso?iso.slice(0,10):'—'}
function basename(p){return (p||'').split('/').filter(Boolean).pop()||p||''}
function missing(t){return h('span',{class:'missing',text:t||'缺'})}

const tagOf=x=>x._sample?'样本':x._pending?'待登记':null;
/* ---------- 迷你曲线 ---------- */
function spark(curve,w,hh){
  const ys=(curve&&curve.loss||[]).filter(v=>v!=null);
  if(ys.length<2)return h('span',{class:'sub',text:'无曲线'});
  const lo=Math.min(...ys),hi=Math.max(...ys),n=ys.length;
  // 取对数纵轴：loss 从 0.18 降到 0.008，线性轴上后半段是一条平线
  const L=v=>Math.log10(Math.max(v,1e-6)),a=L(lo),b=L(hi),span=(b-a)||1;
  const pts=ys.map((v,i)=>[2+(w-4)*i/(n-1),2+(hh-4)*(1-(L(v)-a)/span)]);
  const d=pts.map((p,i)=>(i?'L':'M')+p[0].toFixed(1)+' '+p[1].toFixed(1)).join('');
  const ns='http://www.w3.org/2000/svg';
  const s=document.createElementNS(ns,'svg');s.setAttribute('width',w);s.setAttribute('height',hh);s.setAttribute('viewBox','0 0 '+w+' '+hh);s.setAttribute('class','spark');
  s.setAttribute('role','img');s.setAttribute('aria-label','训练 loss 曲线，纵轴为对数，从 '+fmtLoss(ys[0])+' 到 '+fmtLoss(ys[n-1]));
  const p=document.createElementNS(ns,'path');p.setAttribute('d',d);p.setAttribute('fill','none');p.setAttribute('stroke','var(--accent)');p.setAttribute('stroke-width','1.4');s.appendChild(p);
  const e=document.createElementNS(ns,'circle');e.setAttribute('cx',pts[n-1][0]);e.setAttribute('cy',pts[n-1][1]);e.setAttribute('r','2.4');e.setAttribute('fill','var(--accent)');s.appendChild(e);
  return s}

/* ---------- 评测汇总 ---------- */
function closedEvalsOf(run){return (run.evals_closed||[]).map(i=>EVALS[i]).filter(Boolean)}
function openEvalsOf(run){return (run.evals_offline||[]).map(i=>EVALS[i]).filter(Boolean)}
function trialStats(ev){
  const t=(ev.closed_loop&&ev.closed_loop.trials)||[];
  const c={success:0,fail:0,partial:0,invalid:0,unlabeled:0};t.forEach(x=>c[x.result]++);
  const labeled=t.length-c.unlabeled;
  return {n:t.length,labeled,...c,videos:t.reduce((a,x)=>a+(x.videos||[]).length,0),
    rate:labeled?c.success/labeled:null,enough:t.length>=((ev.closed_loop&&ev.closed_loop.min_trials_required)||3)}}
/* 沿训练链找预训练基座代码：如 v4 R_h1000 · 1000h；官方基座单列 */
function pretrainBadgeOf(run){
  let cur=run,official=false;const seen=new Set();
  while(cur&&!seen.has(cur.id)){
    seen.add(cur.id);
    const rid=cur.recipe_id||'';
    if(rid.startsWith('rc-robopretrain-')){
      const rec=RECIPES[rid],nm=(rec&&rec.name)||cur.name||'';
      const cm=nm.match(/v4\s+([A-Za-z0-9_]+)/),hm=nm.match(/[（(](\d+)h[）)]/);
      let code=cm?'v4 '+cm[1]:rid.replace('rc-robopretrain-','').toUpperCase();
      if(code.startsWith('v4 C_r0p5'))code='v4 C_r0p5';
      return {code,hrs:hm?hm[1]+'h':null,full:nm};}
    if(cur.base&&/tau-0-vla-base/.test(cur.base.model_path||''))official=true;
    const bid=cur.base&&cur.base.base_run_id;
    cur=bid?RUNS[bid]:null;}
  return official?{code:'官方 tau-0-vla-base',hrs:'无预训练配比',full:'官方 tau-0-vla-base（无 robopretrain 预训练混合）'}:null}
function recipeBadgeOf(e){
  const b=pretrainBadgeOf(RUNS[e.run_id]||{});if(!b)return null;
  return h('span',{class:'recipe-badge',title:b.full},['配比 '+b.code+(b.hrs?' · '+b.hrs:'')])}
/* ---------- 实验测试：配比 × 训练阶段 ---------- */
const EXP_STAGES=[['zero','预训练 zero-shot'],['n110','n110 微调 · 10k'],['n110c','n110 续训 · 累计 20k'],['n122','n122 部署版']];
const EXP_ROWS=[['rc-robopretrain-v4-r-h1000','v4 R_h1000','1000h'],['rc-robopretrain-v4-r-h500','v4 R_h500','500h'],['rc-robopretrain-v4-c-r0p5','v4 C_r0p5','1000h'],['rc-robopretrain-v4-j-h1000','v4 J_h1000','1000h'],['rc-robopretrain-v4-m-h1000','v4 M_h1000','1000h'],['official','官方 tau-0-vla-base','无预训练配比']];
function expRowKey(run){
  let cur=run;const seen=new Set();
  while(cur&&!seen.has(cur.id)){
    seen.add(cur.id);
    const rid=cur.recipe_id||'';
    if(rid.startsWith('rc-robopretrain-'))return rid;
    if(cur.base&&/tau-0-vla-base/.test(cur.base.model_path||''))return 'official';
    const bid=cur.base&&cur.base.base_run_id;cur=bid?RUNS[bid]:null}
  return null}
function expStageOf(run){
  if(run.kind==='pretrain')return 'zero';
  if(/n122/.test(run.id))return 'n122';
  if(/_c10k|-c10k/.test(run.id))return 'n110c';
  if((run.recipe_id||'')==='rc-t07-insertpen-n110')return 'n110';
  return null}
const testTypeOf=e=>((e.closed_loop||{}).test_type)||'regular';
function expMetrics(evals){
  let n=0,lab=0,succ=0,durSum=0,durN=0,vids=0,streak=0,latest='';
  evals.forEach(e=>{
    if(e.date>latest)latest=e.date;
    let runStreak=0;
    ((e.closed_loop||{}).trials||[]).forEach(t=>{
      if(t.result==='invalid'){runStreak=0;return}
      n++;vids+=(t.videos||[]).length;
      if(t.duration_s!=null){durSum+=t.duration_s;durN++}
      if(t.result==='success'){lab++;succ++;runStreak++;if(runStreak>streak)streak=runStreak}
      else if(t.result==='fail'||t.result==='partial'){lab++;runStreak=0}
      else runStreak=0})});
  return {n,lab,succ,rate:lab?succ/lab:null,avgDur:durN?durSum/durN:null,vids,streak,latest}}
/* 新一轮验证基线：此前试验均为探索性运行，不计入成功率/耗时/稳定性统计 */
const VALIDATION_START='2026-12-19T21:38:08+08:00';
const VALIDATION_TARGET=10;
const VALIDATION_GROUPS=[
  ['n110 微调 · 10k',['tr-t07-n110-v4-r-h1000','tr-t07-n110-v4-r-h500','tr-t07-n110-v4-c-r0p5-39546','tr-t07-n110-v4-j-h1000','tr-t07-n110-m-h1000-46137','tr-t07-n110-tau0-base']],
  ['n110 续训 c10k · 累计 20k',['tr-t07-n110-v4-r-h1000-c10k','tr-t07-n110-v4-r-h500-c10k','tr-t07-n110-v4-c-r0p5-39546-c10k','tr-t07-n110-v4-j-h1000-c10k','tr-t07-n110-m-h1000-46137-c10k','tr-t07-n110-tau0-base-c10k']]];
function expTrialTime(e,t){
  const rd=(t&&t.run_dir)||'';
  const m=rd.match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/);
  if(m)return new Date(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+m[6]);
  const s=(e.deployment&&e.deployment.server&&e.deployment.server.started)||(e.source&&e.source.imported_at);
  if(s){const d=new Date(s);if(!isNaN(d))return d}
  return e.date?new Date(e.date+'T00:00:00+08:00'):null}
function sinceValidation(e){
  if((e.closed_loop||{}).supplemental)return null;
  const trials=((e.closed_loop||{}).trials||[]).filter(t=>{if(t.result==='invalid')return false;const tm=expTrialTime(e,t);return tm&&tm>=new Date(VALIDATION_START)});
  if(!trials.length)return null;
  return {...e,closed_loop:{...(e.closed_loop||{}),trials}}}
function validationStatsForRun(runId){
  let n=0,succ=0,lab=0,durSum=0,durN=0,vids=0,latest='';
  (DATA.evals||[]).filter(e=>e.type==='closed_loop'&&e.run_id===runId&&testTypeOf(e)==='regular'&&!((e.closed_loop||{}).supplemental)).forEach(e=>{
    ((e.closed_loop||{}).trials||[]).forEach(t=>{
      if(t.result==='invalid')return;
      const tm=expTrialTime(e,t);if(!tm||tm<new Date(VALIDATION_START))return;
      n++;vids+=(t.videos||[]).length;
      if(t.duration_s!=null){durSum+=t.duration_s;durN++}
      if(t.result==='success'){lab++;succ++}
      else if(t.result==='fail'||t.result==='partial')lab++;
      const d=tm.toISOString().slice(0,10);if(d>latest)latest=d})});
  return {n,succ,lab,rate:lab?succ/lab:null,avgDur:durN?durSum/durN:null,vids,latest,remaining:Math.max(0,VALIDATION_TARGET-n)}}
function expUnit(evals){
  let lab=0,succ=0;
  evals.forEach(e=>{const s=trialStats(e);lab+=s.labeled;succ+=s.success});
  return lab?Math.round(succ/lab*100)+'%（'+succ+'/'+lab+'）':'未标注'}
const EXP_SERVER_CFG={
  'tr-t07-n110-v4-r-h1000':'tau0_t07_n110_v4_r_h1000.json','tr-t07-n110-v4-r-h500':'tau0_t07_n110_v4_r_h500.json',
  'tr-t07-n110-v4-c-r0p5-39546':'tau0_t07_n110_v4_c_r0p5_39546.json','tr-t07-n110-v4-j-h1000':'tau0_t07_n110_v4_j_h1000.json',
  'tr-t07-n110-m-h1000-46137':'tau0_t07_n110_v4_m_h1000_46137.json','tr-t07-n110-tau0-base':'tau0_t07_n110_tau0_base.json',
  'tr-t07-n110-v4-r-h1000-c10k':'tau0_t07_n110_v4_r_h1000_c10k.json','tr-t07-n110-v4-r-h500-c10k':'tau0_t07_n110_v4_r_h500_c10k.json',
  'tr-t07-n110-v4-c-r0p5-39546-c10k':'tau0_t07_n110_v4_c_r0p5_39546_c10k.json','tr-t07-n110-v4-j-h1000-c10k':'tau0_t07_n110_v4_j_h1000_c10k.json',
  'tr-t07-n110-m-h1000-46137-c10k':'tau0_t07_n110_v4_m_h1000_46137_c10k.json','tr-t07-n110-tau0-base-c10k':'tau0_t07_n110_tau0_base_c10k.json',
  'tr-t07-n122-v4-r-h1000-c10k':'tau0_t07_n122_r1000.json','tr-t07-n122-tau0-base-c10k':'tau0_t07_n122_tau0base.json'};
const EXP_VARIANT={
  'tr-t07-n110-v4-r-h1000':'tau0-n110-v4-r-h1000-manager','tr-t07-n110-v4-r-h500':'tau0-n110-v4-r-h500-manager',
  'tr-t07-n110-v4-c-r0p5-39546':'tau0-n110-v4-c-r0p5-manager','tr-t07-n110-v4-j-h1000':'tau0-n110-v4-j-h1000-manager',
  'tr-t07-n110-m-h1000-46137':'tau0-n110-v4-m-h1000-manager','tr-t07-n110-tau0-base':'tau0-n110-tau0-base-manager',
  'tr-t07-n110-v4-r-h1000-c10k':'tau0-n110-v4-r-h1000-c10k-manager','tr-t07-n110-v4-r-h500-c10k':'tau0-n110-v4-r-h500-c10k-manager',
  'tr-t07-n110-v4-c-r0p5-39546-c10k':'tau0-n110-v4-c-r0p5-c10k-manager','tr-t07-n110-v4-j-h1000-c10k':'tau0-n110-v4-j-h1000-c10k-manager',
  'tr-t07-n110-m-h1000-46137-c10k':'tau0-n110-v4-m-h1000-c10k-manager','tr-t07-n110-tau0-base-c10k':'tau0-n110-tau0-base-c10k-manager',
  'tr-t07-n122-v4-r-h1000-c10k':'tau0-n122-r1000-manager','tr-t07-n122-tau0-base-c10k':'tau0-n122-tau0base-manager'};
function expFlt(){return window.__ex||(window.__ex={dim:'all'})}
function pendingEvals(){try{return JSON.parse(store.get('rr_pending_evals')||'[]')}catch(e){return[]}}
function savePending(a){store.set('rr_pending_evals',JSON.stringify(a))}

/* ---------- 与同族基线的差 ---------- */
function flat(r){
  const o={};
  o['基座']=basename(r.base.model_path);
  o['数据配置']=r.data.config_name;
  o['训练集数']=r.data.train_episodes;
  o['步数']=r.hparams.max_steps;
  o['全局 batch']=r.hparams.global_batch;
  o['学习率']=fmtLr(r.hparams.learning_rate);
  o['调度']=r.hparams.scheduler;
  o['预热']=r.hparams.warmup_steps;
  o['种子']=r.hparams.seed;
  o['可训练']=(r.hparams.trainable||[]).join('+');
  Object.entries(r.hparams.extra||{}).forEach(([k,v])=>o[k]=String(v));
  return o}
function baselineOf(r,all){return r.baseline_id?(all.find(x=>x.id===r.baseline_id)||null):null}
function diffsOf(r,all){
  const b=baselineOf(r,all);if(!b)return null;
  const x=flat(r),y=flat(b),out=[];
  Object.keys({...x,...y}).forEach(k=>{if(String(x[k])!==String(y[k]))out.push([k,y[k],x[k]])});
  return {base:b,list:out}}

/* ---------- 管理模式：只有从本机管理服务打开时才有删除键 ---------- */
const ADMIN={on:false,token:null};
async function detectAdmin(){
  if(!/^https?:$/.test(location.protocol))return;
  try{const r=await fetch('/api/ping',{cache:'no-store'});if(!r.ok)return;const j=await r.json();
    if(j&&j.admin&&j.token){ADMIN.on=true;ADMIN.token=j.token;document.body.classList.add('admin');render()}}catch(e){}}
async function adminCall(path,body){
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Admin-Token':ADMIN.token},body:JSON.stringify(body||{})});
  const j=await r.json().catch(()=>({error:'服务返回的不是 JSON'}));
  if(!r.ok||j.ok===false)throw new Error(j.error||('HTTP '+r.status));return j}
function confirmDelete(id){
  adminCall('/api/plan',{id}).then(pl=>{
    const d=document.createElement('dialog');
    const kind={run:'训练',eval:'评测',recipe:'配方'}[pl.type];
    const kids=[h('h3',{text:'删除这条'+kind+'？'}),h('p',{text:pl.name+'（'+pl.id+'）'})];
    if(pl.blockers.length){
      kids.push(h('div',{class:'warnline'},[h('b',{text:'现在不能删：'}),h('ul',null,pl.blockers.map(b=>h('li',{text:b})))]));
      kids.push(h('div',{class:'row'},[h('button',{class:'btn',text:'知道了',onclick:()=>d.close()})]))}
    else{
      kids.push(h('p',{class:'sub',text:'会一起删除：'}));
      kids.push(h('ul',null,pl.delete.map(x=>h('li',{text:{run:'训练',eval:'评测',recipe:'配方'}[x.type]+' · '+x.name+(x.public?'':'（只在本机的样本）')}))));
      if(pl.modify.length){kids.push(h('p',{class:'sub',text:'同时改动：'}));kids.push(h('ul',null,pl.modify.map(m=>h('li',{text:m.what+'（'+m.id+'）'}))))}
      if(pl.public)kids.push(h('div',{class:'warnline',text:'这条记录已经在公开仓库里。删除只影响本机文件和之后的发布，git 历史里仍然留着旧内容，已经发布的页面也要等你重新发布才会消失。'}));
      const inp=h('input',{type:'text',id:'del-reason',placeholder:'原因（可选，会写进公开的删除清单，别写敏感信息）',maxlength:'120'});
      kids.push(inp);
      const err=h('div',{class:'warnline',style:'display:none'});kids.push(err);
      kids.push(h('div',{class:'row'},[h('button',{class:'btn',text:'取消',onclick:()=>d.close()}),
        h('button',{class:'btn danger',text:'确认删除',onclick:async e=>{e.target.disabled=true;
          try{const r=await adminCall('/api/delete',{id,reason:inp.value});d.close();
            alert_line('已删除 '+r.deleted.join('、')+'。文件在回收站 '+r.trash+'，可恢复。'+(r.validate_ok===false?' 注意：删除后校验未通过。':''));
            setTimeout(()=>location.assign(location.pathname+'#'),0);setTimeout(()=>location.reload(),150)}
          catch(x){err.style.display='';err.textContent=x.message;e.target.disabled=false}}})]))}
    d.appendChild(h('div',null,kids));document.body.appendChild(d);d.addEventListener('close',()=>d.remove());d.showModal();
  }).catch(e=>alert_line('无法生成删除计划：'+e.message))}
function alert_line(t){const b=h('div',{class:'banner',text:t,style:'position:fixed;left:16px;right:16px;bottom:16px;z-index:50;max-width:720px;margin:auto'});document.body.appendChild(b);setTimeout(()=>b.remove(),6000)}
function delBtn(id,label){return h('button',{class:'btn danger sm adm',type:'button',text:label||'删除',onclick:e=>{e.preventDefault();e.stopPropagation();confirmDelete(id)}})}
function adminBar(){return h('div',{class:'adminbar'},[h('b',{text:'管理模式'}),h('span',{class:'sub',text:'这里能删除记录，删除的文件进回收站，可以恢复。公开页面没有这些按钮。'}),
  h('button',{class:'btn sm',type:'button',text:'回收站',onclick:showTrash})])}
async function showTrash(){
  const j=await adminCall('/api/trash',{});const d=document.createElement('dialog');
  d.appendChild(h('div',null,[h('h3',{text:'回收站'}),j.items.length?h('ul',null,j.items.map(it=>h('li',null,[(it.name||it.id)+' · '+it.at.slice(0,16)+' ',
    h('button',{class:'btn sm',type:'button',text:'恢复',onclick:async()=>{try{await adminCall('/api/restore',{id:it.id});d.close();location.reload()}catch(e){alert_line(e.message)}}})]))):h('p',{class:'sub',text:'空的。'}),
    h('div',{class:'row'},[h('button',{class:'btn',text:'关闭',onclick:()=>d.close()})])]));
  document.body.appendChild(d);d.addEventListener('close',()=>d.remove());d.showModal()}

/* ---------- 路由 ---------- */
function route(){const x=location.hash.slice(1);
  if(x===''||x==='home')return {v:'intro'};
  if(x==='all')return {v:'home'};
  if(x==='vendor')return {v:'vendor'};
  if(x.startsWith('v-'))return {v:'vtest',id:'vt-'+x.slice(2)};
  if(x==='recipes')return {v:'recipes'};
  if(x==='real')return {v:'real'};
  if(x==='exptest')return {v:'exptest'};
  if(x==='datasets')return {v:'datasets'};
  if(x==='plans')return {v:'plans'};
  if(x==='stacks')return {v:'stacks'};
  if(x==='deploy')return {v:'deployments'};
  if(x.startsWith('dc-'))return {v:'deployment',id:x};
  if(x==='groups')return {v:'groups'};
  if(x.startsWith('d-'))return {v:'dataset',id:'ds-'+x.slice(2)};
  if(x.startsWith('p-'))return {v:'plan',id:'cp-'+x.slice(2)};
  if(x.startsWith('s-'))return {v:'stack',id:'st-'+x.slice(2)};
  if(x.startsWith('x-'))return {v:'group',id:'xg-'+x.slice(2)};
  if(x==='train')return {v:'home',group:'ft'};
  if(x==='pretrain')return {v:'home',group:'pre'};
  if(x.startsWith('c-'))return {v:'recipe',id:'rc-'+x.slice(2)};
  if(x.startsWith('r-'))return {v:'run',id:'tr-'+x.slice(2)};
  if(x.startsWith('e-'))return {v:'eval',id:'ev-'+x.slice(2)};
  if(x==='compare')return {v:'compare'};
  return {v:'intro'}}
function hashFor(id){return id.startsWith('vt-')?'#v-'+id.slice(3):id.startsWith('tr-')?'#r-'+id.slice(3):id.startsWith('rc-')?'#c-'+id.slice(3):id.startsWith('dc-')?'#dc-'+id.slice(3):'#e-'+id.slice(3)}
function renderTabs(cur){const t=$('#tabs');t.textContent='';
  const n=g=>DATA.runs.filter(r=>inGroup(r,g)).length;
  const c=a=>(a||[]).length;
  const L=[['intro','总览','#'],
    ['plans','① 采集方案（'+c(DATA.plans)+'）','#plans'],['datasets','② 数据集（'+c(DATA.datasets)+'）','#datasets'],['recipes','③ 数据配方（'+c(DATA.recipes)+'）','#recipes'],
    ['pre','④ 预训练（'+n('pre')+'）','#pretrain'],['ft','⑤ 微调 / 后训练（'+n('ft')+'）','#train'],['deploy','⑥ 部署配置（'+c(DATA.deployments)+'）','#deploy'],
    ['real','⑦ 真机测试（'+realEvals().length+'）','#real'],['exptest','⑧ 实验测试','#exptest'],['vendor','⑨ 厂商 API 测试（'+(DATA.vendor_tests||[]).filter(x=>x.status!=='planned').length+(((DATA.vendor_tests||[]).filter(x=>x.status==='planned').length)?' + 待测 '+(DATA.vendor_tests||[]).filter(x=>x.status==='planned').length:'')+'）','#vendor'],
    ['stacks','训练栈（'+c(DATA.stacks)+'）','#stacks'],['groups','实验组（'+c(DATA.groups)+'）','#groups'],['all','全部训练','#all'],['compare','对比','#compare']];
  L.forEach(([k,l,hr])=>t.appendChild(h('a',{href:hr,text:l,'aria-current':cur===k?'page':null})))}

/* ================= 总览：一行一次训练 ================= */
const flt={q:'',kind:'',family:'',task:'',real:'',group:''};
const GROUP={ft:['finetune','posttrain'],pre:['pretrain','scratch']};
function inGroup(r,g){return !g||GROUP[g].includes(r.kind)}
function tasksOf(r){return [...new Set(closedEvalsOf(r).concat(openEvalsOf(r)).map(e=>e.task))]}
function filtered(){return DATA.runs.filter(r=>{
  if(!inGroup(r,flt.group))return false;
  if(flt.kind&&r.kind!==flt.kind)return false;
  if(flt.family&&r.family!==flt.family)return false;
  if(flt.task&&!tasksOf(r).includes(flt.task))return false;
  if(flt.real==='yes'&&!closedEvalsOf(r).length)return false;
  if(flt.real==='no'&&closedEvalsOf(r).length)return false;
  if(flt.q){const s=[r.name,r.id,r.owner,r.data.config_name,r.base.model_path].join(' ').toLowerCase();if(!s.includes(flt.q.toLowerCase()))return false}
  return true}).sort((a,b)=>((b.time&&b.time.start)||'').localeCompare((a.time&&a.time.start)||''))}

function realCell(r){
  const evs=closedEvalsOf(r);
  if(!evs.length)return h('span',{class:'idle',text:'未真机'});
  const box=h('div',{style:'display:flex;flex-direction:column;gap:6px'});
  evs.forEach(e=>{
    const s=trialStats(e);
    const head=h('div',null,[h('a',{href:hashFor(e.id),text:e.task}),h('span',{class:'cell-sub',text:e.deployment&&e.deployment.robot?e.deployment.robot+' · '+e.date:e.date})]);
    let rate;
    if(!s.labeled)rate=h('span',{class:'warn num',text:s.n+' 次，成败未标注'});
    else{const pct=Math.round(s.rate*100);
      rate=h('span',{class:'num '+(s.enough?'':'warn'),text:s.success+'/'+s.labeled+' 成功（'+pct+'%）'+(s.enough?'':'，不足 '+((e.closed_loop&&e.closed_loop.min_trials_required)||3)+' 次')})}
    const vid=s.videos?h('a',{href:hashFor(e.id),text:s.videos+' 段视频'}):h('span',{class:'missing',text:'无视频'});
    box.appendChild(h('div',null,[head,rate,h('span',{class:'cell-sub'},[vid])]))});
  return box}
function openCell(r){
  const evs=openEvalsOf(r);
  if(!evs.length)return h('span',{class:'idle',text:'未评'});
  return h('div',{style:'display:flex;flex-direction:column;gap:4px'},evs.map(e=>{
    const m=(e.open_loop&&e.open_loop.metrics)||{};const k=Object.keys(m)[0];
    return h('div',null,[h('a',{href:hashFor(e.id),text:e.protocol.name}),h('span',{class:'cell-sub num',text:k?k+' '+Number(m[k]).toFixed(4):'无指标'})])}))}
function dataCell(r){
  const d=r.data,rc=r.recipe_id&&RECIPES[r.recipe_id];
  return h('div',null,[
    rc?h('a',{href:hashFor(rc.id),text:rc.name}):h('div',null,[d.config_name||'—',h('span',{class:'missing',text:' 无配方',style:'margin-left:4px'})]),
    h('span',{class:'cell-sub num',text:d.train_episodes+' 集训练 / '+d.val_episodes+' 集验证'}),
    d.sources.length>1||(d.sources[0]&&d.sources[0].weight!=null)
      ?h('span',{class:'cell-sub',text:'配比 '+d.sources.map(s=>s.name+' '+(s.weight==null?'?':s.weight)).join(' : ')})
      :h('span',{class:'cell-sub',text:'单数据源，无配比'})])}
function paramCell(r){
  const p=r.hparams;
  return h('dl',{class:'kv'},[
    h('dt',{text:'步数'}),h('dd',{text:fmtNum(p.max_steps)}),
    h('dt',{text:'batch'}),h('dd',{text:fmtNum(p.global_batch)+(p.per_device_batch?'（'+p.per_device_batch+'×'+(p.grad_accum||1)+'×'+r.hardware.gpus+'）':'')}),
    h('dt',{text:'lr'}),h('dd',{text:fmtLr(p.learning_rate)+' · '+p.scheduler}),
    h('dt',{text:'训练'}),h('dd',{text:(p.trainable||[]).join(' ')||'—'})])}
function diffCell(r){
  if(!r.baseline_id)return h('span',{class:'idle',text:'未指定基线'});
  const d=diffsOf(r,DATA.runs);
  if(!d)return h('span',{class:'missing',text:'基线不存在'});
  if(!d.list.length)return h('span',{class:'idle',text:'与基线相同'});
  return h('div',{class:'diffs'},[h('span',{class:'cell-sub',text:'对 '+d.base.name}),...d.list.slice(0,4).map(([k,a,b])=>h('span',null,[k+' ',h('b',{text:a+' → '+b})])),d.list.length>4?h('span',{class:'idle',text:'另 '+(d.list.length-4)+' 项'}):null])}

function viewHome(group){
  group=group||'';
  if(flt.group!==group){flt.kind='';flt.group=group}
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  const pend=DATA.runs.filter(r=>r._pending||r._sample).length;
  if(pend)v.appendChild(h('div',{class:'banner',text:'有 '+pend+' 条记录还没正式登记（在本机 .local/ 里，标「待登记」或「样本」）。确认后移进 records/，才会出现在公开页面。'}));
  const pool=DATA.runs.filter(r=>inGroup(r,group));
  const real=pool.filter(r=>closedEvalsOf(r).length).length;
  const T={'':['全部训练','微调、后训练、预训练都在这一张表里。'],ft:['微调 / 后训练','从预训练基座出发，在目标任务数据上训练；后训练指微调之后再加额外目标（RTC、RL、偏好等）。'],pre:['预训练 / 从头训','大规模混合数据上的预训练，以及随机初始化的从头训练。类型靠人工确认，导入器只给建议。']}[group];
  v.appendChild(h('div',null,[h('h2',{text:T[0]}),h('p',{class:'sub'},[T[1]+' 一行一次训练，点训练名进入详情，点曲线可以放大。共 '+pool.length+' 次训练，其中 '+real+' 次有真机评测。',h('a',{href:'#real',text:' 看全部真机测试 →'})])]));
  const kinds=[...new Set(pool.map(r=>r.kind))],fams=[...new Set(pool.map(r=>r.family).filter(Boolean))],tasks=[...new Set(pool.flatMap(tasksOf))];
  const sel=(label,key,opts,map)=>{const s=h('select',{id:'f-'+key,onchange:e=>{flt[key]=e.target.value;renderTable()}},[h('option',{value:'',text:'全部'}),...opts.map(o=>h('option',{value:o,text:map?map(o):o}))]);s.value=flt[key];return h('label',{for:'f-'+key},[label,s])};
  v.appendChild(h('div',{class:'filters'},[
    h('label',{for:'f-q'},['搜索',h('input',{type:'search',id:'f-q',value:flt.q,placeholder:'名称、数据、基座',oninput:e=>{flt.q=e.target.value;renderTable()}})]),
    sel('类型','kind',kinds,k=>KIND[k]),sel('模型族','family',fams),sel('任务','task',tasks),
    sel('真机','real',['yes','no'],k=>k==='yes'?'已真机':'未真机')]));
  v.appendChild(h('div',{id:'tbl'}));
  return v}
function renderTable(){
  const box=$('#tbl');if(!box)return;box.textContent='';
  const rows=filtered();
  if(!rows.length){const g=DATA.runs.filter(r=>inGroup(r,flt.group)).length;box.appendChild(h('div',{class:'empty',text:g?'没有符合筛选条件的训练。':(flt.group==='pre'?'还没有预训练或从头训的记录。这类记录要人工确认类型后才会登记；有了会出现在这里，也会出现在总览里。':'还没有训练记录。用 tools/ 下的导入器导入第一条。')}));return}
  const t=h('table',{class:'runs'});
  t.appendChild(h('thead',null,[h('tr',null,['训练','类型 / 基座','数据','关键参数','与基线的差','loss','开环','真机'].map(x=>h('th',{text:x})))]));
  const tb=h('tbody');
  rows.forEach(r=>{
    const flags=[];
    if(tagOf(r))flags.push(h('span',{class:'pill tag-sample',text:tagOf(r)}));
    if(r.highlight_new)flags.push(h('span',{class:'pill new-pill',text:'新一批 · 未真机'}));
    if(r.code.dirty)flags.push(h('span',{class:'pill warn',text:'代码未提交',title:'训练时工作区有未提交改动'}));
    tb.appendChild(h('tr',{class:'row'+(r.highlight_new?' new-batch':'')},[
      h('td',{class:'name'},[h('a',{href:hashFor(r.id),text:r.name}),delBtn(r.id),
        h('span',{class:'cell-sub',text:r.owner?r.owner+' · '+dateOf(r.time&&r.time.start):dateOf(r.time&&r.time.start)}),
        h('span',{class:'cell-sub num',text:r.hardware.machine+' · '+r.hardware.gpus+' 卡'}),
        h('span',{class:'pill s-'+r.status,text:STATUS[r.status],style:'margin-top:4px;margin-right:4px'}),...flags]),
      h('td',null,[h('span',{class:'pill k-'+r.kind,text:KIND[r.kind]}),
        h('span',{class:'cell-sub',text:basename(r.base.model_path)}),
        r.kind_note?h('span',{class:'cell-sub',text:r.kind_note}):h('span',{class:'missing',text:'缺归类依据'})]),
      h('td',null,[dataCell(r)]),h('td',null,[paramCell(r)]),h('td',null,[diffCell(r)]),
      h('td',null,[sparkBtn(r),h('span',{class:'cell-sub num',text:fmtLoss(r.loss.first)+' → '+fmtLoss(r.loss.final)}),
        r.loss.summary_bad?h('span',{class:'missing',text:'训练器汇总无效，已重算'}):null]),
      h('td',null,[openCell(r)]),h('td',null,[realCell(r)])]))});
  t.appendChild(tb);box.appendChild(h('div',{class:'scroll'},[t]))}

/* ================= 曲线图 ================= */
function lineChart(series,opts){
  // series: [{label,x:[],y:[],color}]，纵轴可选对数
  const FS=opts.big?14:12;const W=opts.big?1120:480,H=opts.big?520:210,m=opts.big?{l:70,r:40,t:34,b:42}:{l:50,r:26,t:22,b:28},ns='http://www.w3.org/2000/svg';
  const all=series.flatMap(s=>s.y.map((y,i)=>[s.x[i],y])).filter(p=>p[1]!=null&&isFinite(p[1])&&(!opts.log||p[1]>0));
  if(all.length<2)return h('div',{class:'empty',text:'没有可画的数据'});
  const xs=all.map(p=>p[0]),ys=all.map(p=>p[1]);
  const x0=Math.min(...xs),x1=Math.max(...xs);
  let y0=Math.min(...ys),y1=Math.max(...ys);
  const T=opts.log?(v=>Math.log10(v)):(v=>v);
  if(!opts.log){const pad=(y1-y0)*0.06||1;y0=Math.min(0,y0);y1+=pad}
  const a=T(y0),b=T(y1),sy=v=>m.t+(H-m.t-m.b)*(1-(T(v)-a)/((b-a)||1)),sx=v=>m.l+(W-m.l-m.r)*(v-x0)/((x1-x0)||1);
  const svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 '+W+' '+H);svg.setAttribute('role','img');svg.setAttribute('aria-label',opts.title||'曲线');
  const add=(tag,at,txt)=>{const e=document.createElementNS(ns,tag);for(const k in at)e.setAttribute(k,at[k]);if(txt!=null)e.textContent=txt;svg.appendChild(e);return e};
  // 纵轴刻度：对数轴取每个十倍，线性轴取 5 等分
  let ticks=[];
  if(opts.log){for(let e=Math.ceil(a);e<=Math.floor(b);e++)ticks.push(Math.pow(10,e));if(ticks.length<2){ticks=[y0,Math.sqrt(y0*y1),y1]}}
  else{for(let i=0;i<=4;i++)ticks.push(y0+(y1-y0)*i/4)}
  ticks.forEach(t=>{const y=sy(t);add('line',{x1:m.l,x2:W-m.r,y1:y,y2:y,stroke:'var(--line)','stroke-width':1});
    add('text',{x:m.l-6,y:y+4,'text-anchor':'end','font-size':FS,fill:'var(--muted)','font-family':'var(--f-mono)'},t>=1000?(+(t/1000).toPrecision(3))+'k':(t<0.01?t.toExponential(0):+t.toPrecision(2)))});
  const xt=[];for(let i=0;i<=4;i++)xt.push(x0+(x1-x0)*i/4);
  xt.forEach(t=>add('text',{x:sx(t),y:H-10,'text-anchor':'middle','font-size':FS,fill:'var(--muted)','font-family':'var(--f-mono)'},Math.round(t).toLocaleString('en-US')));
  add('text',{x:m.l,y:13,'font-size':FS,fill:'var(--muted)'},opts.ylabel||'');
  series.forEach(s=>{
    const pts=s.x.map((x,i)=>[x,s.y[i]]).filter(p=>p[1]!=null&&isFinite(p[1])&&(!opts.log||p[1]>0));
    if(pts.length<2)return;
    add('path',{d:pts.map((p,i)=>(i?'L':'M')+sx(p[0]).toFixed(1)+' '+sy(p[1]).toFixed(1)).join(''),fill:'none',stroke:s.color,'stroke-width':opts.big?2.2:1.6,'stroke-linejoin':'round'});
    const l=pts[pts.length-1];add('circle',{cx:sx(l[0]),cy:sy(l[1]),r:opts.big?4.5:3,fill:s.color})});
  svg.__meta={sx,sy,m,W,H,x0,x1,series,log:!!opts.log};
  return svg}
const PALETTE=['#1f4fd1','#b3261e','#1d7a3a','#9a5b00','#6a3fb5','#0b7a75'];
function colorFor(i){const dark=document.documentElement.getAttribute('data-theme')==='dark'||(!document.documentElement.getAttribute('data-theme')&&matchMedia('(prefers-color-scheme:dark)').matches);
  const D=['#7ea1ff','#ff8a80','#62d283','#ffb74d','#b79cff','#5fd3cd'];return (dark?D:PALETTE)[i%6]}
function chartBlock(title,series,opts){
  const open=()=>openZoom(title,series,opts);
  return h('div',{class:'chartbox zoomable',tabindex:'0',role:'button','aria-label':title+'，点击放大',onclick:open,
    onkeydown:e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open()}}},[
    h('span',{class:'zhint',text:'点击放大'}),h('h3',{text:title}),lineChart(series,{...opts,title}),
    series.length>1?h('div',{class:'legend'},series.map(s=>h('span',null,[h('i',{style:'background:'+s.color}),s.label]))):null])}
function fmtVal(v){const a=Math.abs(v);return a!==0&&(a<0.001||a>=10000)?v.toExponential(3):String(+v.toPrecision(5))}
function openZoom(title,series,opts){
  const d=document.createElement('dialog');d.className='zoom';
  const svg=lineChart(series,{...opts,title,big:true});
  const info=h('div',{class:'zinfo mono',text:'移动鼠标查看每个记录点的数值，Esc 关闭'});
  d.appendChild(h('div',null,[h('div',{class:'zhead'},[h('h3',{text:title}),h('button',{class:'btn sm',type:'button',text:'关闭',onclick:()=>d.close()})]),
    svg,info,series.length>1?h('div',{class:'legend'},series.map(s=>h('span',null,[h('i',{style:'background:'+s.color}),s.label]))):null]));
  document.body.appendChild(d);d.addEventListener('close',()=>d.remove());d.showModal();
  const M=svg.__meta;if(!M)return;
  const ns='http://www.w3.org/2000/svg';
  const vline=document.createElementNS(ns,'line');vline.setAttribute('y1',M.m.t);vline.setAttribute('y2',M.H-M.m.b);vline.setAttribute('stroke','var(--muted)');vline.setAttribute('stroke-dasharray','3 3');vline.style.display='none';svg.appendChild(vline);
  const dots=M.series.map(s=>{const c=document.createElementNS(ns,'circle');c.setAttribute('r','5');c.setAttribute('fill',s.color);c.setAttribute('stroke','var(--panel)');c.setAttribute('stroke-width','1.5');c.style.display='none';svg.appendChild(c);return c});
  svg.addEventListener('pointermove',ev=>{
    const r=svg.getBoundingClientRect();const px=(ev.clientX-r.left)*M.W/r.width;
    if(px<M.m.l||px>M.W-M.m.r)return;
    const xv=M.x0+(px-M.m.l)/(M.W-M.m.l-M.m.r)*(M.x1-M.x0);
    let X0=null;const parts=[];
    M.series.forEach((s,k)=>{
      let bi=-1,bd=Infinity;
      for(let i=0;i<s.x.length;i++){const y=s.y[i];if(y==null||!isFinite(y)||(M.log&&y<=0))continue;const dd=Math.abs(s.x[i]-xv);if(dd<bd){bd=dd;bi=i}}
      if(bi<0){dots[k].style.display='none';return}
      const X=M.sx(s.x[bi]),Y=M.sy(s.y[bi]);dots[k].setAttribute('cx',X);dots[k].setAttribute('cy',Y);dots[k].style.display='';
      if(X0==null)X0=X;parts.push((M.series.length>1?s.label+' ':'')+'第 '+Math.round(s.x[bi]).toLocaleString('en-US')+' 步：'+fmtVal(s.y[bi]))});
    if(X0!=null){vline.setAttribute('x1',X0);vline.setAttribute('x2',X0);vline.style.display=''}
    info.textContent=parts.join('    ')});
  svg.addEventListener('pointerleave',()=>{vline.style.display='none';dots.forEach(c=>c.style.display='none')})}
function sparkBtn(r){
  const c=DATA.curves[r.id];if(!c)return spark(c,110,34);
  return h('button',{class:'sparkbtn',type:'button',title:'点击放大','aria-label':'放大 '+r.name+' 的 loss 曲线',
    onclick:()=>openZoom(r.name+' · loss',[{label:'loss',x:c.step,y:c.loss,color:colorFor(0)}],{log:true,ylabel:'loss'})},[spark(c,110,34)])}


/* ================= 训练详情 ================= */
function kvTable(rows){return h('table',{class:'t kvt'},[h('tbody',null,rows.map(([k,v])=>h('tr',null,[h('th',{text:k,style:'width:30%'}),h('td',{class:'n'},[typeof v==='string'||typeof v==='number'?document.createTextNode(String(v)):v])])))])}
function chainBar(r){
  const evC=closedEvalsOf(r),evO=openEvalsOf(r);
  const cell=(t,v,sec)=>h('a',{href:'#',onclick:e=>{e.preventDefault();jump(sec)}},[h('span',{class:'t',text:t}),h('span',{class:'v',text:v})]);
  const first=r.checkpoints.find(c=>c.sha256);
  return h('div',{class:'chain'},[
    cell('数据',r.data.config_name+' · '+r.data.train_episodes+' 集','sec-data'),
    cell('训练',KIND[r.kind]+' · '+fmtNum(r.hparams.max_steps)+' 步','sec-train'),
    cell('checkpoint',r.checkpoints.length+' 个'+(first?' · 已记哈希':' · 无哈希'),'sec-ckpt'),
    cell('部署',r.deployed_as.length?r.deployed_as.length+' 处':'未记录','sec-deploy'),
    cell('开环',evO.length?evO.length+' 条':'无','sec-open'),
    cell('真机',evC.length?evC.length+' 条':'无','sec-real')])}
function jump(id){const e=document.getElementById(id);if(e)e.scrollIntoView({behavior:'smooth',block:'start'})}

function viewRun(id){
  const r=RUNS[id];if(!r)return viewMissing('找不到训练 '+id);
  const v=h('div',{style:'display:flex;flex-direction:column;gap:16px'});
  v.appendChild(h('div',{class:'crumb'},[h('a',{href:'#all',text:'← 全部训练'})]));
  v.appendChild(h('div',r.highlight_new?{class:'new-batch-panel'}:null,[h('h2',{text:r.name,style:'font-size:20px'}),
    h('div',{style:'display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center'},[
      h('span',{class:'pill k-'+r.kind,text:KIND[r.kind]}),h('span',{class:'pill s-'+r.status,text:STATUS[r.status]}),
      r.highlight_new?h('span',{class:'pill new-pill',text:'新一批 · 待真机'}):null,
      tagOf(r)?h('span',{class:'pill tag-sample',text:tagOf(r)}):null,
      h('span',{class:'sub num',text:r.id+' · '+(r.owner||'无负责人')+' · '+dateOf(r.time&&r.time.start)}),delBtn(r.id,'删除这条训练')]),
    r.kind_note?h('p',{class:'sub',style:'margin-top:6px',text:'归类：'+r.kind_note}):h('p',{class:'sub'},[missing('缺归类依据'),' 训练类型要人工确认，导入器只给建议（建议：'+KIND[r.kind_suggested||'']+'）。'])]));
  v.appendChild(chainBar(r));
  const warn=[];
  if(r.code.dirty)warn.push('训练时代码有未提交改动，不能靠 commit 复现这次训练。');
  if(r.code.git_hash==null)warn.push('没有 git 版本信息。');
  if(r.loss.summary_bad)warn.push('训练器写的汇总 loss 无效（续训后常见），页面上的 loss 是从逐步日志重算的。');
  (r.notes||'').split(/(?=\[导入器)/).filter(Boolean).forEach(n=>warn.push(n.trim()));
  if(warn.length)v.appendChild(h('div',{class:'banner'},warn.map(w=>h('div',{text:w}))));

  // 数据
  const rcLink=r.recipe_id&&RECIPES[r.recipe_id];
  v.appendChild(h('section',{id:'sec-data',class:'sec'},[h('h2',{text:'数据'}),
    rcLink?h('p',null,['数据配方：',h('a',{href:hashFor(rcLink.id),text:rcLink.name}),h('span',{class:'sub',text:'（'+rcLink.id+'），来源、筛选、截取、划分和输入输出定义都在配方页。'})]):h('div',{class:'banner',text:'这次训练没有引用数据配方，下面只有训练日志里读到的粗略数字。'}),
    h('div',{class:'two'},[
    h('div',{class:'panel'},[kvTable([['数据配置',r.data.config_name||'—'],['训练集数',fmtNum(r.data.train_episodes)],['验证集数',fmtNum(r.data.val_episodes)],
      ['训练锚点数',r.data.train_anchors?fmtNum(r.data.train_anchors):'未记录'],
      ['划分文件',r.data.split_file||'未记录'],['划分哈希',r.data.split_sha256?h('span',{class:'hash',text:r.data.split_sha256}):'未记录']])]),
    h('div',{class:'panel'},[h('h3',{text:'数据源与配比'}),h('table',{class:'t'},[h('thead',null,[h('tr',null,['来源','集数','权重','成败'].map(x=>h('th',{text:x})))]),
      h('tbody',null,r.data.sources.map(s=>h('tr',null,[h('td',{text:s.name}),h('td',{class:'n',text:fmtNum(s.episodes)}),h('td',{class:'n',text:s.weight==null?'未记录':s.weight}),h('td',{text:s.kind||'—'})])))]),
      h('p',{class:'sub',style:'margin-top:8px',text:'权重为“未记录”表示导入器读不到，单数据源时可忽略；混合数据要手填。'})])])]));

  // 训练
  const p=r.hparams;
  v.appendChild(h('section',{id:'sec-train',class:'sec'},[h('h2',{text:'训练'}),h('div',{class:'two'},[
    h('div',{class:'panel'},[kvTable([['基座',h('span',{class:'hash',text:r.base.model_path})],['步数',fmtNum(p.max_steps)],
      ['全局 batch',fmtNum(p.global_batch)+(p.per_device_batch?'（每卡 '+p.per_device_batch+' × 累积 '+(p.grad_accum||1)+' × '+r.hardware.gpus+' 卡）':'')],
      ['学习率',(p.learning_rate==null?'未记录':p.learning_rate)+' · '+p.scheduler+' · 预热 '+p.warmup_steps],['权重衰减',p.weight_decay==null?'—':p.weight_decay],['种子',p.seed==null?'—':p.seed],
      ['可训练部分',(p.trainable||[]).join('、')||'—'],...Object.entries(p.extra||{}).map(([k,x])=>[k,String(x)])])]),
    h('div',{class:'panel'},[kvTable([['机器',r.hardware.machine],['卡数',r.hardware.gpus+(r.hardware.gpu_type?' × '+r.hardware.gpu_type:'')],
      ['GPU 序号',(r.hardware.gpu_indices||[]).length?r.hardware.gpu_indices.join(', '):'未记录'],
      ['开始',r.time&&r.time.start||'—'],['结束',r.time&&r.time.end||'—'],
      ['代码',(r.code.git_hash?r.code.git_hash.slice(0,8):'无版本')+(r.code.dirty?'（有未提交改动）':'')],
      ['命令',h('span',{class:'hash',text:r.code.command||'未记录'})],['配置哈希',h('span',{class:'hash',text:r.code.config_yaml_sha256||'未记录'})]])])]),
    (()=>{const c=DATA.curves[r.id];if(!c)return h('div',{class:'empty',text:'没有曲线文件'});
      const col=colorFor(0);
      const has=a=>a&&a.filter(v=>v!=null).length>=2;const out=[];
      if(has(c.loss))out.push(chartBlock('loss（对数轴）',[{label:'loss',x:c.step,y:c.loss,color:col}],{log:true,ylabel:'loss'}));
      if(has(c.video)&&has(c.action))out.push(chartBlock('视频 / 动作分项 loss（对数轴）',[{label:'video',x:c.step,y:c.video,color:colorFor(0)},{label:'action',x:c.step,y:c.action,color:colorFor(1)}],{log:true,ylabel:'loss'}));
      if(has(c.grad_norm))out.push(chartBlock('梯度范数',[{label:'grad_norm',x:c.step,y:c.grad_norm,color:colorFor(1)}],{log:true,ylabel:'grad_norm'}));
      if(has(c.learning_rate))out.push(chartBlock('学习率',[{label:'lr',x:c.step,y:c.learning_rate,color:colorFor(2)}],{log:false,ylabel:'learning rate'}));
      if(has(c.step_time_ms))out.push(chartBlock('步耗时（ms）',[{label:'step_time_ms',x:c.step,y:c.step_time_ms,color:colorFor(3)}],{log:false,ylabel:'ms'}));
      return h('div',{class:'charts'},out)})(),
    h('p',{class:'sub',text:'曲线降采样到约 240 点；loss 末值取最后 '+(r.loss.final_window||'?')+' 个记录点的均值。'})]));

  if(r.design){const d=r.design;v.appendChild(h('section',{id:'sec-design',class:'sec'},[h('h2',{text:'训练设计'}),h('div',{class:'panel'},[
    d.summary?h('p',{class:'sub',style:'margin-top:0'},[d.summary]):null,
    (d.bullets||[]).length?h('ul',{style:'margin:0 0 10px;padding-left:1.2em'},d.bullets.map(b=>h('li',{text:b}))):null,
    d.metrics&&Object.keys(d.metrics).length?kvTable(Object.entries(d.metrics).map(([k,x])=>[k,x==null?'—':String(x)])):null])]));}
  // checkpoint
  v.appendChild(h('section',{id:'sec-ckpt',class:'sec'},[h('h2',{text:'checkpoint'}),h('div',{class:'panel scroll',style:'border:1px solid var(--line)'},[
    h('table',{class:'t'},[h('thead',null,[h('tr',null,['步数','路径','sha256','HF 位置','保留'].map(x=>h('th',{text:x})))]),
      h('tbody',null,r.checkpoints.length?r.checkpoints.map(c=>h('tr',null,[h('td',{class:'n',text:fmtNum(c.step)}),h('td',{class:'hash',text:c.path}),
        h('td',null,[c.sha256?h('span',{class:'hash',text:c.sha256}):missing('无哈希')]),
        h('td',null,[c.hf_repo?h('span',{class:'hash',text:c.hf_repo+(c.hf_revision?'@'+c.hf_revision.slice(0,8):'')}):h('span',{class:'idle',text:'未上传'})]),
        h('td',{text:c.kept===false?'已删':'是'})])):[h('tr',null,[h('td',{colspan:5,text:'没有记录 checkpoint'})])])])])]));

  if(r.artifacts&&r.artifacts.length)v.appendChild(h('section',{id:'sec-artifacts',class:'sec'},[h('h2',{text:'训练产物'}),h('div',{class:'panel scroll'},[
    h('table',{class:'t'},[h('thead',null,[h('tr',null,['产物','路径','说明'].map(x=>h('th',{text:x})))]),
      h('tbody',null,r.artifacts.map(a=>h('tr',null,[h('td',{text:a.label}),h('td',{class:'hash',text:a.path}),h('td',{text:a.note||a.kind||''})])))])])]));
  // 部署
  v.appendChild(h('section',{id:'sec-deploy',class:'sec'},[h('h2',{text:'部署'}),
    r.deployed_as.length?h('div',{class:'panel scroll'},[h('table',{class:'t'},[h('thead',null,[h('tr',null,['步数','机器','端口','服务启动','备注'].map(x=>h('th',{text:x})))]),
      h('tbody',null,r.deployed_as.map(d=>h('tr',null,[h('td',{class:'n',text:fmtNum(d.checkpoint_step)}),h('td',{text:d.host}),h('td',{class:'n',text:d.port}),h('td',{class:'n',text:d.service_started||'未记录'}),h('td',{text:d.note||''})])))])]):
    h('div',{class:'empty',text:'没有部署记录。只靠端口号分不出某次真机跑的是哪个模型，真机评测要记权重哈希和服务启动时间。'})]));

  // 开环
  v.appendChild(h('section',{id:'sec-open',class:'sec'},[h('h2',{text:'开环评测'}),
    openEvalsOf(r).length?h('div',{class:'panel'},[evalList(openEvalsOf(r))]):h('div',{class:'empty',text:'还没有开环评测。协议草案见 protocols/openloop-fold-v0.md，数值待组内确认。'})]));
  // 真机
  v.appendChild(h('section',{id:'sec-real',class:'sec'},[h('h2',null,['真机评测 ',h('a',{href:'#real',class:'sub',text:'（全部真机测试 →）'})]),
    closedEvalsOf(r).length?h('div',{class:'panel'},[evalList(closedEvalsOf(r))]):h('div',{class:'empty',text:'还没有真机评测。'})]));
  return v}
function evalList(list){return h('table',{class:'t'},[h('thead',null,[h('tr',null,['日期','任务','协议','结果','视频',''].map(x=>h('th',{text:x})))]),
  h('tbody',null,list.map(e=>{const s=e.type==='closed_loop'?trialStats(e):null;
    return h('tr',null,[h('td',{class:'n',text:e.date}),h('td',null,[h('a',{href:hashFor(e.id),text:e.task}),recipeBadgeOf(e)]),h('td',{class:'n',text:e.protocol.name+' '+e.protocol.version}),
      h('td',{class:'n',text:s?(s.labeled?s.success+'/'+s.labeled+' 成功':s.n+' 次未标注'):(Object.entries((e.open_loop&&e.open_loop.metrics)||{}).slice(0,2).map(([k,x])=>k+' '+Number(x).toFixed(4)).join('，')||'无指标')}),
      h('td',{text:s?(s.videos?s.videos+' 段':'无'):'—'}),h('td',null,[delBtn(e.id)])])}))])}
/* ================= 真机测试（单独一页） ================= */
function realEvals(){return (DATA.evals||[]).filter(e=>e.type==='closed_loop')}
function rateText(s){
  if(!s.n)return h('span',{class:'idle',text:'0 次试验'});
  if(!s.labeled)return h('span',{class:'warn num',text:s.n+' 次，成败未标注'});
  const pct=Math.round(s.rate*100);
  return h('span',{class:'num '+(s.enough?'':'warn'),text:s.success+'/'+s.labeled+' 成功（'+pct+'%）'+(s.enough?'':'，不足 '+3+' 次')})}
function realFlt(){return window.__rf||(window.__rf={task:'',robot:'',client:'',q:''})}
function viewReal(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  const all=realEvals();
  const tot=all.reduce((a,e)=>{const s=trialStats(e);a.n+=s.n;a.lab+=s.labeled;a.vid+=s.videos;a.unl+=s.unlabeled;return a},{n:0,lab:0,vid:0,unl:0});
  v.appendChild(h('div',null,[h('h2',{text:'真机测试'}),h('p',{class:'sub',text:'我们自己训练的模型在真机上的评测：一行是一次评测（一个 checkpoint、一个任务、一套部署配置下的若干次试验），每次试验附头部、左腕、右腕三路视频。成功率只统计已有人标注成败的试验，未标注的单独列出，不算失败也不算成功。厂商模型的 API 测试在“厂商 API 测试”页。共 '+all.length+' 次评测，'+tot.n+' 次试验，其中 '+tot.lab+' 次已标注，'+tot.vid+' 段视频。'})]));
  if(tot.unl)v.appendChild(h('div',{class:'banner',text:'有 '+tot.unl+' 次试验还没人看视频标注成败。导入器只会给“未标注”，成败要人来判。'}));
  if(!all.length){
    v.appendChild(h('div',{class:'panel'},[h('h3',{text:'还没有真机评测记录'}),
      h('p',{class:'sub',text:'真机评测记录由 tools/import_arx63_eval.py 从 63 号机的运行目录导入，成败留空待标注；视频用 tools/upload_video.py 转成 H.264 传到 HF 后写进记录。'}),
      h('p',{class:'sub',text:'4090 上持续录制的摄像头视频要和某次评测、某次试验对上，才能出现在这里。接入方式还没定，位置先留好：下面“未归属的录像”一栏。'})]));
    v.appendChild(unassignedBox());return v}
  const tasks=[...new Set(all.map(e=>e.task))],robots=[...new Set(all.map(e=>(e.deployment&&e.deployment.robot)||'').filter(Boolean))];
  const f=realFlt();
  const sel=(label,key,opts)=>{const s=h('select',{onchange:e=>{f[key]=e.target.value;renderRealTable()}},[h('option',{value:'',text:'全部'}),...opts.map(o=>h('option',{value:o,text:o}))]);s.value=f[key];return h('label',null,[label,s])};
  const csel=h('select',{onchange:e=>{f.client=e.target.value;renderRealTable()}},[h('option',{value:'',text:'全部客户端'}),...(DATA.deployments||[]).map(d=>h('option',{value:d.id,text:d.name})),h('option',{value:'__none__',text:'未关联部署配置'})]);csel.value=f.client||'';
  v.appendChild(h('div',{class:'filters'},[h('label',null,['搜索',h('input',{type:'search',value:f.q,placeholder:'任务、训练名、检查点',oninput:e=>{f.q=e.target.value;renderRealTable()}})]),sel('任务','task',tasks),sel('机器人','robot',robots),h('label',null,['客户端',csel])]));
  v.appendChild(h('div',{id:'real-tbl',class:'scroll'}));
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'最近的试验视频（头部 / 左腕 / 右腕）'}),h('div',{id:'real-vids',style:'display:flex;flex-direction:column;gap:12px'})]));
  v.appendChild(unassignedBox());
  setTimeout(renderRealTable,0);
  return v}
function unassignedBox(){
  return h('section',{class:'sec'},[h('h2',{text:'未归属的录像'}),h('div',{class:'panel'},[
    h('p',{class:'sub',text:'摄像头持续录制的视频先放在这里，还没有对应到哪一次评测、哪一次试验。对应上之后，才会出现在上面的评测里。'}),
    h('p',{class:'sub',text:'现在是空的：4090 上的摄像头还没接入。成败不会根据录像自动判定。'})])])}
function renderRealTable(){
  const t=document.getElementById('real-tbl');if(!t)return;
  const f=realFlt(),q=f.q.trim().toLowerCase();
  const rows=realEvals().filter(e=>{
    const r=RUNS[e.run_id];
    if(f.task&&e.task!==f.task)return false;
    if(f.robot&&((e.deployment&&e.deployment.robot)||'')!==f.robot)return false;
    const cfg=(((e.deployment||{}).client)||{}).config_id||'';
    if(f.client==='__none__'&&cfg)return false;
    if(f.client&&f.client!=='__none__'&&cfg!==f.client)return false;
    if(q&&!((e.task+' '+(r?r.name:'')+' '+e.id+' '+(e.instruction||'')).toLowerCase().includes(q)))return false;
    return true}).sort((a,b)=>(b.date||'').localeCompare(a.date||''));
  t.textContent='';
  if(!rows.length){t.appendChild(h('div',{class:'empty',text:'没有符合条件的真机评测。'}));}
  else{
    const tb=h('table',{class:'runs'});
    tb.appendChild(h('thead',null,[h('tr',null,['日期','模型（训练）','checkpoint','任务','机器人','客户端（部署配置）','成功率','试验','视频',''].map(x=>h('th',{text:x})))]));
    tb.appendChild(h('tbody',null,rows.map(e=>{
      const r=RUNS[e.run_id],s=trialStats(e);
      return h('tr',{class:'row'},[h('td',{class:'num',text:e.date||'—'}),
        h('td',{class:'name'},r?[h('a',{href:hashFor(r.id),text:r.name}),recipeBadgeOf(e),r._pending?h('span',{class:'cell-sub',text:'待登记'}):null,h('span',{class:'cell-sub',text:KIND[r.kind]||r.kind})]:[document.createTextNode(e.run_id)]),
        h('td',{class:'num',text:fmtNum(e.checkpoint&&e.checkpoint.step)}),h('td',{text:e.task}),h('td',{text:(e.deployment&&e.deployment.robot)||'—'}),
        h('td',null,[deployCell(e)]),
        h('td',null,[rateText(s)]),
        h('td',{class:'num',text:s.n+' 次'+(s.unlabeled&&s.labeled?'（'+s.unlabeled+' 未标注）':'')}),
        h('td',null,[s.videos?h('span',{class:'num',text:s.videos+' 段'}):h('span',{class:'missing',text:'无'})]),
        h('td',null,[h('a',{href:hashFor(e.id),text:'详情'})])])})));
    t.appendChild(tb)}
  const vids=document.getElementById('real-vids');if(!vids)return;vids.textContent='';
  const cards=[];
  rows.forEach(e=>((e.closed_loop&&e.closed_loop.trials)||[]).forEach(tr=>{if((tr.videos||[]).length&&cards.length<6)cards.push(trialCard(tr,e.task))}));
  if(cards.length)cards.forEach(x=>vids.appendChild(x));else vids.appendChild(h('div',{class:'empty',text:'还没有真机视频。'}))}

function viewMissing(t){return h('div',null,[h('div',{class:'crumb'},[h('a',{href:'#all',text:'← 全部训练'})]),h('div',{class:'empty',text:t})])}

/* ================= 实验测试：配比 × 训练阶段矩阵 ================= */
const EXP_MODEL_DIR={
  'tr-t07-n110-v4-r-h1000':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_R_h1000/checkpoint-10000',
  'tr-t07-n110-v4-r-h500':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_R_h500/checkpoint-10000',
  'tr-t07-n110-v4-c-r0p5-39546':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_C_r0p5_39546/checkpoint-10000',
  'tr-t07-n110-v4-j-h1000':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_J_h1000/checkpoint-10000',
  'tr-t07-n110-m-h1000-46137':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_M_h1000_46137/checkpoint-10000',
  'tr-t07-n110-tau0-base':'robopretrain/t07_insertpen_ft_n110/t07_n110__tau0_base/checkpoint-10000',
  'tr-t07-n110-v4-r-h1000-c10k':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_R_h1000_c10k/checkpoint-10000',
  'tr-t07-n110-v4-r-h500-c10k':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_R_h500_c10k/checkpoint-10000',
  'tr-t07-n110-v4-c-r0p5-39546-c10k':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_C_r0p5_39546_c10k/checkpoint-10000',
  'tr-t07-n110-v4-j-h1000-c10k':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_J_h1000_c10k/checkpoint-10000',
  'tr-t07-n110-m-h1000-46137-c10k':'robopretrain/t07_insertpen_ft_n110/t07_n110__v4_M_h1000_46137_c10k/checkpoint-10000',
  'tr-t07-n110-tau0-base-c10k':'robopretrain/t07_insertpen_ft_n110/t07_n110__tau0_base_c10k/checkpoint-10000',
  'tr-t07-n122-v4-r-h1000-c10k':'robopretrain/t07_insertpen_ft_n122/t07_n122__v4_R_h1000_c10k/checkpoint-10000',
  'tr-t07-n122-tau0-base-c10k':'robopretrain/t07_insertpen_ft_n122/t07_n122__tau0_base_c10k/checkpoint-10000'};
function expCommands(run,path,arm,seconds,speed){
  const L=[];
  if(path==='daemon'){
    const cfg=EXP_SERVER_CFG[run.id];
    L.push('# 5090（ssh ubuntu@192.168.31.71）：切换模型');
    if(cfg)L.push('cd ~/robot_inference','./model_service_dev/envs/server-ui/bin/python -m model_service_dev.server.run stop --wait','./model_service_dev/envs/server-ui/bin/python -m model_service_dev.server.run select --config model_service_dev/configs/servers/'+cfg,'./model_service_dev/envs/server-ui/bin/python -m model_service_dev.server.run start --wait','./model_service_dev/envs/server-ui/bin/python -m model_service_dev.server.run status');
    else L.push('# 预训练基座无三路部署合同，这套 daemon+manager 路径暂不能直接测，需另做适配。');
    L.push('','# 63：真机执行（逐条）','cd ~/robot_inference','source /opt/ros/jazzy/setup.bash; source ~/LIFT/body/ROS2/install/setup.bash; source ~/ROS2_LIFT_Play/realsense/install/setup.bash; source ~/arx_collect_v2_x5ws/install/setup.bash; export ROS_DOMAIN_ID=63','PY=~/robot_inference/inference_client_dev/envs/robot-runtime/bin/python','$PY -m inference_client_dev.client.run inference stop','$PY -m inference_client_dev.client.run robot reset','$PY -m inference_client_dev.client.run experiment select --config ~/robot_inference/inference_client_dev/configs/experiments/insertpens-rtc.json --inference-every 20','$PY -m inference_client_dev.client.run robot start','$PY -m inference_client_dev.client.run robot ready','# 连续稳定性：重复 start/ready，建议连续 '+seconds+' 次（每次后在 63 肉眼确认并按顺序回填）','$PY -m inference_client_dev.client.run inference start --continuous','# 停止：$PY -m inference_client_dev.client.run inference stop');
  }else if(path==='unified'){
    const prof=run.id==='tr-t07-n110-v4-c-r0p5-39546'?'tau0-t07-c-r0p5':'tau0-'+run.id.replace(/^tr-/,'');
    L.push('# 63：统一客户端（先确认 5090 服务已挂对应权重，profile 不存在时需先按训练记录新建）','export PROFILE='+prof,'~/arx_client/run exptest-'+run.id.replace(/^tr-/,'')+' '+seconds);
  }else{
    const pol=speed==='1.0'?'stackcups_execution_100.yaml':'stackcups_execution.yaml';
    L.push('# 63：原生客户端（确认短语 EXECUTE STACKCUPS '+arm.toUpperCase()+' '+seconds+'S）','cd ~/t07_native_client','export ROBOT=arx63','source ~/arx_x5_lift_optimize/arx_collect_v2/tools/lib.sh; load_robot; source_ros','~/miniconda3/envs/act/bin/python stackcups_execute.py --server-url http://192.168.31.71:10089 --site-root ~/t07_native_client/site --policy ~/t07_native_client/'+pol+' --log-dir /tmp/t07_native_logs --arm '+arm+' --grippers model --seconds '+seconds+' --execute');
  }
  return L.join('\n')}
function viewExpTest(){
  const f=expFlt();
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  const matrixRuns=DATA.runs.filter(r=>expRowKey(r)&&expStageOf(r));
  const byRun={};(DATA.evals||[]).filter(e=>e.type==='closed_loop').forEach(e=>{(byRun[e.run_id]=byRun[e.run_id]||[]).push(e)});
  const inDim=e=>f.dim==='all'||testTypeOf(e)===f.dim;
  const evOf=rid=>(byRun[rid]||[]).filter(inDim);
  const baseEvOf=rid=>(byRun[rid]||[]).filter(inDim).map(sinceValidation).filter(Boolean);
  const allEv=matrixRuns.flatMap(r=>baseEvOf(r.id));
  const regEv=allEv.filter(e=>testTypeOf(e)==='regular'),pertEv=allEv.filter(e=>testTypeOf(e)==='perturbation'),stabEv=allEv.filter(e=>testTypeOf(e)==='stability');
  const mAll=expMetrics(allEv),mReg=expMetrics(regEv),mPert=expMetrics(pertEv),mStab=expMetrics(stabEv);
  const pct=m=>m.rate==null?'未标注':Math.round(m.rate*100)+'%（'+m.succ+'/'+m.lab+'）';
  v.appendChild(h('div',null,[h('h2',{text:'实验测试'}),h('p',{class:'sub',text:'一行是一个预训练配比（或官方基座），一列是一种训练阶段；同一个配比的 n110 与 n122 放在同一行，从左到右看训练量变化。格子里的数字只统计 2026-12-19 21:38 之后的新试验，此前探索性运行仅在格内标为历史探索，不计算成功率或耗时。此前试验均为探索性运行，只作历史上下文，不计入新一轮成功率、耗时和稳定性；顶部指标与下方进度表只统计 2026-12-19 21:38 之后的新试验。新记录从下面的发起测试面板开始就会带维度。'})]));
  v.appendChild(h('div',{class:'exp-kpis'},[
    h('div',{class:'exp-kpi'},[h('div',{class:'k',text:'扰动成功率'}),h('div',{class:'v',text:pct(mPert)}),h('div',{class:'d',text:'基线后 perturbation 类型评测 '+pertEv.length+' 条，未标注不计入'})]),
    h('div',{class:'exp-kpi'},[h('div',{class:'k',text:'任务成功率'}),h('div',{class:'v',text:pct(mReg)}),h('div',{class:'d',text:'新一轮基线后常规测试；此前探索性试验不计入'})]),
    h('div',{class:'exp-kpi'},[h('div',{class:'k',text:'平均单次耗时'}),h('div',{class:'v',text:mAll.avgDur==null?'—':mAll.avgDur.toFixed(1)+' s'}),h('div',{class:'d',text:'基线后按试验 duration_s 平均（当前筛选：'+({all:'全部维度',regular:'常规',perturbation:'扰动',stability:'连续稳定性'}[f.dim]||f.dim)+'）'})]),
    h('div',{class:'exp-kpi'},[h('div',{class:'k',text:'长时稳定性（最长连续成功）'}),h('div',{class:'v',text:stabEv.length?mStab.streak+' 次':'未测'}),h('div',{class:'d',text:'基线后 stability 类型评测 '+stabEv.length+' 条；连续 50 次无干预从这类测试开始统计'})])]));
  const dimSel=h('select',{onchange:e=>{f.dim=e.target.value;render()}},[['all','全部维度'],['regular','常规'],['perturbation','扰动'],['stability','连续稳定性']].map(([x,t])=>h('option',{value:x,text:t})));
  dimSel.value=f.dim;
  v.appendChild(h('div',{class:'filters'},[h('label',null,['统计维度',dimSel])]));
  const tb=h('table',{class:'t mx'});
  tb.appendChild(h('thead',null,[h('tr',null,[h('th',{text:'预训练配比'}),...EXP_STAGES.map(s=>h('th',{text:s[1]}))])]));
  tb.appendChild(h('tbody',null,EXP_ROWS.map(([rk,code,hrs])=>{
    const cells=EXP_STAGES.map(([sk])=>{
      const runs=matrixRuns.filter(r=>expRowKey(r)===rk&&expStageOf(r)===sk);
      if(!runs.length)return h('td',{class:'cell'},[h('span',{class:'idle',text:'未建记录'})]);
      return h('td',{class:'cell'},runs.map(r=>{
        const histEvs=evOf(r.id),evs=baseEvOf(r.id),m=expMetrics(evs);
        const histN=histEvs.reduce((sum,e)=>sum+(((e.closed_loop||{}).trials||[]).length),0);
        const last=[...evs].sort((a,b)=>(b.date||'').localeCompare(a.date||''))[0]
          ||[...histEvs].sort((a,b)=>(b.date||'').localeCompare(a.date||''))[0];
        const kids=[h('a',{href:hashFor(r.id),text:r.name})];
        if(evs.length){
          const line=[h('span',{class:'cell-rate',text:pct(m)}),' · 耗时 '+(m.avgDur==null?'—':m.avgDur.toFixed(1)+'s')+' · '+m.n+' 次 · '+m.vids+' 段视频'];
          if(last)line.push(h('a',{href:hashFor(last.id),text:' 详情评测'}));
          kids.push(h('span',{class:'cell-line'},line));
        }else if(histEvs.length){
          const histLine=['仅历史/无效 · '+histN+' 次（不计新统计）'];
          if(last)histLine.push(h('a',{href:hashFor(last.id),text:' 历史详情'}));
          kids.push(h('span',{class:'cell-line idle'},histLine));
        }else kids.push(h('span',{class:'cell-line',text:'未测（该维度）'}));
        return h('div',null,kids);
      }));
    });
    return h('tr',null,[h('td',null,[h('b',{text:code}),h('span',{class:'cell-sub',text:hrs})]),...cells]);
  })));
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'配比 × 训练阶段'}),h('p',{class:'sub',text:'命名口径：行是预训练数据配比（代码+总量），列是微调阶段（n110=110 条训练集、n122=122 条全量、_c10k=续训累计 20k 步）。同一行从左到右就是同一配比训练量增加的过程。'}),h('div',{class:'panel scroll'},[tb])]));
  /* 新一轮验证进度：基线之后、每份目标10次常规 */
  let valDone=0,valNeed=0;
  const valRows=[];
  VALIDATION_GROUPS.forEach(([gname,ids])=>{
    valRows.push(h('tr',null,[h('td',{colspan:7},[h('b',{text:gname})])]));
    ids.forEach(rid=>{
      const r=RUNS[rid];if(!r)return;
      const s=validationStatsForRun(rid);valDone+=s.n;valNeed+=s.remaining;
      const b=pretrainBadgeOf(r);
      valRows.push(h('tr',null,[
        h('td',null,[h('a',{href:hashFor(r.id),text:r.name}),b?h('span',{class:'recipe-badge',title:b.full},['配比 '+b.code+(b.hrs?' · '+b.hrs:'')]):null]),
        h('td',{class:'n',text:s.n+' / '+VALIDATION_TARGET}),
        h('td',{class:'n',text:s.remaining===0?'完成':'还差 '+s.remaining+' 次'}),
        h('td',null,[h('span',{class:'cell-rate',text:pct(s)})]),
        h('td',{class:'n',text:s.avgDur==null?'—':s.avgDur.toFixed(1)+' s'}),
        h('td',{class:'n',text:s.vids+' 段'}),
        h('td',{class:'n',text:s.latest||'—'})]));
    })});
  const valTb=h('table',{class:'t'},[h('thead',null,[h('tr',null,['模型','已完成','进度','成功率','平均耗时','视频','最近日期'].map(x=>h('th',{text:x})))]),h('tbody',null,valRows)]);
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'新一轮验证进度（每份 10 次常规）'}),h('p',{class:'sub',text:'基线：2026-12-19 21:38 起算，此前试验均为探索性运行，不计入成功率、耗时、视频数和次数。共需新做 '+valNeed+' 次（已完成 '+valDone+'/120）。保护停机等 invalid 试验只归档留痕，不计入次数和统计。测完一轮后由自动归档生成记录，这里会自动更新。'}),h('div',{class:'panel scroll'},[valTb])]));
  /* 按放置统计：起始帧左/中/右位置的入筒率（口径与进度表一致） */
  const placeCounts={left:{entered:0,not_entered:0,unknown:0,na:0},middle:{entered:0,not_entered:0,unknown:0,na:0},right:{entered:0,not_entered:0,unknown:0,na:0}};
  (DATA.evals||[]).filter(e=>e.type==='closed_loop'&&testTypeOf(e)==='regular'&&!((e.closed_loop||{}).supplemental)).forEach(e=>{
    ((e.closed_loop||{}).trials||[]).forEach(t=>{
      if(t.result==='invalid')return;
      const tm=expTrialTime(e,t);if(!tm||tm<new Date(VALIDATION_START))return;
      const pp=t.pen_placement;if(!pp)return;
      ['left','middle','right'].forEach(pos=>{const o=pp[pos]&&pp[pos].outcome;if(o&&placeCounts[pos][o]!=null)placeCounts[pos][o]++})})});
  const placeRows=[['左侧放置','left'],['中间放置','middle'],['右侧放置','right']].map(([label,pos])=>{
    const c=placeCounts[pos],judged=c.entered+c.not_entered;
    const rate=judged?Math.round(c.entered/judged*100)+'%（'+c.entered+'/'+judged+'）':'未判定';
    return h('tr',null,[h('td',null,[h('b',{text:label})]),h('td',{class:'n',text:c.entered+' 次'}),h('td',{class:'n',text:c.not_entered+' 次'}),h('td',{class:'n',text:c.unknown+' 次'}),h('td',{class:'n',text:c.na+' 次'}),h('td',null,[h('span',{class:'cell-rate',text:rate})])])});
  const placeTb=h('table',{class:'t'},[h('thead',null,[h('tr',null,['放置位','入筒','未入','不可确认','不适用','已判定入筒率'].map(x=>h('th',{text:x})))]),h('tbody',null,placeRows)]);
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'按放置统计（左 / 中 / 右）'}),h('p',{class:'sub',text:'按每轮起始帧三支笔的实际摆放位置统计（颜色随轮次变化，不按颜色归类）；遮挡或出画只记“不可确认”，不猜测；起始已在筒内记“不适用”。口径与进度表一致：只统计基线后有效常规试验，保护停机与补充轮不计。'}),h('div',{class:'panel scroll'},[placeTb])]));
  /* 每轮成功几支笔：按确凿入筒计数分布 */
  const penDist={0:0,1:0,2:0,3:0};let penTrials=0,penSum=0,penUnkTrials=0;
  (DATA.evals||[]).filter(e=>e.type==='closed_loop'&&testTypeOf(e)==='regular'&&!((e.closed_loop||{}).supplemental)).forEach(e=>{
    ((e.closed_loop||{}).trials||[]).forEach(t=>{
      if(t.result==='invalid')return;
      const tm=expTrialTime(e,t);if(!tm||tm<new Date(VALIDATION_START))return;
      const pp=t.pen_placement;if(!pp)return;
      penTrials++;
      const outs=['left','middle','right'].map(p=>pp[p]&&pp[p].outcome);
      const entered=outs.filter(o=>o==='entered').length;
      penSum+=entered;penDist[entered]++;
      if(outs.some(o=>o==='unknown'))penUnkTrials++})});
  const penRows=[0,1,2,3].map(k=>h('tr',null,[h('td',null,[h('b',{text:k+' 支'})]),h('td',{class:'n',text:penDist[k]+' 轮'})]));
  penRows.push(h('tr',null,[h('td',null,[h('b',{text:'平均（确凿）'})]),h('td',{class:'n',text:penTrials?(penSum/penTrials).toFixed(2)+' 支/轮':'—'})]));
  const penTb=h('table',{class:'t'},[h('thead',null,[h('tr',null,['确凿入筒支数','轮次数'].map(x=>h('th',{text:x})))]),h('tbody',null,penRows)]);
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'每轮入筒笔数分布'}),h('p',{class:'sub',text:'只计视频可确凿确认入筒的支数；遮挡的笔不猜测，可能使真实入筒数高于表中确凿数。共 '+penTrials+' 轮有放置记录，其中 '+penUnkTrials+' 轮含不可确认项。'}),h('div',{class:'panel scroll'},[penTb])]));
  /* 发起测试 */
  const runSel=h('select',{},matrixRuns.map(r=>h('option',{value:r.id,text:r.name})));
  if(RUNS['tr-t07-n110-v4-r-h1000']&&matrixRuns.some(r=>r.id==='tr-t07-n110-v4-r-h1000'))runSel.value='tr-t07-n110-v4-r-h1000';
  const pathSel=h('select',{},[['daemon','daemon + manager（5090 /predict）'],['unified','统一客户端'],['native','原生客户端']].map(([x,t])=>h('option',{value:x,text:t})));
  const typeSel=h('select',{},[['regular','常规任务'],['perturbation','扰动'],['stability','连续稳定性']].map(([x,t])=>h('option',{value:x,text:t})));
  const pertSel=h('select',{},[['push','推杆/物体位移'],['light','背景光照'],['location','位置扰动'],['instruction','口语化指令改写'],['other','其他']].map(([x,t])=>h('option',{value:x,text:t})));
  const armSel=h('select',{},[['both','双臂'],['right','仅右臂']].map(([x,t])=>h('option',{value:x,text:t})));
  const speedSel=h('select',{},[['0.1','0.1（保守限速）'],['1.0','1.0（全速，仅原生）']].map(([x,t])=>h('option',{value:x,text:t})));
  const secIn=h('input',{type:'number',value:'60',min:'1'});
  const cmdPre=h('pre',{class:'cmdbox'});
  function refreshCmd(){
    const r=RUNS[runSel.value];if(!r)return;
    pertSel.disabled=typeSel.value!=='perturbation';
    cmdPre.textContent=expCommands(r,pathSel.value,armSel.value,secIn.value||'60',speedSel.value)}
  [runSel,pathSel,typeSel,pertSel,armSel,speedSel].forEach(s=>s.addEventListener('change',refreshCmd));
  secIn.addEventListener('input',refreshCmd);
  const launchBox=h('div',{class:'panel'},[
    h('div',{class:'launch-grid'},[
      h('label',null,['模型',runSel]),h('label',null,['执行路径',pathSel]),h('label',null,['测试维度',typeSel]),
      h('label',null,['扰动类型',pertSel]),h('label',null,['手臂（原生）',armSel]),h('label',null,['原生速度',speedSel]),
      h('label',null,['秒数 / 连续次数',secIn])]),
    h('div',{class:'cell-sub',style:'margin:8px 0 4px',text:'复制到对应机器终端执行：'}),
    cmdPre,
    h('div',{style:'display:flex;gap:8px;margin-top:8px;flex-wrap:wrap'},[h('button',{class:'btn',type:'button',text:'复制命令',onclick:async()=>{try{await navigator.clipboard.writeText(cmdPre.textContent);alert_line('命令已复制。')}catch(e){alert_line('复制失败，请手动选中命令复制。')}}})])]);
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'发起一轮测试'}),h('p',{class:'sub',text:'网页不能直接驱动机器人。流程是：选好模型和维度 → 复制命令去真机执行 → 回来在下面填成败。在本机管理页打开（127.0.0.1 admin）时会直接写成评测记录草稿；在公开页面填写则先存本机待归档，导出 JSON 发我入册。视频与关节曲线仍由归档流程从 63 的运行目录补齐。'}),launchBox]));
  /* 测后填写 */
  const resSel=h('select',{},[['success','成功'],['fail','失败'],['partial','部分完成'],['invalid','无效'],['unlabeled','暂未标注']].map(([x,t])=>h('option',{value:x,text:t})));
  const durIn=h('input',{type:'number',placeholder:'如 55.8'});
  const fmIn=h('select',{},[['','未分类'],['保护停机：墙间隙/奇异点','保护停机：墙间隙/奇异点'],['保护停机：电流限值','保护停机：电流限值'],['保护停机：关节限位','保护停机：关节限位'],['推理连接中断','推理连接中断'],['超时停机','超时停机'],['手动停止（成败待判定）','手动停止'],['未夹住/闭合失败','未夹住/闭合失败'],['掉落','掉落'],['放置失败','放置失败'],['其他','其他']].map(([x,t])=>h('option',{value:x,text:t})));
  const byIn=h('input',{type:'text',value:'Lerong Zhang'});
  const rdIn=h('input',{type:'text',placeholder:'63 运行目录名（可选）'});
  const noteIn=h('input',{type:'text',placeholder:'备注（可选）'});
  const pendBox=h('div',{class:'panel'});
  function renderPending(){
    const a=pendingEvals();pendBox.textContent='';
    pendBox.appendChild(h('div',{class:'cell-sub',text:a.length?'本机待归档 '+a.length+' 条（公开页填写时暂存浏览器；导出后发我即可入册）：':'本机暂无待归档记录。'}));
    a.forEach((p,i)=>pendBox.appendChild(h('div',{class:'pending-item'},[h('b',{text:(RUNS[p.run_id]?RUNS[p.run_id].name:p.run_id)}),' · '+p.test_type+' · '+p.result+' · '+p.saved_at,h('button',{class:'btn sm',type:'button',text:'删除',style:'margin-left:8px',onclick:()=>{const b=pendingEvals();b.splice(i,1);savePending(b);renderPending()}})])));
    if(a.length)pendBox.appendChild(h('div',{style:'display:flex;gap:8px;margin-top:8px;flex-wrap:wrap'},[h('button',{class:'btn',type:'button',text:'导出待归档 JSON',onclick:()=>{
      const blob=new Blob([JSON.stringify(pendingEvals(),null,2)],{type:'application/json'});const u=URL.createObjectURL(blob);
      const aEl=document.createElement('a');aEl.href=u;aEl.download='realrecord-pending-evals.json';aEl.click();setTimeout(()=>URL.revokeObjectURL(u),2000)}})]))}
  const saveBtn=h('button',{class:'btn',type:'button',text:ADMIN.on?'保存为评测记录（admin 直接落盘）':'存入本机待归档',onclick:async()=>{
    const run=RUNS[runSel.value];if(!run)return;
    const payload={run_id:run.id,client_path:pathSel.value,test_type:typeSel.value,
      perturbation_kind:typeSel.value==='perturbation'?pertSel.value:null,
      result:resSel.value,duration_s:durIn.value?Number(durIn.value):null,
      failure_mode:fmIn.value||null,label_by:byIn.value.trim()||null,
      run_dir:rdIn.value.trim()||null,trial_note:noteIn.value.trim(),
      config_variant:EXP_VARIANT[run.id]||null,server_model_dir:EXP_MODEL_DIR[run.id]||null,
      client_args:pathSel.value==='daemon'?{plan:'rtc',control_hz:30,inference_every:20,ensemble_decay:0.01,mode:'live'}:{},
      tags:['exptest',typeSel.value]};
    saveBtn.disabled=true;
    try{
      if(ADMIN.on){
        const r=await adminCall('/api/create_eval',payload);
        alert_line('已写入评测记录 '+r.created+'，页面将刷新。');setTimeout(()=>location.reload(),600)}
      else{
        const a=pendingEvals();payload.saved_at=new Date().toISOString();a.push(payload);savePending(a);renderPending();
        alert_line('已存入本机待归档。真机视频和关节曲线之后由归档流程从 63 运行目录补齐。')}
    }catch(e){alert_line('保存失败：'+e.message)}
    saveBtn.disabled=false}});
  renderPending();refreshCmd();
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'测完填写'}),h('div',{class:'panel'},[
    h('div',{class:'launch-grid'},[h('label',null,['结果',resSel]),h('label',null,['耗时（秒）',durIn]),h('label',null,['失败方式',fmIn]),h('label',null,['标注人',byIn]),h('label',null,['63 运行目录名',rdIn]),h('label',null,['备注',noteIn])]),
    h('div',{style:'margin-top:10px'},[saveBtn])]),pendBox]));
  return v}

/* ================= 评测详情 ================= */
function videoTile(t,v,ev){
  if(!v)return h('figure',null,[h('div',{class:'vph',text:'还没有视频。把视频上传到 HF 数据集后，在记录里填 url。'}),h('figcaption',{text:'第 '+t.n+' 次 · '+RESULT[t.result]})]);
  const vid=h('video',{controls:true,preload:'none',playsinline:true,src:v.url,'aria-label':'第 '+t.n+' 次 '+v.camera});
  return h('figure',null,[vid,h('figcaption',null,['第 '+t.n+' 次 · '+v.camera+' · '+RESULT[t.result]+' · ',h('a',{href:v.url,target:'_blank',rel:'noreferrer',text:'打开原文件'})])])}
function deployCell(e){
  const c=(e.deployment||{}).client||{};
  if(c.config_id&&DC[c.config_id])return h('span',null,[linkTo(c.config_id,DC[c.config_id].name),c.config_variant?h('span',{class:'cell-sub',text:c.config_variant}):null]);
  if(c.config_id)return h('span',{class:'hash',text:c.config_id});
  return h('span',null,[h('span',{class:'missing',text:'未关联'}),c.name?h('span',{class:'cell-sub',text:c.name}):null])}
function deployTable(e){
  const d=e.deployment||{},c=d.client||{},s=d.server||{};
  const rows=[['机器',d.robot||'—'],['驱动',d.driver||'—'],
    ['部署配置',c.config_id&&DC[c.config_id]?linkTo(c.config_id,DC[c.config_id].name):(c.config_id?h('span',{class:'hash',text:c.config_id}):missing('未关联部署配置记录'))],
    ['部署变体',c.config_variant||'—'],
    ['配置哈希',c.config_sha256?h('span',{class:'hash',text:c.config_sha256}):'—'],
    ['服务端口',s.port==null?'—':String(s.port)],['服务协议',s.protocol||'—'],
    ['服务启动',s.started||missing('缺，无法排除端口换了别的模型')],['模型目录',s.model_dir?h('span',{class:'hash',text:s.model_dir}):'—'],
    ['客户端',(c.name||'—')+(c.git_hash?' @'+c.git_hash.slice(0,8):'')],['控制循环（实测）',c.loop_hz==null?'—':c.loop_hz+' Hz']];
  Object.entries(c.args||{}).forEach(([k,x])=>{if(x!=null)rows.push(['参数 '+k,String(x)])});
  return kvTable(rows)}
function trialLabelBtns(e,t){
  return h('span',{class:'adm',style:'margin-left:6px'},[['success','标成功'],['fail','标失败']].map(([res,lab])=>{
    return h('button',{class:'btn sm',type:'button',text:lab,onclick:async ev=>{
      ev.currentTarget.disabled=true;
      try{await adminCall('/api/label_trial',{id:e.id,n:t.n,result:res,label_by:'Lerong Zhang'});alert_line('已标注第 '+t.n+' 次为'+RESULT[res]+'。');render()}
      catch(x){alert_line('标注失败：'+x.message);ev.currentTarget.disabled=false}
    }});
  }))}
function viewEval(id){
  const e=EVALS[id];if(!e)return viewMissing('找不到评测 '+id);
  const run=RUNS[e.run_id];
  const v=h('div',{style:'display:flex;flex-direction:column;gap:16px'});
  v.appendChild(h('div',{class:'crumb'},[h('a',{href:'#all',text:'← 全部训练'}),run?h('span',null,[' / ',h('a',{href:hashFor(run.id),text:run.name})]):null]));
  v.appendChild(h('div',null,[h('h2',{text:e.task+' · '+(e.type==='closed_loop'?'真机评测':'开环评测'),style:'font-size:20px'}),
    h('div',{style:'display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center'},[recipeBadgeOf(e),((e.closed_loop||{}).test_type&&e.closed_loop.test_type!=='regular')?h('span',{class:'pill',title:((e.closed_loop.perturbation||{}).note||'')},['维度 '+({perturbation:'扰动',stability:'连续稳定性'}[e.closed_loop.test_type]||e.closed_loop.test_type)+(((e.closed_loop.perturbation||{}).kind)?' · '+e.closed_loop.perturbation.kind:'')]):null,tagOf(e)?h('span',{class:'pill tag-sample',text:tagOf(e)}):null,
      h('span',{class:'sub num',text:e.id+' · '+e.date+' · checkpoint '+fmtNum(e.checkpoint.step)+' · 协议 '+e.protocol.name+' '+e.protocol.version}),delBtn(e.id,'删除这条评测')])]));
  const hashOK=run&&(run.checkpoints.find(c=>c.step===e.checkpoint.step)||{}).sha256;
  v.appendChild(h('div',{class:'panel'},[kvTable([['训练',run?h('a',{href:hashFor(run.id),text:run.name}):e.run_id],
    ['权重哈希（实际加载）',e.checkpoint.sha256?h('span',{class:'hash',text:e.checkpoint.sha256}):missing('缺，无法确认跑的是哪个权重')],
    ['与训练记录一致',e.checkpoint.sha256&&hashOK?(e.checkpoint.sha256===hashOK?h('span',{class:'ok',text:'一致'}):h('span',{class:'bad',text:'不一致'})):'无法核对'],
    ['提示词',e.instruction||'—']])]));
  if(e.type==='closed_loop'){
    const s=trialStats(e);
    const w=[];
    if(!s.enough)w.push('只有 '+s.n+' 次试验，少于要求的 '+((e.closed_loop&&e.closed_loop.min_trials_required)||3)+' 次，不能当结论。');
    if(!e.prediction||!e.prediction.text)w.push('没有跑之前写的预测。');else if(e.prediction.after_the_fact)w.push('预测是事后补写的。');
    if(s.unlabeled)w.push(s.unlabeled+' 次试验还没人标注成败。');
    if(w.length)v.appendChild(h('div',{class:'banner'},w.map(x=>h('div',{text:x}))));
    v.appendChild(h('section',{class:'sec'},[h('h2',{text:'部署配置'}),h('p',{class:'sub',text:'同一个 checkpoint 换了下面任何一项，就是另一个系统。'}),h('div',{class:'panel'},[deployTable(e)])]));
    if(e.prediction&&e.prediction.text)v.appendChild(h('section',{class:'sec'},[h('h2',{text:'跑之前的预测'}),h('div',{class:'panel'},[h('p',{text:e.prediction.text}),e.prediction.falsified_if?h('p',{class:'sub',text:'判否条件：'+e.prediction.falsified_if}):null])]));
    v.appendChild(h('section',{class:'sec'},[h('h2',{text:'逐次试验'}),h('div',{class:'panel scroll'},[h('table',{class:'t'},[
      h('thead',null,[h('tr',null,['#','结果','时长(s)','失败方式','标注人','运行目录','备注'].map(x=>h('th',{text:x})))]),
      h('tbody',null,e.closed_loop.trials.map(t=>h('tr',null,[h('td',{class:'n',text:t.n}),h('td',null,[h('span',{class:t.result==='success'?'ok':t.result==='unlabeled'?'warn':'',text:RESULT[t.result]}),
        trialLabelBtns(e,t)]),
        h('td',{class:'n',text:t.duration_s==null?'—':t.duration_s}),h('td',{text:t.failure_mode||''}),h('td',{text:t.label_by||''}),h('td',{class:'hash',text:t.run_dir||''}),h('td',{text:t.note||''})])))])])]));
    v.appendChild(h('section',{class:'sec'},[h('h2',{text:'视频（头部 / 左腕 / 右腕）'}),h('p',{class:'sub',text:'每次试验三路相机并排。缺哪一路就标缺哪一路。'}),h('div',{style:'display:flex;flex-direction:column;gap:12px'},e.closed_loop.trials.map(t=>trialCard(t,e.task)))]));
  }else{
    const m=(e.open_loop&&e.open_loop.metrics)||{};
    v.appendChild(h('section',{class:'sec'},[h('h2',{text:'开环指标'}),h('div',{class:'panel'},[Object.keys(m).length?kvTable(Object.entries(m).map(([k,x])=>[k,Number(x).toFixed(5)])):h('p',{class:'sub',text:'没有指标'}),
      h('p',{class:'sub',text:'请求数 '+((e.open_loop&&e.open_loop.num_requests)||'—')+'，种子数 '+((e.open_loop&&e.open_loop.num_seeds)||'—')})])]));
  }
  if(e.conclusion)v.appendChild(h('section',{class:'sec'},[h('h2',{text:'结论'}),h('div',{class:'panel'},[h('p',{text:e.conclusion})])]));
  return v}

/* ================= 对比：沿链逐环显示不同 ================= */
const cmpSel=new Set();
function viewCompare(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  v.appendChild(h('div',null,[h('h2',{text:'对比'}),h('p',{class:'sub',text:'选 2 条以上训练，按 数据 → 训练 → checkpoint 逐环对齐，取值不同的行高亮。真机结果变好或变差时，先看哪一环变了。'})]));
  const list=h('div',{class:'panel',style:'display:flex;flex-wrap:wrap;gap:8px 18px'},DATA.runs.map(r=>{
    const cb=h('input',{type:'checkbox',id:'c-'+r.id,onchange:ev=>{ev.target.checked?cmpSel.add(r.id):cmpSel.delete(r.id);renderCmp()}});cb.checked=cmpSel.has(r.id);
    return h('label',{for:'c-'+r.id,style:'display:flex;gap:6px;align-items:center;font-size:13px'},[cb,r.name])}));
  v.appendChild(list);v.appendChild(h('div',{id:'cmpbox'}));return v}
function renderCmp(){
  const box=$('#cmpbox');if(!box)return;box.textContent='';
  const items=[...cmpSel].map(i=>RUNS[i]).filter(Boolean);
  if(items.length<2){box.appendChild(h('div',{class:'empty',text:'选 2 条以上。'}));return}
  const groups=[
    ['数据',[['数据配置',r=>r.data.config_name],['训练集数',r=>r.data.train_episodes],['验证集数',r=>r.data.val_episodes],['训练锚点数',r=>r.data.train_anchors||'未记录'],['配比',r=>r.data.sources.map(s=>s.name+':'+(s.weight==null?'?':s.weight)).join(' ')]]],
    ['训练',[['类型',r=>KIND[r.kind]],['基座',r=>basename(r.base.model_path)],['步数',r=>r.hparams.max_steps],['全局 batch',r=>r.hparams.global_batch],['学习率',r=>r.hparams.learning_rate],['调度',r=>r.hparams.scheduler],['预热',r=>r.hparams.warmup_steps],['种子',r=>r.hparams.seed==null?'—':r.hparams.seed],['可训练',r=>(r.hparams.trainable||[]).join('+')],
      ...[...new Set(items.flatMap(r=>Object.keys(r.hparams.extra||{})))].map(k=>[k,r=>(r.hparams.extra||{})[k]==null?'—':String((r.hparams.extra||{})[k])]),
      ['机器',r=>r.hardware.machine+' × '+r.hardware.gpus],['代码',r=>(r.code.git_hash?r.code.git_hash.slice(0,8):'无版本')+(r.code.dirty?' 未提交':'')]]],
    ['checkpoint',[['权重哈希（末）',r=>{const c=r.checkpoints.filter(x=>x.sha256).slice(-1)[0];return c?c.sha256.slice(0,12)+'…':'无'}]]],
    ['结果',[['末 loss',r=>fmtLoss(r.loss.final)],['真机',r=>{const e=closedEvalsOf(r);if(!e.length)return '未真机';return e.map(x=>{const s=trialStats(x);return x.task+' '+(s.labeled?s.success+'/'+s.labeled:'未标注 '+s.n+' 次')}).join('；')}]]]];
  const t=h('table',{class:'cmp'});
  t.appendChild(h('thead',null,[h('tr',null,[h('th',{text:'项'}),...items.map(r=>h('th',{text:r.name}))])]));
  const tb=h('tbody');
  groups.forEach(([g,rows])=>{tb.appendChild(h('tr',{class:'grp'},[h('td',{colspan:items.length+1,text:g})]));
    rows.forEach(([k,f])=>{const vals=items.map(r=>String(f(r)));tb.appendChild(h('tr',{class:new Set(vals).size>1?'diff':''},[h('td',{class:'k',text:k}),...vals.map(x=>h('td',{class:'n',text:x}))]))})});
  t.appendChild(tb);box.appendChild(h('div',{class:'scroll'},[t]))}

/* ================= 启动 ================= */
function render(){
  const r=route(),main=$('#main');main.textContent='';
  renderTabs(r.v==='intro'?'intro':(r.v==='vendor'||r.v==='vtest')?'vendor':r.v==='compare'?'compare':r.v==='real'?'real':r.v==='exptest'?'exptest':(r.v==='datasets'||r.v==='dataset')?'datasets':(r.v==='plans'||r.v==='plan')?'plans':(r.v==='stacks'||r.v==='stack')?'stacks':(r.v==='deployments'||r.v==='deployment')?'deploy':(r.v==='groups'||r.v==='group')?'groups':(r.v==='recipes'||r.v==='recipe')?'recipes':(r.v==='run'&&RUNS[r.id])?(GROUP.pre.includes(RUNS[r.id].kind)?'pre':'ft'):(r.v==='home'&&r.group)?r.group:(r.v==='home'?'all':'intro'));
  let view;
  if(r.v==='intro')view=viewIntro();else if(r.v==='vendor')view=viewVendor();else if(r.v==='vtest')view=viewVtest(r.id);else if(r.v==='run')view=viewRun(r.id);else if(r.v==='eval')view=viewEval(r.id);else if(r.v==='compare')view=viewCompare();else if(r.v==='recipes')view=viewRecipes();else if(r.v==='real')view=viewReal();else if(r.v==='exptest')view=viewExpTest();else if(r.v==='datasets')view=viewDatasets();else if(r.v==='dataset')view=viewDataset(r.id);else if(r.v==='plans')view=viewPlans();else if(r.v==='plan')view=viewPlan(r.id);else if(r.v==='deployments')view=viewDeployments();else if(r.v==='deployment')view=viewDeployment(r.id);else if(r.v==='stacks')view=viewStacks();else if(r.v==='stack')view=viewStack(r.id);else if(r.v==='groups')view=viewGroups();else if(r.v==='group')view=viewGroup(r.id);else if(r.v==='recipe')view=viewRecipe(r.id);else view=viewHome(r.group||'');
  main.appendChild(adminBar());
  main.appendChild(view);
  if(r.v==='home')renderTable();if(r.v==='compare')renderCmp();
  window.scrollTo(0,0)}
/* ================= 数据集 / 采集方案 / 训练栈 / 实验组 ================= */
const DS={},CP={},ST={},XG={},DC={};
(DATA.datasets||[]).forEach(x=>DS[x.id]=x);(DATA.plans||[]).forEach(x=>CP[x.id]=x);(DATA.stacks||[]).forEach(x=>ST[x.id]=x);(DATA.deployments||[]).forEach(x=>DC[x.id]=x);(DATA.groups||[]).forEach(x=>XG[x.id]=x);
function hashAny(id){const m={'cs-':'#cs-','ds-':'#d-','cp-':'#p-','st-':'#s-','dc-':'#dc-','xg-':'#x-','rc-':'#c-','tr-':'#r-','ev-':'#e-'};for(const k in m)if(id.startsWith(k))return k==='cs-'?'#'+id:m[k]+id.slice(3);return '#'}
function linkTo(id,label){return h('a',{href:hashAny(id),text:label||id})}
function sec(title,kids,id){return h('section',{class:'sec',id:id||null},[h('h2',{text:title}),...kids])}
function crumb(href,text){return h('div',{class:'crumb'},[h('a',{href,text:'← '+text})])}
function pendTag(x){return x._pending?h('span',{class:'pill tag-sample',text:'待登记'}):null}
function listOf(items,fn){return items&&items.length?h('ul',{style:'margin:0;padding-left:1.2em;display:flex;flex-direction:column;gap:4px'},items.map(fn)):h('span',{class:'idle',text:'无'})}
const VSTAT={verified:'已验证',unverified:'未验证',partial:'部分验证',unknown:'未知'};
const WHERE={inspire:'启智',hf:'Hugging Face',local:'本机',machine:'机器'};

/* ---- 预览视频 ---- */
const VIEWN={head:'头部相机',left_wrist:'左腕相机',right_wrist:'右腕相机'};
function previewSrc(d){const pv=d.preview;if(!pv)return null;if(pv.url)return pv.url;if(ADMIN.on)return '/preview/'+pv.file;return null}
function previewBox(d){
  const pv=d.preview;
  if(!pv)return h('div',{class:'empty',text:'这个数据集还没有预览视频。'});
  const src=previewSrc(d);
  const labels=h('div',{class:'pvlabels',style:'grid-template-columns:repeat('+pv.views.length+',1fr)'},pv.views.map(v=>h('span',{text:VIEWN[v]||v})));
  const box=h('div',{class:'pvbox'},[labels,
    src?h('video',{class:'pv',controls:true,muted:true,loop:true,playsinline:true,preload:'metadata',src:src,'aria-label':d.name+' 预览'}):h('div',{class:'empty',text:'预览已生成，但还没有公开地址，只有在本机管理页里能播。'})]);
  const rows=pv.episodes.map(e=>h('tr',null,[h('td',{class:'num',text:'第 '+e.episode_index+' 集'}),h('td',{class:'num',text:fmtNum(e.frames)+' 帧'}),h('td',{class:'num',text:e.seconds+' 秒'}),
    h('td',{class:'num',text:e.speed>1?e.speed+' 倍速':'原速'})]));
  return h('div',{class:'two'},[h('div',null,[box,h('p',{class:'sub',text:pv.duration_s+' 秒 · '+pv.width+'×'+pv.height+' · '+(pv.bytes/1e6).toFixed(1)+' MB · '+pv.codec})]),
    h('div',{class:'panel'},[h('h3',{text:pv.episodes.length>1?'这条视频由哪几集拼成':'这条视频取自哪一集'}),h('p',{class:'sub',text:pv.selection+'。数据集共 '+fmtNum(pv.episodes_total)+' 集，预览只代表这一小部分。'}),
      h('table',{class:'t'},[h('thead',null,[h('tr',null,['集','长度','时长','播放速度'].map(x=>h('th',{text:x})))]),h('tbody',null,rows)]),
      (pv.shared_with||[]).length?h('p',{class:'sub',text:'同一份画面也属于 '+pv.shared_with.length+' 个数据集变体（只是动作定义不同）：'+pv.shared_with.map(i=>DS[i]?DS[i].variant||DS[i].name:i).join('、')}):null])])}
function openPreview(d){
  const dl=document.createElement('dialog');dl.className='zoom';
  dl.appendChild(h('div',null,[h('div',{class:'zhead'},[h('h3',{text:d.name+' · 预览'}),h('button',{class:'btn sm',type:'button',text:'关闭',onclick:()=>dl.close()})]),previewBox(d),
    h('p',{class:'sub'},[linkTo(d.id,'打开这个数据集的详情页')])]));
  document.body.appendChild(dl);dl.addEventListener('close',()=>{dl.querySelectorAll('video').forEach(v=>v.pause());dl.remove()});dl.showModal()}

/* ---- 数据集总览：按采集批次分组，批次下列版本 ---- */
function viewDatasets(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  const all=DATA.datasets||[];
  const batches=new Map();all.forEach(d=>{if(!batches.has(d.batch_id))batches.set(d.batch_id,[]);batches.get(d.batch_id).push(d)});
  const eps=all.filter(d=>!d.derived_from).reduce((a,d)=>a+d.episodes,0);
  v.appendChild(h('div',null,[h('h2',{text:'数据集'}),h('p',{class:'sub',text:'按采集批次分组，同一批的不同动作定义、不同子集放在一起。数据本体不进仓库，这里只记统计、校验结果和位置。共 '+all.length+' 个版本，'+batches.size+' 个批次，其中 '+all.filter(d=>d.preview).length+' 个有预览视频（头部相机，取正中间一集，不挑选）。'})]));
  if(!all.length){v.appendChild(h('div',{class:'empty',text:'还没有数据集记录。'}));return v}
  v.appendChild(h('div',{class:'panel'},[h('h3',{text:'采集数据集的命名'}),
    h('p',{class:'sub'},['数据目录里没有成文的命名规范。现有 23 个目录名里 17 个以 MMDD 日期开头，日期之后的部分没有固定结构；最新的叠杯子（arx_stackcups）和叠毛巾（fold_blue）反而没有日期。',
      '草案建议 ',h('code',{text:'<采集日期MMDD>_<任务>[_<批次序号>]'}),'，人名缩写、格式、动作语义不放进名字，写进记录字段。草案待组内确认，不改任何已有目录名。',' ',
      h('a',{href:'https://github.com/zhanglr77/realrecord/blob/main/protocols/dataset-naming.md',target:'_blank',rel:'noreferrer',text:'完整说明 →'})])]));
  const rows=[];
  batches.forEach((xs,b)=>{
    xs.sort((a,c)=>(a.derived_from?1:0)-(c.derived_from?1:0)||a.name.localeCompare(c.name));
    xs.forEach((d,i)=>rows.push(h('tr',{class:'row'},[
      h('td',{class:'name'},i===0?[h('b',{text:b}),h('span',{class:'cell-sub',text:(xs[0].batch_note||'')+' · '+xs.length+' 个版本'})]:[]),
      h('td',null,[linkTo(d.id,d.variant||d.name),pendTag(d)?h('span',{style:'margin-left:6px'},[pendTag(d)]):null,d.derived_from?h('span',{class:'cell-sub',text:'派生自 '+(DS[d.derived_from]?DS[d.derived_from].variant:d.derived_from)}):null]),
      h('td',null,[d.preview?h('button',{class:'btn sm',type:'button',text:'▶ 看',title:'播放这个数据集的预览',onclick:()=>openPreview(d)}):h('span',{class:'idle',text:'无'})]),
      h('td',{class:'num',text:fmtNum(d.episodes)+' 集'}),h('td',{class:'num',text:fmtNum(d.frames)+' 帧'}),
      h('td',null,[h('span',{class:'mono',text:d.action_semantics.length>46?d.action_semantics.slice(0,46)+'…':d.action_semantics,title:d.action_semantics})]),
      h('td',null,[d.collection_plan_id&&CP[d.collection_plan_id]?linkTo(d.collection_plan_id,CP[d.collection_plan_id].name.split('（')[0]):h('span',{class:'missing',text:'未关联'})]),
      h('td',null,[h('span',{class:'pill '+(d.validation.status==='verified'?'ok':d.validation.status==='unverified'?'warn':'idle'),text:VSTAT[d.validation.status]})]),
      h('td',null,(d.locations||[]).map(l=>h('span',{class:'pill '+(l.verified?'':'warn'),style:'margin-right:4px',title:l.label+(l.verified?'':'（未核实）'),text:WHERE[l.where]+(l.verified?'':'?')}))),
      h('td',null,[(d.used_by_recipes||[]).length?h('span',{class:'num',text:d.used_by_recipes.length+' 个配方'}):h('span',{class:'idle',text:'未被引用'})])])))});
  const t=h('table',{class:'runs'});
  t.appendChild(h('thead',null,[h('tr',null,['采集批次','版本','预览','集数','帧数','动作含义','采集方案','校验','位置','被引用'].map(x=>h('th',{text:x})))]));
  t.appendChild(h('tbody',null,rows));
  v.appendChild(h('div',{class:'scroll'},[t]));
  v.appendChild(h('p',{class:'sub',text:'位置标签后带“?”表示只是文档声明、我没有核实到存在。'}));
  return v}

function viewDataset(id){
  const d=DS[id];if(!d)return viewMissing('找不到数据集 '+id);
  const v=h('div',{style:'display:flex;flex-direction:column;gap:16px'});
  v.appendChild(crumb('#datasets','全部数据集'));
  v.appendChild(h('div',null,[h('h2',{text:d.name,style:'font-size:20px'}),h('div',{style:'display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center'},[pendTag(d),
    h('span',{class:'pill '+(d.validation.status==='verified'?'ok':'warn'),text:VSTAT[d.validation.status]}),h('span',{class:'sub num',text:d.id+' · 批次 '+d.batch_id}),delBtn(d.id,'删除这个数据集')])]));
  const sib=(DATA.datasets||[]).filter(x=>x.batch_id===d.batch_id&&x.id!==d.id);
  if(sib.length)v.appendChild(h('div',{class:'panel'},[h('h3',{text:'同一批次的其它版本'}),h('div',{class:'relset',style:'display:flex;flex-wrap:wrap;gap:6px 14px'},sib.map(x=>linkTo(x.id,x.variant||x.name)))]));
  v.appendChild(sec('长什么样',[previewBox(d)]));
  v.appendChild(sec('规模',[h('div',{class:'two'},[
    h('div',{class:'panel'},[kvTable([['集数',fmtNum(d.episodes)],['帧数',fmtNum(d.frames)],['帧率',d.fps+' Hz'],['折合时长','约 '+(d.frames/d.fps/60).toFixed(1)+' 分钟（名义，不是逐条时间戳之和）'],
      ['单集帧数',d.episode_frames&&d.episode_frames.median?d.episode_frames.min+' / '+d.episode_frames.median+' / '+d.episode_frames.max+'（最小/中位/最大）':'未记录'],['格式',d.format||'未记录'],['机器人',d.robot],['相机',(d.cameras||[]).join('、')||'未记录']])]),
    h('div',{class:'panel'},[h('h3',{text:'任务文本'}),listOf(d.instructions,t=>h('span',{class:'mono',text:t})),h('h3',{text:'成败标签',style:'margin-top:12px'}),
      kvTable([['成功',d.success_labels.success==null?'未记录':d.success_labels.success],['失败',d.success_labels.failed==null?'未记录':d.success_labels.failed],['依据',d.success_labels.basis||'—']])])])]));
  if((d.episode_list||[]).length){const el=d.episode_list,ok=el.filter(e=>e.success===true).length,bad=el.filter(e=>e.success===false).length;
    v.appendChild(sec('每一集',[h('p',{class:'sub',text:'共 '+el.length+' 集：采集时标成功 '+ok+'，标失败 '+bad+(el.length-ok-bad?'，未标 '+(el.length-ok-bad):'')+'。成败是采集时遥操作员的标记，不是看视频后的结论。'}),
      h('div',{class:'panel scroll'},[h('table',{class:'t'},[h('thead',null,[h('tr',null,['集','帧数','生效区间','生效帧','采集时标记','保护事件','保存时间','大小'].map(x=>h('th',{text:x})))]),
        h('tbody',null,el.map(e=>h('tr',null,[h('td',{class:'n',text:'episode_'+e.index}),h('td',{class:'n',text:fmtNum(e.frames)}),h('td',{class:'n',text:e.active?e.active[0]+'–'+e.active[1]:'—'}),
          h('td',{class:'n',text:e.active?fmtNum(e.active[1]-e.active[0]):'—'}),h('td',null,[h('span',{class:e.success===true?'ok':e.success===false?'bad':'',text:e.success===true?'成功':e.success===false?'失败':'未标'})]),
          h('td',{class:'n',text:e.guard_events==null?'—':e.guard_events}),h('td',{class:'n',text:e.saved_at?e.saved_at.replace('T',' ').slice(0,16):'—'}),h('td',{class:'n',text:e.size_mb==null?'—':e.size_mb+' MB'})])))])])]))}
  v.appendChild(sec('动作含义与采集',[h('div',{class:'panel'},[kvTable([['action 的含义',h('span',{class:'mono',text:d.action_semantics})],
    ['采集方案',d.collection_plan_id&&CP[d.collection_plan_id]?linkTo(d.collection_plan_id,CP[d.collection_plan_id].name):missing('未关联')],
    ['采集人',d.collected.by||'未记录'],['采集日期',(d.collected.date_start||d.collected.date_end)?(d.collected.date_start||'?')+' 至 '+(d.collected.date_end||'?'):missing('未记录')],['日期依据',d.collected.date_basis||'—'],
    ['遥操作员人数',d.collected.operators==null?'未记录':d.collected.operators],['采集命令',d.collected.command?h('span',{class:'hash',text:d.collected.command}):'未记录']])])]));
  v.appendChild(sec('校验',[h('div',{class:'panel'},[kvTable([['状态',VSTAT[d.validation.status]],['校验方',d.validation.by||'未记录'],['校验时间',d.validation.checked_at||'未记录'],
    ['视频完整解码',d.validation.video_full_decode==null?'未记录':(d.validation.video_full_decode?'是':'否')],['源 episode 已核对 / 不可用',(d.validation.source_episodes_verified==null?'—':d.validation.source_episodes_verified)+' / '+(d.validation.source_episodes_unavailable==null?'—':d.validation.source_episodes_unavailable)],['说明',d.validation.note||'—']])])]));
  v.appendChild(sec('数据在哪',[h('div',{class:'panel scroll'},[h('table',{class:'t'},[h('thead',null,[h('tr',null,['位置','类型','名称','已核实'].map(x=>h('th',{text:x})))]),
    h('tbody',null,d.locations.map(l=>h('tr',null,[h('td',{text:WHERE[l.where]}),h('td',{text:({raw:'原始',converted:'转换版',mirror:'镜像'})[l.kind]}),
      h('td',null,[l.url?h('a',{href:l.url,target:'_blank',rel:'noreferrer',text:l.label}):document.createTextNode(l.label)]),
      h('td',null,[h('span',{class:l.verified?'ok':'warn',text:l.verified?'是':'否，只是文档声明'})])])))])])]));
  v.appendChild(sec('谁在用',[h('div',{class:'panel'},[(d.used_by_recipes||[]).length?listOf(d.used_by_recipes,i=>RECIPES[i]?linkTo(i,RECIPES[i].name):document.createTextNode(i)):h('p',{class:'sub',text:'还没有配方引用这个数据集。'})])]));
  if(d.notes)v.appendChild(sec('备注',[h('div',{class:'panel'},[h('p',{text:d.notes})])]));
  return v}

/* ---- 采集方案 ---- */
function viewPlans(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  v.appendChild(h('div',null,[h('h2',{text:'采集方案'}),h('p',{class:'sub',text:'数据怎么采的。不同方案记录的 action 含义不同，混合训练前先看这里。'})]));
  const ps=DATA.plans||[];if(!ps.length){v.appendChild(h('div',{class:'empty',text:'还没有采集方案记录。'}));return v}
  const t=h('table',{class:'runs'});t.appendChild(h('thead',null,[h('tr',null,['方案','action 记录的是','state 记录的是','采样','客户端提交','数据集'].map(x=>h('th',{text:x})))]));
  t.appendChild(h('tbody',null,ps.map(p=>h('tr',{class:'row'},[h('td',{class:'name'},[linkTo(p.id,p.name),pendTag(p)?h('span',{style:'margin-left:6px'},[pendTag(p)]):null]),h('td',{text:p.action_recorded}),h('td',{text:p.state_recorded}),
    h('td',{class:'num',text:(p.sampling.fps||'?')+' Hz'}),h('td',null,[p.client&&p.client.commit?h('span',{class:'hash',text:p.client.commit.slice(0,10)}):h('span',{class:'missing',text:'未读到'})]),
    h('td',{class:'num',text:(p.used_by_datasets||[]).length+' 个'})]))));
  v.appendChild(h('div',{class:'scroll'},[t]));return v}
function viewPlan(id){
  const p=CP[id];if(!p)return viewMissing('找不到采集方案 '+id);
  const v=h('div',{style:'display:flex;flex-direction:column;gap:16px'});
  v.appendChild(crumb('#plans','全部采集方案'));
  v.appendChild(h('div',null,[h('h2',{text:p.name,style:'font-size:20px'}),h('div',{style:'display:flex;gap:8px;align-items:center'},[pendTag(p),h('span',{class:'sub num',text:p.id}),delBtn(p.id,'删除这个方案')])]));
  v.appendChild(sec('记录的内容',[h('div',{class:'panel'},[kvTable([['遥操作',p.teleop],['action',p.action_recorded],['state',p.state_recorded],['采样频率',(p.sampling.fps||'未记录')+' Hz'],['时间戳',p.sampling.timestamps||'未记录'],['图像',p.sampling.image_format||'未记录'],['说明',p.sampling.note||'—']])])]));
  if((p.safety||[]).length)v.appendChild(sec('安全机制',[h('div',{class:'panel'},[listOf(p.safety,s=>h('span',{text:s}))])]));
  const c=p.client||{};
  v.appendChild(sec('客户端与代码版本',[h('div',{class:'panel'},[kvTable([['客户端',c.name||'未记录'],['仓库',c.repo||'未记录'],['分支',c.branch||'未记录'],['提交',c.commit?h('span',{class:'hash',text:c.commit}):missing('未读到')],['入口命令',c.entry?h('span',{class:'hash',text:c.entry}):'未记录']])])]));
  if((p.differs_from||[]).length)v.appendChild(sec('和别的方案的区别',[h('div',{class:'panel'},[listOf(p.differs_from,x=>h('span',null,[CP[x.plan_id]?linkTo(x.plan_id,CP[x.plan_id].name):x.plan_id,'：'+x.what]))])]));
  if(p.mixing_note)v.appendChild(h('div',{class:'banner',text:'混合使用：'+p.mixing_note}));
  v.appendChild(sec('用了这个方案的数据集',[h('div',{class:'panel'},[(p.used_by_datasets||[]).length?listOf(p.used_by_datasets,i=>DS[i]?linkTo(i,DS[i].name):document.createTextNode(i)):h('p',{class:'sub',text:'还没有数据集关联这个方案。'})])]));
  if(p.notes)v.appendChild(sec('备注',[h('div',{class:'panel'},[h('p',{text:p.notes})])]));
  return v}

/* ---- 训练栈 ---- */
function viewStacks(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  v.appendChild(h('div',null,[h('h2',{text:'训练栈'}),h('p',{class:'sub',text:'怎么复现一次训练：解释器、源码快照、镜像、提交入口、配置变体、已知问题。不放凭据。'})]));
  const ss=DATA.stacks||[];if(!ss.length){v.appendChild(h('div',{class:'empty',text:'还没有训练栈记录。'}));return v}
  const t=h('table',{class:'runs'});t.appendChild(h('thead',null,[h('tr',null,['训练栈','框架','基座','典型配置','配置变体','已知问题','训练'].map(x=>h('th',{text:x})))]));
  t.appendChild(h('tbody',null,ss.map(s=>h('tr',{class:'row'},[h('td',{class:'name'},[linkTo(s.id,s.name),pendTag(s)?h('span',{style:'margin-left:6px'},[pendTag(s)]):null]),h('td',{text:s.framework||''}),
    h('td',{text:(s.base_models||[]).map(b=>b.name).join('、')||'—'}),h('td',{text:(s.compute&&s.compute.typical)||'—'}),h('td',{class:'num',text:(s.config_variants||[]).length+' 个'}),h('td',{class:'num',text:(s.known_issues||[]).length+' 条'}),h('td',{class:'num',text:(s.used_by_runs||[]).length+' 次'})]))));
  v.appendChild(h('div',{class:'scroll'},[t]));return v}
function viewStack(id){
  const s=ST[id];if(!s)return viewMissing('找不到训练栈 '+id);
  const v=h('div',{style:'display:flex;flex-direction:column;gap:16px'});
  v.appendChild(crumb('#stacks','全部训练栈'));
  v.appendChild(h('div',null,[h('h2',{text:s.name,style:'font-size:20px'}),h('div',{style:'display:flex;gap:8px;align-items:center'},[pendTag(s),h('span',{class:'sub num',text:s.id}),delBtn(s.id,'删除这个训练栈')])]));
  const r=s.runtime||{},c=s.compute||{},e=s.entrypoints||{},m=s.monitoring||{};
  v.appendChild(sec('基座与运行环境',[h('div',{class:'two'},[
    h('div',{class:'panel'},[h('h3',{text:'基座权重'}),h('table',{class:'t'},[h('thead',null,[h('tr',null,['名称','格式','位置'].map(x=>h('th',{text:x})))]),h('tbody',null,(s.base_models||[]).map(b=>h('tr',null,[h('td',{text:b.name}),h('td',{text:b.format||'—'}),h('td',{text:b.location_label||'—'})])))])]),
    h('div',{class:'panel'},[kvTable([['镜像',r.image||'未记录'],['解释器',r.interpreter||'未记录'],['源码快照',r.source_snapshot||'未记录'],['Python',r.python||'未记录'],['说明',r.note||'—']])])])]));
  v.appendChild(sec('算力与入口',[h('div',{class:'panel'},[kvTable([['平台',c.platform||'未记录'],['计算组',c.group||'未记录'],['典型配置',c.typical||'未记录'],['提交入口',e.submit||'未记录'],['节点入口',e.node||'未记录'],['CLI',e.cli||'未记录'],['smoke',e.smoke||'未记录'],['TensorBoard',m.tensorboard||'未记录'],['W&B',m.wandb||'未记录'],['状态文件',m.status_file||'未记录']])])]));
  v.appendChild(sec('配置变体',[h('div',{class:'panel scroll'},[h('table',{class:'t'},[h('thead',null,[h('tr',null,['变体','任务','动作模式','和基础配置的差别','配方'].map(x=>h('th',{text:x})))]),
    h('tbody',null,(s.config_variants||[]).map(x=>h('tr',null,[h('td',{text:x.name}),h('td',{text:x.task||'—'}),h('td',{class:'n',text:x.action_mode||'—'}),h('td',{text:x.differs||''}),h('td',null,[x.recipe_id&&RECIPES[x.recipe_id]?linkTo(x.recipe_id,RECIPES[x.recipe_id].name):document.createTextNode('—')])])))])])]));
  v.appendChild(sec('已知问题',[(s.known_issues||[]).length?h('div',{class:'panel scroll'},[h('table',{class:'t'},[h('thead',null,[h('tr',null,['问题','怎么处理','出现在'].map(x=>h('th',{text:x})))]),
    h('tbody',null,s.known_issues.map(x=>h('tr',null,[h('td',{text:x.what}),h('td',{text:x.fix||'没有记录'}),h('td',{text:x.seen_in||'—'})])))])]):h('div',{class:'empty',text:'没有记录。'})]));
  v.appendChild(sec('用了这个训练栈的训练',[h('div',{class:'panel'},[(s.used_by_runs||[]).length?listOf(s.used_by_runs,i=>RUNS[i]?linkTo(i,RUNS[i].name):document.createTextNode(i)):h('p',{class:'sub',text:'还没有训练关联这个训练栈。'})])]));
  if(s.notes)v.appendChild(sec('备注',[h('div',{class:'panel'},[h('p',{text:s.notes})])]));
  return v}

/* ---- 部署配置 ---- */
const DCKIND={unified:'统一客户端',native:'原生客户端',other:'其他'};
const DCSCOPE={default:'默认值',profile:'profile',cli:'命令行',yaml:'execution.yaml',robot_config:'机器人配置'};
function dcParams(x){return Object.entries(x.parameters||{}).map(([k,v])=>k+'='+(v==null?'—':v)).join('；')||'—'}
function viewDeployments(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  v.appendChild(h('div',null,[h('h2',{text:'部署配置'}),
    h('p',{style:'font-size:15px;max-width:860px;margin:6px 0 0',text:'RealRecord 是把我们在项目过程中的探索和实验群流程，结构化、数字化、统一记录下来的系统，方便随时查阅。仅作为项目进行过程中内部查阅参考。'}),
    h('p',{class:'sub',style:'max-width:860px',text:'记录真机推理时机器人侧客户端的完整配置：入口、代码版本与文件哈希、协议、控制循环、安全层、夹爪策略、参数与变体。同一个 checkpoint 换了客户端或任一参数，就是另一个系统；每条真机评测都通过 deployment.client.config_id 关联到这里，并注明当次变体（统一客户端的 profile 名，或原生客户端的 execution.yaml 变体名）。训练怎么复现看“训练栈”，真机怎么跑看这一页。'})]));
  const ds=DATA.deployments||[];
  if(!ds.length){v.appendChild(h('div',{class:'empty',text:'还没有部署配置记录。'}));return v}
  const dims=[];
  ds.forEach(d=>Object.keys(d.comparison_dimensions||{}).forEach(k=>{if(!dims.includes(k))dims.push(k)}));
  if(dims.length&&ds.length>1){
    const t=h('table',{class:'t',style:'min-width:720px'});t.appendChild(h('thead',null,[h('tr',null,[h('th',{text:'对比维度'}),...ds.map(d=>h('th',{text:d.name}))])]));
    const rows=dims.map(k=>h('tr',null,[h('td',{class:'k',text:k}),...ds.map(d=>h('td',{text:(d.comparison_dimensions||{})[k]||'—'}))]));
    t.appendChild(h('tbody',null,rows));
    v.appendChild(sec('两个客户端横向对比',[h('div',{class:'panel scroll'},[t]),
      h('p',{class:'sub',style:'margin-top:8px',text:'底层守卫代码有重叠（墙、电流保护），但入口、模型绑定、循环节奏、夹爪门控、速度缩放和确认方式完全不同；比较真机成功率时，客户端本身就是要写明的变量。'})]));
  }
  const t=h('table',{class:'runs'});t.appendChild(h('thead',null,[h('tr',null,['部署配置','类型','机器人','代码版本','配置变体','已知问题','关联评测'].map(x=>h('th',{text:x})))]));
  t.appendChild(h('tbody',null,ds.map(d=>{const ci=d.code_identity||{};return h('tr',{class:'row'},[h('td',{class:'name'},[linkTo(d.id,d.name),pendTag(d)?h('span',{style:'margin-left:6px'},[pendTag(d)]):null,h('span',{class:'cell-sub',text:d.id+(d.status?' · '+d.status:'')})]),h('td',{text:DCKIND[d.kind]||d.kind||'—'}),
    h('td',{text:d.robot||'—'}),h('td',null,[ci.git_hash?h('span',{class:'hash',text:ci.git_hash.slice(0,10)}):'—',ci.git_dirty?' ':null,ci.git_dirty?h('span',{class:'warn',text:'工作区有未提交改动'}):null]),
    h('td',{class:'num',text:(d.variants||[]).length+' 个'}),h('td',{class:'num',text:(d.known_issues||[]).length+' 条'}),h('td',{class:'num',text:(d.used_by_evals||[]).length+' 次'})])})));
  v.appendChild(h('div',{class:'scroll'},[t]));
  v.appendChild(h('div',{class:'panel'},[h('h3',{text:'关联规则'}),
    h('ul',{style:'margin:6px 0 0;padding-left:1.2em;display:flex;flex-direction:column;gap:5px'},[
      h('li',{text:'新的真机评测导入时必须填 deployment.client.config_id（dc-*），并写 config_variant（统一客户端 profile 名 / 原生客户端 yaml 变体名）和 config_sha256（当次配置文件哈希）。'}),
      h('li',{text:'历史上无法确认当次客户端版本时 config_id 留空，页面标“未关联”，不回填假版本——2026-11-17 四条评测就是这种情况，原因写在统一客户端记录的已知问题里。'}),
      h('li',{text:'原生客户端轨迹不记录 execution.yaml 哈希，变体归属只能按文件时间与轨迹内监控值推断；导入器从现在起要求在草稿里补 config_sha256。'})])]));
  return v}
function viewDeployment(id){
  const d=DC[id];if(!d)return viewMissing('找不到部署配置 '+id);
  const v=h('div',{style:'display:flex;flex-direction:column;gap:16px'});
  v.appendChild(crumb('#deploy','全部部署配置'));
  v.appendChild(h('div',null,[h('h2',{text:d.name,style:'font-size:20px'}),h('div',{style:'display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center'},[pendTag(d),h('span',{class:'pill',text:DCKIND[d.kind]||d.kind||'部署配置'}),h('span',{class:'sub num',text:d.id}),delBtn(d.id,'删除这个部署配置')]),
    d.summary?h('p',{class:'sub',style:'max-width:900px',text:d.summary}):null]));
  const ci=d.code_identity||{},e=d.entrypoints||{},pr=d.protocol||{},lp=d.loop||{},gp=d.gripper_policy||{};
  const dims=Object.entries(d.comparison_dimensions||{});
  if(dims.length)v.appendChild(sec('一句话对比要点',[h('div',{class:'panel'},[kvTable(dims)])]));
  v.appendChild(sec('概览',[h('div',{class:'two'},[
    h('div',{class:'panel'},[kvTable([['类型',DCKIND[d.kind]||d.kind||'—'],['状态',d.status||'—'],['机器人',d.robot||'—'],['核对日期',d.captured_at||'—']])]),
    h('div',{class:'panel'},[kvTable([['代码仓库',ci.repo_label||'—'],['分支',ci.branch||'—'],['提交',ci.git_hash?h('span',{class:'hash',text:ci.git_hash}):'未记录'],['工作区',ci.git_dirty==null?'未记录':ci.git_dirty?'核对时有未提交改动':'干净'],['说明',ci.note||'—']])])])]));
  if(e.command||e.dry_run||e.gate)v.appendChild(sec('入口与执行流程',[h('div',{class:'panel'},[kvTable([
    ['怎么启动',e.command?h('span',{class:'hash',text:e.command}):'未记录'],['不发布怎么跑',e.dry_run?h('span',{class:'hash',text:e.dry_run}):'未记录'],['发布前确认',e.gate||'—'],['说明',e.note||'—']])]),
    (d.workflow_steps||[]).length?h('ol',{style:'margin:10px 0 0;padding-left:1.4em;display:flex;flex-direction:column;gap:5px'},d.workflow_steps.map(s=>h('li',{text:s}))):null]));
  v.appendChild(sec('协议与控制循环',[h('div',{class:'two'},[
    h('div',{class:'panel'},[h('h3',{text:'协议'}),kvTable([['线协议',pr.wire||'—'],['action 含义',pr.action_semantics||'—'],['horizon',pr.horizon==null?'—':pr.horizon],['action 维度',pr.action_dim==null?'—':pr.action_dim],['相对动作',pr.relative_handling||'—'],['服务端核对',pr.server_binding||'—']])]),
    h('div',{class:'panel'},[h('h3',{text:'控制循环'}),kvTable([['目标频率',lp.nominal_hz==null?'未设目标（实测写在评测里）':lp.nominal_hz+' Hz'],['重规划',lp.replan_default==null?'—':lp.replan_default+' 步'],['混合',lp.blend_default==null?'无 blend':lp.blend_default+' 步'],['混合形状',lp.blend_shape||'—'],['时间缩放默认',lp.time_scale_default==null?'—':lp.time_scale_default],['请求线程',lp.request_thread==null?'未记录':lp.request_thread?'后台线程请求下一 chunk':'同步请求'],['说明',lp.note||'—']])])])]));
  if(gp.control||gp.clamp||gp.contact_stop)v.appendChild(sec('夹爪策略',[h('div',{class:'panel'},[kvTable([['控制方式',gp.control||'—'],['钳制',gp.clamp||'—'],['限速',gp.rate||'—'],['审核区间',gp.reviewed_bounds||'—'],['接触/电流停',gp.contact_stop||'—'],['说明',gp.note||'—']])])]));
  const dcTable=(heads,rows)=>{
    const headRow=h('tr',null);
    heads.forEach(x=>headRow.appendChild(h('th',{text:x})));
    const tb=h('tbody',null);
    rows.forEach(r=>tb.appendChild(r));
    return h('table',{class:'t',style:'min-width:640px'},[h('thead',null,[headRow]),tb]);
  };
  if((d.safety_layers||[]).length){
    const t=dcTable(['层','机制','触发后'],d.safety_layers.map(x=>h('tr',null,[h('td',{class:'k',text:x.name}),h('td',{text:x.mechanism||'—'}),h('td',{text:x.failure_behavior||'—'})])));
    v.appendChild(sec('安全层',[h('div',{class:'panel scroll'},[t])]));
  }
  if((d.parameters||[]).length){
    const t=dcTable(['参数','值','单位','作用域','说明'],d.parameters.map(x=>h('tr',null,[h('td',{class:'k',text:x.key}),h('td',{class:'n',text:x.value}),h('td',{text:x.unit||'—'}),h('td',{text:DCSCOPE[x.scope]||x.scope||'—'}),h('td',{text:x.note||'—'})])));
    v.appendChild(sec('参数',[h('div',{class:'panel scroll'},[t])]));
  }
  if((d.variants||[]).length){
    const rows=d.variants.map(x=>h('tr',null,[
      h('td',{class:'k'},[h('span',{text:x.name}),x.status?h('span',{class:'cell-sub',text:' · '+x.status}):null]),
      h('td',{text:x.applies_when||'—'}),
      h('td',null,[x.model_id||'—',x.checkpoint_sha256?h('div',{class:'hash',text:x.checkpoint_sha256.slice(0,12)+'…',title:x.checkpoint_sha256}):null]),
      h('td',{text:x.server_label||'—'}),
      h('td',null,[x.protocol?h('span',{class:'pill',text:x.protocol}):null,h('div',{class:'n',text:dcParams(x)})]),
      h('td',{text:x.differs||'—'}),
      h('td',{text:x.evidence||'—'})]));
    const t=dcTable(['变体','适用场景','模型 id','服务（脱敏）','协议 / 参数','差别','证据与状态'],rows);
    v.appendChild(sec('配置变体',[h('div',{class:'panel scroll'},[t])]));
  }
  if((d.files||[]).length){
    const t=dcTable(['文件','作用','sha256'],d.files.map(x=>h('tr',null,[h('td',{class:'hash',text:x.name}),h('td',{text:x.role||'—'}),h('td',null,[x.sha256?h('span',{class:'hash',text:x.sha256}):'—'])])));;
    v.appendChild(sec('关键文件与哈希',[h('div',{class:'panel scroll'},[t])]));
  }
  {
    const content=h('div',{class:'panel scroll'});
    if((d.known_issues||[]).length)content.appendChild(dcTable(['问题','怎么处理','出现在'],d.known_issues.map(x=>h('tr',null,[h('td',{text:x.what}),h('td',{text:x.fix||'没有记录'}),h('td',{text:x.seen_in||'—'})]))));
    else content.appendChild(h('div',{class:'empty',text:'没有记录。'}));
    v.appendChild(sec('已知问题',[content]));
  }
  v.appendChild(sec('关联的真机评测',[h('div',{class:'panel'},[(d.used_by_evals||[]).length?listOf(d.used_by_evals,i=>EVALS[i]?linkTo(i,EVALS[i].task+' · '+EVALS[i].id):document.createTextNode(i)):h('p',{class:'sub',text:'还没有正式评测关联这个部署配置。新评测导入时在 deployment.client.config_id 里填本条 id，并写 config_variant 与 config_sha256。'})])]));
  if(d.notes)v.appendChild(sec('备注 / 使用说明',[h('div',{class:'panel'},[h('p',{text:d.notes})])]));
  return v}

/* ---- 实验组 ---- */
function viewGroups(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  v.appendChild(h('div',null,[h('h2',{text:'实验组'}),h('p',{class:'sub',text:'共用基础配置、只在少数处不同的一组训练（ablation）。基础配置写一次，各次运行只记差异。'})]));
  const gs=DATA.groups||[];
  if(!gs.length){v.appendChild(h('div',{class:'panel'},[h('h3',{text:'这里将放预训练的数据配比实验（ablation）'}),
    h('p',{class:'sub',text:'每个实验组写一次共用的基础配置，各次运行只记差异：数据配比、每个数据源的轮数和降采样、对应的训练记录和评测。'}),
    h('p',{class:'sub',text:'位置已经留好，还没有内容。需要实验矩阵、各运行的配比、过滤规则这几张表，目前只拿到了基础配置的文字描述。'}),
    h('p',{class:'sub',text:'数据清洗那一段的位置也还没定，等要求给出后再决定它放在数据集之前的哪一环、记哪些字段。'})]));return v}
  gs.forEach(g=>v.appendChild(h('div',{class:'panel'},[linkTo(g.id,g.name),h('p',{class:'sub',text:g.question}),h('span',{class:'num',text:g.runs.length+' 次运行'})])));
  return v}
function viewGroup(id){
  const g=XG[id];if(!g)return viewMissing('找不到实验组 '+id);
  const v=h('div',{style:'display:flex;flex-direction:column;gap:16px'});
  v.appendChild(crumb('#groups','全部实验组'));
  const isNew=(g.runs||[]).some(x=>x.run_id&&RUNS[x.run_id]&&RUNS[x.run_id].highlight_new);
  v.appendChild(h('div',isNew?{class:'new-batch-panel'}:null,[h('h2',{text:g.name,style:'font-size:20px'}),h('p',{class:'sub',text:g.question}),h('div',{style:'display:flex;flex-wrap:wrap;gap:8px;align-items:center'},[pendTag(g),isNew?h('span',{class:'pill new-pill',text:'新一批 · 待真机'}):null,h('span',{class:'sub num',text:g.id}),delBtn(g.id,'删除这个实验组')])]));
  if((g.missing||[]).length)v.appendChild(h('div',{class:'banner'},[h('b',{text:'这份记录还缺： '}),...g.missing.map(m=>h('div',{text:'· '+m}))]));
  if(g.notes)v.appendChild(h('div',{class:'panel'},[h('p',{class:'sub',style:'margin:0'},[g.notes])]));
  const b=g.base_config||{};
  const rows=[['初始化',b.init],['可训练',(b.trainable||[]).join('、')],['动作头',b.action_head],['规模',b.scale],['步数',b.max_steps],['保存间隔',b.save_every],['精度',b.precision],['分布式',b.distributed],
    ['优化器',b.optimizer&&Object.keys(b.optimizer).length?Object.entries(b.optimizer).map(([k,x])=>k+'='+x).join('，'):null],['batch',b.batch?Object.entries(b.batch).filter(([,x])=>x!=null).map(([k,x])=>k+'='+x).join('，'):null],
    ['动作表示',b.action_repr],['采样',b.sampling],['图像',b.images],['数据分片',b.shards]].filter(r=>r[1]!=null&&r[1]!=='');
  v.appendChild(sec('所有运行共用的配置',[h('div',{class:'panel'},[kvTable(rows)])]));
  if((g.base_sources||[]).length)v.appendChild(sec('共同数据来源',[h('div',{class:'panel scroll'},[h('table',{class:'t'},[h('thead',null,[h('tr',null,['名称','关联数据集','筛选','说明'].map(x=>h('th',{text:x})))]),
    h('tbody',null,g.base_sources.map(s2=>h('tr',null,[h('td',{text:s2.name}),h('td',null,[...(s2.dataset_ids||[]).map(id=>DS[id]?h('a',{href:hashFor(id),text:id}):h('span',{text:id}))]),h('td',{text:s2.filter||'—'}),h('td',{text:s2.note||''})])))])])]));
  if((g.docs||[]).length)v.appendChild(sec('相关文档',[h('div',{class:'panel'},[h('ul',{style:'margin:0;padding-left:1.2em'},g.docs.map(d=>h('li',null,[d.url?h('a',{href:d.url,target:'_blank',rel:'noreferrer',text:d.label}):d.label])))])]));
  v.appendChild(sec('各次运行',[h('div',{class:'panel scroll'},[h('table',{class:'t'},[h('thead',null,[h('tr',null,['运行','状态','和基础配置的差异','数据配比','理由'].map(x=>h('th',{text:x})))]),
    h('tbody',null,g.runs.map(r=>h('tr',null,[h('td',null,[r.run_id&&RUNS[r.run_id]?linkTo(r.run_id,r.label):document.createTextNode(r.label)]),h('td',{text:r.status||'—'}),h('td',{text:r.differs||'—'}),
      h('td',null,[(r.mix||[]).length?listOf(r.mix,m=>h('span',{class:'num',text:m.source+' '+(m.weight==null?'?':m.weight)+(m.epochs!=null?' · '+m.epochs+' 轮':'')})):h('span',{class:'missing',text:'未记录'})]),h('td',{text:r.rationale||'—'})])))])])]));
  return v}


$('#built').textContent='构建 '+DATA.built+' · '+DATA.commit;
window.addEventListener('hashchange',render);
render();
detectAdmin();

/* ================= 数据配方 ================= */
const BAR_COLORS=['fill','fill minor','fill bad'];
function funnelRow(label,value,max,cls,sub){
  return h('div',{class:'bar'},[h('span',{text:label}),
    h('div',{class:'track',role:'img','aria-label':label+' '+fmtNum(value)},[h('div',{class:cls||'fill',style:'width:'+Math.max(0.5,100*value/max)+'%'})]),
    h('span',{class:'num',text:fmtNum(value)+(sub?' '+sub:''),style:'text-align:right'})])}
function recipeFunnel(c){
  const fr=c.frames,sel=c.selection,sp=c.split;
  const srcN=c.sources.reduce((a,x)=>a+x.episodes,0);
  const rows=[['源 episode',srcN,srcN,'fill','集'],['筛选后',sel.included,srcN,'fill','集（排除 '+sel.excluded.length+'）'],
    ['训练 / 验证',sp.train_ids.length,srcN,'fill','集 / 验证 '+sp.val_ids.length+' 集']];
  const f=[];
  rows.forEach(r=>f.push(funnelRow(...r)));
  if(fr.source_frames_total){
    const m=fr.source_frames_total;
    f.push(h('div',{class:'sub',style:'margin-top:6px',text:'帧（进入配方的 '+fmtNum(sel.included)+' 集）'}));
    f.push(funnelRow('原始帧',fr.source_frames_total,m,'fill',''));
    if(fr.kept_frames_total)f.push(funnelRow('截取后保留',fr.kept_frames_total,m,'fill minor','（'+(100*fr.kept_frames_total/m).toFixed(1)+'%）'));
    if(fr.anchors_train!=null)f.push(funnelRow('训练锚点',fr.anchors_train,m,'fill','（整块 '+fr.horizon+' 步落在保留区内）'));
    if(fr.anchors_val!=null)f.push(funnelRow('验证锚点',fr.anchors_val,m,'fill','')) }
  return h('div',{class:'funnel'},f)}
function idGrid(c){
  const sp=c.split,ex=new Map(c.selection.excluded.map(x=>[x.id,x.reason]));
  const tr=new Set(sp.train_ids),va=new Set(sp.val_ids),vf=new Set(sp.val_failed_ids||[]);
  const all=[...new Set([...sp.train_ids,...sp.val_ids])].sort((a,b)=>a-b);
  const cells=all.map(i=>h('span',{class:vf.has(i)?'vf':va.has(i)?'va':'tr',title:(vf.has(i)?'验证集·失败示教':va.has(i)?'验证集':'训练集')+' #'+i,text:String(i)}));
  return h('div',null,[h('div',{class:'idgrid'},cells),
    h('div',{class:'keys'},[h('span',null,[h('i',{style:'background:var(--accent-soft)'}),'训练 '+tr.size]),h('span',null,[h('i',{style:'border-color:var(--ok)'}),'验证 '+(va.size-vf.size)]),h('span',null,[h('i',{style:'border-color:var(--bad)'}),'验证·失败示教 '+vf.size])]),
    h('p',{class:'sub',style:'margin-top:6px',text:'编号用的是“'+(sp.id_space||'未说明')+'”。'+(sp.id_note||'')})])}
function histogram(vals,unit,fps){
  const W=480,H=150,m={l:40,r:10,t:10,b:26},ns='http://www.w3.org/2000/svg';
  const lo=Math.min(...vals),hi=Math.max(...vals),B=14,bw=(hi-lo)/B||1,bins=Array(B).fill(0);
  vals.forEach(v=>{bins[Math.min(B-1,Math.floor((v-lo)/bw))]++});
  const mx=Math.max(...bins);
  const svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 '+W+' '+H);svg.setAttribute('role','img');svg.setAttribute('aria-label','单集帧数分布，最短 '+lo+'，最长 '+hi);
  const add=(t,at,tx)=>{const e=document.createElementNS(ns,t);for(const k in at)e.setAttribute(k,at[k]);if(tx!=null)e.textContent=tx;svg.appendChild(e)};
  const pw=(W-m.l-m.r)/B;
  bins.forEach((n,i)=>{const hh=(H-m.t-m.b)*n/mx;add('rect',{x:m.l+i*pw+1,y:H-m.b-hh,width:pw-2,height:hh,fill:'var(--accent)',opacity:.85})});
  add('line',{x1:m.l,x2:W-m.r,y1:H-m.b,y2:H-m.b,stroke:'var(--line)'});
  [0,0.5,1].forEach(t=>{const v=lo+(hi-lo)*t;add('text',{x:m.l+(W-m.l-m.r)*t,y:H-8,'text-anchor':t===0?'start':t===1?'end':'middle','font-size':12,fill:'var(--muted)','font-family':'var(--f-mono)'},Math.round(v).toLocaleString('en-US')+(fps?' ('+(v/fps).toFixed(0)+'s)':''))});
  add('text',{x:m.l-6,y:m.t+10,'text-anchor':'end','font-size':12,fill:'var(--muted)','font-family':'var(--f-mono)'},String(mx));
  add('text',{x:m.l-6,y:H-m.b,'text-anchor':'end','font-size':12,fill:'var(--muted)','font-family':'var(--f-mono)'},'0');
  return svg}

function viewRecipe(id){
  const c=RECIPES[id];if(!c)return viewMissing('找不到配方 '+id);
  const v=h('div',{style:'display:flex;flex-direction:column;gap:16px'});
  v.appendChild(h('div',{class:'crumb'},[h('a',{href:'#recipes',text:'← 全部配方'})]));
  v.appendChild(h('div',null,[h('h2',{text:c.name,style:'font-size:20px'}),
    h('div',{style:'display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center'},[tagOf(c)?h('span',{class:'pill tag-sample',text:tagOf(c)}):null,
      h('span',{class:'sub num',text:c.id+' · '+c.task+' · '+c.robot+(c.owner?' · '+c.owner:'')}),delBtn(c.id,'删除这个配方')]),
    c.parent_id?h('p',{class:'sub',style:'margin-top:6px'},['改自 ',RECIPES[c.parent_id]?h('a',{href:hashFor(c.parent_id),text:RECIPES[c.parent_id].name}):c.parent_id,'：'+(c.changes_from_parent||[]).join('；')]):null]));
  const w=[];
  if(c.notes)v.appendChild(h('p',{class:'sub',text:c.notes}));
  if(c.sources.length>1&&c.sources.some(s=>s.weight==null))w.push('有多个数据源但部分没有采样权重。');
  c.sources.forEach(s=>{if(!s.sha256)w.push('数据源 '+s.name+' 没有记哈希，别人无法确认拿到的是同一份数据。')});
  if(w.length)v.appendChild(h('div',{class:'banner'},w.map(x=>h('div',{text:x}))));

  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'从源数据到训练样本'}),h('div',{class:'panel'},[recipeFunnel(c)])]));
  if(c.design){const d=c.design;v.appendChild(h('section',{class:'sec'},[h('h2',{text:'数据池设计'}),h('div',{class:'panel'},[
    d.summary?h('p',{class:'sub',style:'margin-top:0'},[d.summary]):null,
    (d.parameters||[]).length?kvTable(d.parameters.map(x=>[x.key,x.value==null?'—':String(x.value)])):null,
    (d.subsets||[]).length?h('div',{class:'scroll',style:'margin-top:10px'},[h('table',{class:'t'},[h('thead',null,[h('tr',null,['子集','定义','配额小时','实测小时','利用率','说明'].map(x=>h('th',{text:x})))]),
      h('tbody',null,d.subsets.map(x=>h('tr',null,[h('td',{text:x.name}),h('td',{text:x.definition}),h('td',{class:'n',text:x.quota_hours==null?'—':x.quota_hours}),h('td',{class:'n',text:x.actual_hours==null?'—':x.actual_hours}),h('td',{class:'n',text:x.utilisation==null?'—':x.utilisation}),h('td',{text:x.note||''})])))])]):null,
    (d.bullets||[]).length?h('ul',{style:'margin:10px 0 0;padding-left:1.2em'},d.bullets.map(b=>h('li',{text:b}))):null])]));}
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'数据来源'}),h('div',{class:'panel scroll'},[h('table',{class:'t'},[
    h('thead',null,[h('tr',null,['名称','类型','集数','采样权重','格式','哈希','备注'].map(x=>h('th',{text:x})))]),
    h('tbody',null,c.sources.map(s=>h('tr',null,[h('td',{text:s.name}),h('td',{text:s.kind}),h('td',{class:'n',text:fmtNum(s.episodes)}),
      h('td',{class:'n',text:s.weight==null?(c.sources.length>1?'未记录':'单源'):s.weight}),h('td',{text:s.format||'—'}),
      h('td',null,[s.sha256?h('span',{class:'hash',text:s.sha256.slice(0,16)+'…'}):missing('无')]),h('td',{text:s.note||''})])))])])]));
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'筛选'}),h('div',{class:'two'},[
    h('div',{class:'panel'},[kvTable([['规则',c.selection.rule||'未记录'],['进入配方',fmtNum(c.selection.included)+' 集'],
      ['成功示教',c.selection.success_count==null?'未记录':c.selection.success_count],['失败示教',c.selection.failed_count==null?'未记录':c.selection.failed_count]])]),
    h('div',{class:'panel'},[h('h3',{text:'被排除的 episode'}),c.selection.excluded.length?h('table',{class:'t'},[h('thead',null,[h('tr',null,['源编号','原因'].map(x=>h('th',{text:x})))]),
      h('tbody',null,c.selection.excluded.map(x=>h('tr',null,[h('td',{class:'n',text:x.id}),h('td',{text:x.reason})])))]):h('p',{class:'sub',text:'没有排除任何集。'})])])]));
  const fr=c.frames,tm=fr.trim||{},det=tm.detector||{};
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'截取与采样'}),h('div',{class:'two'},[
    h('div',{class:'panel'},[kvTable([['频率',fr.fps+' Hz'],['动作块长度',fr.horizon==null?'未记录':fr.horizon+' 步（'+(fr.horizon/fr.fps).toFixed(2)+' 秒）'],['方式',tm.method||'未记录'],
      ['前留白',tm.pad_before_s==null?'—':tm.pad_before_s+' 秒'],['后留白',tm.pad_after_s==null?'—':tm.pad_after_s+' 秒'],['裁集内部',tm.interior_trim?'是':'否'],
      ...Object.entries(det).filter(([k])=>!k.startsWith('padding')).map(([k,x])=>['检测器 '+k,String(x)]),
      ['保留文件',fr.keep_file?h('span',{class:'hash',text:fr.keep_file+(fr.keep_file_sha256?'  '+fr.keep_file_sha256.slice(0,12)+'…':'')}):'未记录']])]),
    h('div',{class:'chartbox'},[h('h3',{text:'单集帧数分布'}),fr.episode_frames&&fr.episode_frames.values.length?histogram(fr.episode_frames.values,'帧',fr.fps):h('p',{class:'sub',text:'没有记录'})])])]));
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'训练 / 验证划分'}),c.split.no_per_episode_split?h('div',{class:'banner',text:'这个配方没有逐集的训练/验证划分：'+(c.split.id_note||'全部集都用于训练，没有验证集。')}):null,h('div',{class:'panel'},[kvTable([['划分单位',c.split.unit||'未记录'],['种子',c.split.seed==null?'—':c.split.seed],
    ['只用成功示教训练',c.split.train_success_only?'是':'否'],['划分文件',c.split.file?h('span',{class:'hash',text:c.split.file+(c.split.file_sha256?'  '+c.split.file_sha256.slice(0,12)+'…':'')}):'未记录']]),
    h('div',{style:'margin-top:12px'},[idGrid(c)])])]));
  const io=c.io;
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'输入输出定义'}),h('div',{class:'panel'},[kvTable([['状态',io.state||'未记录'],['动作',io.action||'未记录'],
    ['动作语义',io.action_semantics||'—'],['动作参数化',({absolute:'绝对',relative_to_anchor:'相对锚点状态',delta:'相邻差分',other:'其他'})[io.action_param]||io.action_param],
    ['参数化说明',io.action_param_note||'—'],['相机',(io.cameras||[]).join('、')],['图像尺寸',io.image_size?io.image_size.join('×'):'—'],
    ['归一化',io.normalization||missing('未记录')],['任务文本',c.instruction||'—']])])]));
  const used=(c.used_by||[]).map(i=>RUNS[i]).filter(Boolean);
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'用了这个配方的训练'}),used.length?h('div',{class:'panel'},[h('ul',{style:'margin:0;padding-left:1.2em'},used.map(r=>h('li',null,[h('a',{href:hashFor(r.id),text:r.name}),h('span',{class:'sub',text:' · '+KIND[r.kind]+' · '+fmtNum(r.hparams.max_steps)+' 步'})])))]):h('div',{class:'empty',text:'还没有训练引用这个配方。'})]));
  return v}

function viewRecipes(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  v.appendChild(h('div',null,[h('h2',{text:'数据配方'}),h('p',{class:'sub',text:'一个配方说清楚训练数据怎么来：哪些源、筛了什么、怎么截、怎么划分、输入输出怎么定义。训练记录引用配方，同一配方可被多次训练共用。数据本体不进仓库，只记标识和哈希。'})]));
  const rows=DATA.recipes||[];
  if(!rows.length){v.appendChild(h('div',{class:'empty',text:'还没有配方。用 tools/import_tau0_recipe.py 导入。'}));return v}
  const t=h('table',{class:'runs rcs'});
  t.appendChild(h('thead',null,[h('tr',null,['配方','任务 / 本体','数据来源','筛选','划分','帧与锚点','动作参数化','被引用'].map(x=>h('th',{text:x})))]));
  const tb=h('tbody');
  rows.forEach(c=>{const fr=c.frames;
    tb.appendChild(h('tr',{class:'row'},[
      h('td',{class:'name'},[h('a',{href:hashFor(c.id),text:c.name}),h('span',{class:'cell-sub num',text:c.id}),tagOf(c)?h('span',{class:'pill tag-sample',text:tagOf(c),style:'margin-top:4px'}):null]),
      h('td',null,[h('div',{text:c.task}),h('span',{class:'cell-sub',text:c.robot})]),
      h('td',null,c.sources.map(s=>h('div',null,[s.name,h('span',{class:'cell-sub num',text:s.kind+' · '+fmtNum(s.episodes)+' 集'+(c.sources.length>1?' · 权重 '+(s.weight==null?'?':s.weight):'')})]))),
      h('td',null,[h('div',{class:'num',text:fmtNum(c.selection.included)+' / '+fmtNum(c.sources.reduce((a,x)=>a+x.episodes,0))+' 集'}),h('span',{class:'cell-sub',text:'排除 '+c.selection.excluded.length+'；'+(c.selection.rule||'')})]),
      h('td',null,[h('div',{class:'num',text:c.split.train_ids.length+' 训 / '+c.split.val_ids.length+' 验'}),h('span',{class:'cell-sub',text:'seed '+(c.split.seed==null?'—':c.split.seed)+(c.split.val_failed_ids&&c.split.val_failed_ids.length?'；验证含 '+c.split.val_failed_ids.length+' 个失败示教':'')})]),
      h('td',null,[h('div',{class:'num',text:fr.kept_frames_total?fmtNum(fr.kept_frames_total)+' 帧':'—'}),h('span',{class:'cell-sub num',text:fr.anchors_train!=null?'训练锚点 '+fmtNum(fr.anchors_train):''}),h('span',{class:'cell-sub',text:fr.fps+' Hz · 块 '+fr.horizon+' 步'})]),
      h('td',null,[({absolute:'绝对',relative_to_anchor:'相对锚点',delta:'差分',other:'其他'})[c.io.action_param]||c.io.action_param]),
      h('td',null,[(c.used_by||[]).length?h('div',null,(c.used_by||[]).map(i=>h('div',null,[h('a',{href:hashFor(i),text:RUNS[i]?RUNS[i].name:i})]))):h('span',{class:'idle',text:'未被引用'})])]))});
  t.appendChild(tb);v.appendChild(h('div',{class:'scroll'},[t]));return v}

/* ================= 总览：统一介绍 ================= */
function viewIntro(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:18px'});
  const c=a=>(a||[]).length;
  const runsPre=DATA.runs.filter(r=>inGroup(r,'pre')),runsFt=DATA.runs.filter(r=>inGroup(r,'ft'));
  const real=realEvals(),vts=DATA.vendor_tests||[];
  const trials=real.reduce((a,e)=>a+trialStats(e).n,0),labeled=real.reduce((a,e)=>a+trialStats(e).labeled,0);
  const vtTrials=vts.reduce((a,x)=>a+x.trials.length,0),vtPlanned=vts.filter(x=>x.status==='planned').length,vtDone=vts.length-vtPlanned;
  v.appendChild(h('div',null,[h('h2',{text:'RealRecord',style:'font-size:24px'}),
    h('p',{style:'font-size:15px;max-width:760px;margin:6px 0 0',text:'RealRecord 是把我们在项目过程中的探索和实验群流程，结构化、数字化、统一记录下来的系统，方便随时查阅。从数据采集方案、数据集、数据配方，到预训练、微调与后训练，再到真机测评和厂商 API 测试，每一段都有固定字段的记录，记录之间互相链接，可以顺着链接回头查是哪一环发生了变化。'})]));
  const stage=(no,title,href,count,unit,what,fields)=>h('a',{class:'stage',href},[h('div',{class:'sno',text:no}),h('div',{class:'stt',text:title}),h('div',{class:'scnt'},[h('b',{text:String(count)}),h('span',{text:' '+unit})]),h('p',{class:'sdesc',text:what}),h('p',{class:'sfld',text:'记录：'+fields})]);
  v.appendChild(h('section',null,[h('h3',{text:'全流程',style:'margin:0 0 8px'}),h('div',{class:'stages'},[
    stage('①','采集方案','#plans',c(DATA.plans),'个','数据怎么采：遥操作方式、动作与状态记录的是什么、频率、安全机制、客户端版本。','动作含义、采样、客户端提交、和别的方案的区别'),
    stage('②','数据集','#datasets',c(DATA.datasets),'个版本','采到的每一批数据：规模、校验结果、存放位置，每个数据集有一条预览视频。','集数、帧数、动作语义、校验、位置、预览'),
    stage('③','数据配方','#recipes',c(DATA.recipes),'个','训练到底用了什么：用哪些集、怎么筛、怎么截、怎么划分训练和验证、输入输出怎么定义。','筛选、截取、划分、锚点数、归一化'),
    stage('④','预训练','#pretrain',runsPre.length,'次','大规模混合数据上的预训练，以及随机初始化的从头训。','超参、loss 曲线、数据配比、实验组'),
    stage('⑤','微调 / 后训练','#train',runsFt.length,'次','从预训练基座出发，在目标任务数据上训练，或再加额外目标（如 RTC）。','超参、loss 曲线、checkpoint 哈希、训练栈'),
    stage('⑥','部署配置','#deploy',c(DATA.deployments),'套','真机推理时机器人侧客户端的完整配置：统一客户端与 τ₀ 原生客户端逐维度对比，含入口、安全层、夹爪策略、参数与变体。','代码哈希、协议、控制循环、参数、变体、已知问题'),
    stage('⑦','真机测试','#real',real.length,'次评测','我们自己的模型在真机上跑：成功率和三路相机视频，成败由人看视频标注。',trials+' 次试验，其中 '+labeled+' 次已标注'),
    stage('⑧','厂商 API 测试','#vendor',vtDone,'组已测','把各厂商的模型 API 接到同一台真机上，同一批任务和指令，比成功率，附三路视频。',(vtPlanned?vtPlanned+' 家待测，':'')+vtTrials+' 次试验')])]));
 v.appendChild(h('section',null,[h('h3',{text:'几条规则',style:'margin:0 0 8px'}),h('div',{class:'panel'},[h('ul',{style:'margin:0;padding-left:1.2em;display:flex;flex-direction:column;gap:6px'},[
    h('li',{text:'缺的字段在页面上标出来，不留空白，也不用 0 或“无”代替没读到的值。'}),
    h('li',{text:'真机成败只能由看视频的人标注，导入器和程序一律写“未标注”；成功率只统计已标注的试验。'}),
    h('li',{text:'真机评测必须关联部署配置（dc-*）：同一 checkpoint 换客户端或换任一参数就是另一个系统，统一客户端与原生 τ₀ 客户端的完整配置对比见“部署配置”页。'}),
    h('li',{text:'记录由导入器从训练目录、日志、TensorBoard、真机运行目录读出，读不到的写空，类型（微调、后训练、预训练）由人确认。'}),
    h('li',{text:'数据本体和权重不进仓库，只记统计、校验结果、哈希和位置；公开页不显示服务器路径和同学姓名。'}),
    h('li',{text:'每条记录都带来源（读自哪里、什么时候、哪个版本的工具），校验器会拦下引用不存在的记录、超出范围的数值和内部路径。'})])])]));
  v.appendChild(h('section',null,[h('h3',{text:'其它',style:'margin:0 0 8px'}),h('div',{class:'panel'},[h('p',{class:'sub',style:'margin:0'},[
    '训练栈（怎么复现一次训练）、实验组（共用基础配置的 ablation）和',h('a',{href:'#deploy',text:'部署配置'}),'（统一/原生客户端的完整配置对比）是贯穿各段的辅助记录；',h('a',{href:'#all',text:'全部训练'}),'列出所有训练，',h('a',{href:'#compare',text:'对比'}),'沿链逐环比较两次训练。'])])]));
  return v}

/* ================= 三路视频：真机测试与厂商测试共用 ================= */
function camByName(videos){const m={};(videos||[]).forEach(x=>m[x.camera]=x);return m}
function trioRow(trial,label){
  const m=camByName(trial.videos);
  const cell=([k,zh])=>m[k]?h('figure',{style:'margin:0;display:flex;flex-direction:column;gap:3px;min-width:0'},[
      h('video',{controls:true,preload:'none',playsinline:true,muted:true,src:m[k].url,'aria-label':label+' '+zh,style:'width:100%;aspect-ratio:4/3;background:#000;border-radius:4px'}),
      h('figcaption',{style:'font-size:11.5px;color:var(--muted)'},[zh+' ',h('a',{href:m[k].url,target:'_blank',rel:'noreferrer',text:'原文件'}),m[k].note?' · '+m[k].note:''])])
    :h('figure',{style:'margin:0;min-width:0'},[h('div',{class:'vph',text:'缺'+zh+'视频'}),h('figcaption',{style:'font-size:11.5px;color:var(--muted)',text:zh})]);
  return h('div',{class:'trio'},CAMS.map(cell))}
function trialCard(t,evLabel){
  return h('div',{class:'trialcard'},[
    h('div',{style:'display:flex;flex-wrap:wrap;gap:6px 12px;align-items:baseline;margin-bottom:6px'},[
      h('b',{text:'第 '+t.n+' 次'}),h('span',{class:t.result==='success'?'ok':t.result==='unlabeled'?'warn':t.result==='fail'?'bad':'',text:RESULT[t.result]}),
      t.duration_s!=null?h('span',{class:'sub num',text:t.duration_s+' 秒'}):null,t.failure_mode?h('span',{class:'sub',text:'失败方式：'+t.failure_mode}):null,
      t.label_by?h('span',{class:'sub',text:'标注：'+t.label_by}):null]),
    trioRow(t,evLabel+' 第 '+t.n+' 次'),
    (t.curves&&t.curves.length)?h('div',{style:'margin-top:8px;display:flex;flex-direction:column;gap:8px'},t.curves.map(c=>h('figure',{style:'margin:0'},[
      h('img',{src:c.url,alt:'关节曲线（命令 vs 实测）',loading:'lazy',style:'width:100%;max-width:100%;border:1px solid var(--line);border-radius:6px;background:#fff'}),
      h('figcaption',{class:'sub'},[(c.kind||'关节曲线')+'（实线=实测，虚线=命令） · ',h('a',{href:c.url,target:'_blank',rel:'noreferrer',text:'原图'})])]))):null,
    t.note?h('p',{class:'sub',style:'margin:6px 0 0',text:t.note}):null])}

const VSTAT_TXT={planned:'待测',testing:'测试中',done:'已测完'};
/* ================= ⑧ 厂商 API 测试 ================= */
function vtStats(x){
  const c={success:0,fail:0,partial:0,invalid:0,unlabeled:0};x.trials.forEach(t=>c[t.result]++);
  const labeled=x.trials.length-c.unlabeled;
  return {n:x.trials.length,labeled,...c,rate:labeled?c.success/labeled:null,enough:x.trials.length>=(x.min_trials_required||3),
    vids:x.trials.reduce((a,t)=>a+(t.videos||[]).length,0),full:x.trials.filter(t=>(t.videos||[]).length>=3).length}}
function vtRate(s,x){
  if(x.status==='planned')return h('span',{class:'idle',text:'还没测'});
  if(!s.n)return h('span',{class:'idle',text:'0 次'});
  if(!s.labeled)return h('span',{class:'warn num',text:s.n+' 次，成败未标注'});
  return h('span',{class:'num '+(s.enough?'':'warn'),text:s.success+'/'+s.labeled+' 成功（'+Math.round(s.rate*100)+'%）'+(s.enough?'':'，不足 '+(x.min_trials_required||3)+' 次')})}
function viewVendor(){
  const v=h('div',{style:'display:flex;flex-direction:column;gap:14px'});
  const all=DATA.vendor_tests||[];
  v.appendChild(h('div',null,[h('h2',{text:'厂商 API 测试'}),h('p',{class:'sub',text:'把各厂商提供的模型 API 接到同一台真机上，用同样的任务和语言指令测。被测对象是厂商的服务，不是我们训练的权重，所以这里没有训练记录和权重哈希，记的是厂商、模型名、接口版本、调用日期和调用配置。每次试验附头部、左腕、右腕三路视频。成功率只统计已有人标注成败的试验。'})]));
  if(!all.length){
    v.appendChild(h('div',{class:'panel'},[h('h3',{text:'还没有厂商测试记录'}),
      h('p',{class:'sub',text:'每一行将是一组测试：一个厂商、一个模型版本、一个任务、一条语言指令下的若干次试验。'}),
      h('p',{class:'sub',text:'需要的信息：厂商名、模型名或版本号（厂商没给就写“未提供”）、调用日期、任务、发给 API 的语言指令原文、每次试验的三路视频和成败标注，以及成功的判定标准。'}),
      h('p',{class:'sub',text:'记录结构已经定好（schema/vendor_test.schema.json），校验器会检查试验数、三路视频是否齐、有没有写成功判定标准。'})]));
    return v}
  const f=window.__vf||(window.__vf={task:'',vendor:''});
  const tasks=[...new Set(all.map(x=>x.task))],vendors=[...new Set(all.map(x=>x.vendor))];
  const sel=(label,key,opts)=>{const s=h('select',{onchange:e=>{f[key]=e.target.value;renderVendorTable()}},[h('option',{value:'',text:'全部'}),...opts.map(o=>h('option',{value:o,text:o}))]);s.value=f[key];return h('label',null,[label,s])};
  v.appendChild(h('div',{class:'filters'},[sel('任务','task',tasks),sel('厂商','vendor',vendors)]));
  v.appendChild(h('div',{id:'vt-tbl'}));
  setTimeout(renderVendorTable,0);
  return v}
function renderVendorTable(){
  const box=document.getElementById('vt-tbl');if(!box)return;box.textContent='';
  const f=window.__vf||{};
  const planned=(DATA.vendor_tests||[]).filter(x=>x.status==='planned');
  const rows=(DATA.vendor_tests||[]).filter(x=>x.status!=='planned'&&(!f.task||x.task===f.task)&&(!f.vendor||x.vendor===f.vendor)).sort((a,b)=>((a.task||'')+a.vendor).localeCompare((b.task||'')+b.vendor)||(b.date||'').localeCompare(a.date||''));
  if(planned.length){
    box.appendChild(h('div',{class:'panel',style:'margin-bottom:14px'},[h('h3',{text:'待测（'+planned.length+' 家）'}),
      h('p',{class:'sub',text:'这几家已经确定要测，还没有开始。下面的信息等测的时候补：模型名或版本、调用日期、任务、语言指令、每次试验的三路视频和成败。'}),
      h('div',{style:'display:flex;flex-direction:column;gap:8px'},planned.map(x=>h('div',{style:'display:flex;flex-wrap:wrap;gap:6px 14px;align-items:baseline;padding:8px 0;border-top:1px solid var(--line)'},[
        h('b',{text:x.vendor}),h('span',{class:'idle',text:'待测'}),x.model?h('span',{class:'sub',text:'模型 '+x.model}):h('span',{class:'missing',text:'模型名未定'}),
        x.task?h('span',{class:'sub',text:'任务 '+x.task}):h('span',{class:'missing',text:'任务未定'}),
        x.notes?h('span',{class:'sub',text:x.notes}):null,h('a',{href:hashFor(x.id),text:'详情'}),delBtn(x.id,'删除')])))]));
  }
  if(!rows.length){box.appendChild(planned.length?h('div',{class:'empty',text:'还没有测完或在测的记录。'}):h('div',{class:'empty',text:'没有符合条件的测试。'}));return}
  const t=h('table',{class:'runs'});
  t.appendChild(h('thead',null,[h('tr',null,['任务','语言指令','厂商 / 模型','日期','成功率','试验','三路视频',''].map(x=>h('th',{text:x})))]));
  t.appendChild(h('tbody',null,rows.map(x=>{const s=vtStats(x);
    return h('tr',{class:'row'},[h('td',{class:'name',text:x.task}),h('td',null,[h('span',{text:x.instruction}),x.instruction_lang?h('span',{class:'cell-sub',text:x.instruction_lang}):null]),
      h('td',{class:'name'},[h('b',{text:x.vendor}),h('span',{class:'cell-sub',text:x.model+(x.api_version?' · '+x.api_version:'')}),x._pending?h('span',{class:'pill tag-sample',text:'待登记'}):null]),
      h('td',{class:'num',text:x.date}),h('td',null,[vtRate(s,x)]),h('td',{class:'num',text:s.n+' 次'}),
      h('td',null,[s.vids?h('span',{class:'num',text:s.full+'/'+s.n+' 次三路齐'}):h('span',{class:'missing',text:'无'})]),
      h('td',null,[h('a',{href:hashFor(x.id),text:'详情'})])])})));
  box.appendChild(h('div',{class:'scroll'},[t]))}
function viewVtest(id){
  const x=(DATA.vendor_tests||[]).find(y=>y.id===id);if(!x)return viewMissing('找不到厂商测试 '+id);
  const s=vtStats(x),d=x.deployment||{},p=x.protocol||{};
  const v=h('div',{style:'display:flex;flex-direction:column;gap:16px'});
  v.appendChild(h('div',{class:'crumb'},[h('a',{href:'#vendor',text:'← 全部厂商测试'})]));
  if(x.status==='planned')return vtPlanned(v,x);
  v.appendChild(h('div',null,[h('h2',{text:x.vendor+' · '+x.task,style:'font-size:20px'}),h('div',{style:'display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center'},[
    x._pending?h('span',{class:'pill tag-sample',text:'待登记'}):null,h('span',{class:'sub num',text:x.id+' · '+x.date+' · '+x.model}),delBtn(x.id,'删除这条测试')])]));
  const w=[];
  if(!s.enough)w.push('只有 '+s.n+' 次试验，少于要求的 '+(x.min_trials_required||3)+' 次，不能当结论。');
  if(s.unlabeled)w.push(s.unlabeled+' 次试验还没人看视频标注成败。');
  if(!p.success_criterion)w.push('没有写成功的判定标准，标注人没有统一依据。');
  if(x.model==='未提供')w.push('厂商没有给出模型名或版本，之后无法区分是不是同一个模型。');
  if(w.length)v.appendChild(h('div',{class:'banner'},w.map(t=>h('div',{text:t}))));
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'测试设定'}),h('div',{class:'two'},[
    h('div',{class:'panel'},[kvTable([['厂商',x.vendor],['模型',x.model],['接口版本',x.api_version||missing('未记录')],['调用日期',x.date],['任务',x.task],['语言指令',h('span',{class:'mono',text:x.instruction})],['指令语言',x.instruction_lang||'—'],['机器人',x.robot||'—']])]),
    h('div',{class:'panel'},[kvTable([['成功率',vtRate(s,x)],['成功的判定标准',p.success_criterion||missing('未写')],['每次最长',p.max_seconds_per_trial==null?'—':p.max_seconds_per_trial+' 秒'],['协议',(p.name||'—')+(p.version?' '+p.version:'')],
      ['客户端',(d.client||'—')+(d.client_git?' @'+d.client_git.slice(0,8):'')],['调用方式',d.call_mode||'—'],['重规划步',d.replan==null?'—':d.replan],['控制频率',d.control_hz==null?'—':d.control_hz+' Hz'],
      ['往返延迟',d.latency_ms?Object.entries(d.latency_ms).map(([k,y])=>k+' '+y+' ms').join('，'):'—']])])])]));
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'逐次试验（头部 / 左腕 / 右腕）'}),h('div',{style:'display:flex;flex-direction:column;gap:12px'},x.trials.map(t=>trialCard(t,x.vendor)))]));
  if(x.conclusion)v.appendChild(h('section',{class:'sec'},[h('h2',{text:'结论'}),h('div',{class:'panel'},[h('p',{text:x.conclusion})])]));
  if(x.notes)v.appendChild(h('section',{class:'sec'},[h('h2',{text:'备注'}),h('div',{class:'panel'},[h('p',{text:x.notes})])]));
  return v}

function vtPlanned(v,x){
  v.appendChild(h('div',null,[h('h2',{text:x.vendor+' · 待测',style:'font-size:20px'}),h('div',{style:'display:flex;gap:8px;align-items:center'},[x._pending?h('span',{class:'pill tag-sample',text:'待登记'}):null,h('span',{class:'sub num',text:x.id}),delBtn(x.id,'删除这条')])]));
  v.appendChild(h('div',{class:'banner',text:'这一家还没有开始测试，下面没有任何结果。成功率、视频、成败都要等测完后由人补，页面不会预填。'}));
  v.appendChild(h('section',{class:'sec'},[h('h2',{text:'测的时候要记下来'}),h('div',{class:'panel'},[kvTable([
    ['厂商',x.vendor],['模型名或版本',x.model||missing('未定。厂商没给就写“未提供”')],['接口版本',x.api_version||missing('未定')],['任务',x.task||missing('未定')],
    ['语言指令',x.instruction?h('span',{class:'mono',text:x.instruction}):missing('未定，要写发给 API 的原文')],['成功的判定标准',(x.protocol&&x.protocol.success_criterion)||missing('未定，标注前要先写')],
    ['每次试验的视频','头部、左腕、右腕三路，缺哪路都要标出来'],['成败','测完后由看视频的人标注']])])]));
  if(x.notes)v.appendChild(h('section',{class:'sec'},[h('h2',{text:'备注'}),h('div',{class:'panel'},[h('p',{text:x.notes})])]));
  return v}

/* =====================================================================
   reglaj: limite de testare (cfg) + 15 coeficienți PID + axe active
   ===================================================================== */
/* =====================================================================
   LIMITE DE TESTARE (cfg): maxPct / idlePct / limPct / stabGain
   ===================================================================== */
const LMETA = {
  max: {n:'Plafon putere', min:5,  max:100, step:1,   def:40, fmt:v=>v+'%'},
  gain:{n:'Gain stab.',    min:0,  max:1,   step:0.05,def:1,  fmt:v=>(+v).toFixed(2)},
  lim: {n:'Dif. max',      min:10, max:200, step:5,   def:60, fmt:v=>v+'%'},
  idle:{n:'Ralanti zbor',  min:0,  max:30,  step:1,   def:0,  fmt:v=>v+'%'},
};
let lims = {}; Object.keys(LMETA).forEach(k => lims[k] = LMETA[k].def);
let manualCfg = false, manualCfgTimer = null, cfgTimer = null;

function renderLimits(){
  const host = $('limGrid'); if(!host) return;
  host.innerHTML = '';
  Object.keys(LMETA).forEach(k=>{
    const m = LMETA[k];
    const cell = document.createElement('div');
    cell.className = 'lim-cell';
    cell.innerHTML =
      `<div class="lim-h"><span class="lim-n">${m.n}</span><span class="lim-v" id="lv_${k}">${m.fmt(lims[k])}</span></div>` +
      `<input type="range" id="ls_${k}" min="${m.min}" max="${m.max}" step="${m.step}" value="${lims[k]}">`;
    host.appendChild(cell);
    const sl = cell.querySelector('#ls_'+k);
    sl.addEventListener('input', ()=>{
      manualCfg = true;
      clearTimeout(manualCfgTimer);
      manualCfgTimer = setTimeout(()=>{ manualCfg = false; }, 3000);
      lims[k] = parseFloat(sl.value);
      setTxt('lv_'+k, m.fmt(lims[k]));
      updateLimSummary();
      clearTimeout(cfgTimer);
      cfgTimer = setTimeout(sendCfg, 200);
    });
  });
  updateLimSummary();
}
function sendCfg(){
  pub({ cmd:'cfg', max:lims.max, idle:lims.idle, lim:lims.lim, gain:lims.gain });
}
function updateLimSummary(){
  setTxt('limSummary', `max ${lims.max}% · g ${(+lims.gain).toFixed(2)}`);
  setTxt('annLimV', `${lims.max}%·${(+lims.gain).toFixed(1)}`);
}
function syncLimitsFromTelemetry(d){
  const map = { max:'maxPct', idle:'idlePct', lim:'lim', gain:'gain' };
  Object.keys(map).forEach(k=>{
    const tk = map[k];
    if(d[tk] === undefined) return;
    lims[k] = d[tk];
    if(manualCfg) return;
    const sl = $('ls_'+k);
    if(sl && document.activeElement !== sl){
      sl.value = d[tk];
      setTxt('lv_'+k, LMETA[k].fmt(d[tk]));
    }
  });
  updateLimSummary();
}

/* =====================================================================
   REGLAJ — 15 coeficienți
   ===================================================================== */
const PG = {
  angleRP:{title:'Unghi · Roll + Pitch', sub:'buclă externă'},
  angleR: {title:'Unghi · Roll',         sub:'buclă externă'},
  angleP: {title:'Unghi · Pitch',        sub:'buclă externă'},
  rateRP: {title:'Rată · Roll + Pitch',  sub:'buclă internă'},
  rateR:  {title:'Rată · Roll',          sub:'buclă internă'},
  rateP:  {title:'Rată · Pitch',         sub:'buclă internă'},
  rateY:  {title:'Rată · Yaw',           sub:'buclă internă'},
};
const PMETA = {
  aPr:{n:'P',min:0,max:6,   step:0.01,  def:2.0},
  aIr:{n:'I',min:0,max:3,   step:0.01,  def:0.5},
  aDr:{n:'D',min:0,max:0.05,step:0.0005,def:0.007},
  aPp:{n:'P',min:0,max:6,   step:0.01,  def:2.0},
  aIp:{n:'I',min:0,max:3,   step:0.01,  def:0.5},
  aDp:{n:'D',min:0,max:0.05,step:0.0005,def:0.007},
  rPr:{n:'P',min:0,max:2,   step:0.005, def:0.625},
  rIr:{n:'I',min:0,max:6,   step:0.01,  def:2.1},
  rDr:{n:'D',min:0,max:0.05,step:0.0005,def:0.0088},
  rPp:{n:'P',min:0,max:2,   step:0.005, def:0.625},
  rIp:{n:'I',min:0,max:6,   step:0.01,  def:2.1},
  rDp:{n:'D',min:0,max:0.05,step:0.0005,def:0.0088},
  rPy:{n:'P',min:0,max:8,   step:0.05,  def:4.0},
  rIy:{n:'I',min:0,max:6,   step:0.05,  def:3.0},
  rDy:{n:'D',min:0,max:0.05,step:0.0005,def:0.0},
};
const ALL_KEYS = Object.keys(PMETA);
const MIRROR = {aPr:'aPp', aIr:'aIp', aDr:'aDp', rPr:'rPp', rIr:'rIp', rDr:'rDp'};
let vals = {}; ALL_KEYS.forEach(k => vals[k] = PMETA[k].def);
let linkRP = true, tuneTimer = null;

function fmtVal(v, step){ return step >= 0.01 ? (+v).toFixed(2) : (+v).toFixed(4); }
function groupsForRender(){
  if(linkRP) return [
    {g:'angleRP', keys:['aPr','aIr','aDr']},
    {g:'rateRP',  keys:['rPr','rIr','rDr']},
    {g:'rateY',   keys:['rPy','rIy','rDy']},
  ];
  return [
    {g:'angleR', keys:['aPr','aIr','aDr']},
    {g:'angleP', keys:['aPp','aIp','aDp']},
    {g:'rateR',  keys:['rPr','rIr','rDr']},
    {g:'rateP',  keys:['rPp','rIp','rDp']},
    {g:'rateY',  keys:['rPy','rIy','rDy']},
  ];
}
function renderPidCards(){
  const host = $('pidCards'); if(!host) return;
  host.innerHTML = '';
  groupsForRender().forEach(grp=>{
    const meta = PG[grp.g];
    const card = document.createElement('div');
    card.className = 'pidcard';
    card.innerHTML = `<div class="pidcard-h"><span class="pidcard-title">${meta.title}</span><span class="pidcard-sub">${meta.sub}</span></div>`;
    grp.keys.forEach(k=>{
      const m = PMETA[k];
      const row = document.createElement('div');
      row.className = 'pidrow';
      row.innerHTML =
        `<span class="pidrow-l">${m.n}</span>` +
        `<input type="range" id="sl_${k}" min="${m.min}" max="${m.max}" step="${m.step}" value="${vals[k]}">` +
        `<span class="pidrow-v" id="vl_${k}">${fmtVal(vals[k], m.step)}</span>`;
      card.appendChild(row);
      const sl = row.querySelector('#sl_'+k);
      sl.addEventListener('input', ()=> onPidInput(k, parseFloat(sl.value)));
    });
    host.appendChild(card);
  });
}
function onPidInput(k, v){
  markManual();
  vals[k] = v;
  setTxt('vl_'+k, fmtVal(v, PMETA[k].step));
  const payload = { cmd:'tune' }; payload[k] = v;
  if(linkRP && MIRROR[k]){ const mk = MIRROR[k]; vals[mk] = v; payload[mk] = v; }
  clearTimeout(tuneTimer);
  tuneTimer = setTimeout(()=> pub(payload), 120);
  const el = $('tuneLog');
  if(el) el.innerHTML = `<span class="ok">${k} = ${fmtVal(v, PMETA[k].step)}</span>`;
}
function applyAllTune(){
  const payload = { cmd:'tune' };
  ALL_KEYS.forEach(k => payload[k] = vals[k]);
  pub(payload);
  const el = $('tuneLog'); if(el) el.innerHTML = '<span class="ok">Toți cei 15 coeficienți trimiși</span>';
}
function resetTuneDefaults(){
  markManual();
  ALL_KEYS.forEach(k => vals[k] = PMETA[k].def);
  renderPidCards();
  applyAllTune();
  const el = $('tuneLog'); if(el) el.innerHTML = '<span class="ok">Default Comet</span> aplicat';
}
function saveTune(){
  pub({ cmd:'save' });
  const el = $('tuneLog'); if(el) el.innerHTML = '<span class="ok">Salvat în flash</span>';
}
function toggleLink(){
  linkRP = $('linkRP').checked;
  if(linkRP){
    Object.keys(MIRROR).forEach(rk => { vals[MIRROR[rk]] = vals[rk]; });
    pub({ cmd:'tune_link' });
  }
  renderPidCards();
  const el = $('tuneLog');
  if(el) el.textContent = linkRP ? 'Pitch sincronizat cu Roll' : 'Roll și Pitch independente';
}
function syncTuneFromTelemetry(d){
  ALL_KEYS.forEach(k=>{
    if(d[k] === undefined) return;
    vals[k] = d[k];
    if(manualTune) return;
    const sl = $('sl_'+k);
    if(sl && document.activeElement !== sl){
      sl.value = d[k];
      setTxt('vl_'+k, fmtVal(d[k], PMETA[k].step));
    }
  });
}

/* ---------- axe active ---------- */
let axEn = { r:true, p:true, y:true };
function toggleAxisEn(ax){
  axEn[ax] = !axEn[ax];
  pub({ cmd:'axis', r:axEn.r?1:0, p:axEn.p?1:0, y:axEn.y?1:0 });
  syncAxisEn(axEn.r, axEn.p, axEn.y);
}
function syncAxisEn(r, p, y){
  axEn = { r:!!r, p:!!p, y:!!y };
  document.querySelectorAll('.axen').forEach(b=> b.classList.toggle('active', axEn[b.dataset.ax]));
}

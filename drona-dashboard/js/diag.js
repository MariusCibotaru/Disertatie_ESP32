/* =====================================================================
   diag: recorder CSV, readouts, grafice live
   ===================================================================== */
/* =====================================================================
   DIAGNOSTIC
   ===================================================================== */
const REC_MAX = 30000, LIVE_N = 320;
let recBuf = [], recording = false, diagAxis = 'pitch', benchOn = false;
const liveRing = [];
let chartDirty = false;

function handleDebug(d){
  if(d.cR !== undefined) rollV  = d.cR;
  if(d.cP !== undefined) pitchV = d.cP;
  updateAttitude();
  if(Array.isArray(d.us)) updateMotors(d.us);

  const pct = (Array.isArray(d.us) ? d.us : [1000,1000,1000,1000]).map(motorPct);
  const s = {
    t:d.t, rxt:Date.now(),
    cR:d.cR, cP:d.cP, aR:d.aR, aP:d.aP,
    gR:d.gR, gP:d.gP, gY:d.gY,
    vR:d.vR, vP:d.vP,
    dRr:d.dRr, dRp:d.dRp, dRy:d.dRy,
    oR:d.oR, oP:d.oP, oY:d.oY,
    Pp:d.Pp, Ip:d.Ip, Dp:d.Dp,
    cmdR:fly.roll, cmdP:fly.pitch,
    base:d.base, armed:d.armed, fly:d.fly,
    us:Array.isArray(d.us) ? d.us.slice(0,4) : [0,0,0,0],
    pct,
  };
  liveRing.push(s);
  if(liveRing.length > LIVE_N) liveRing.shift();
  if(recording){
    recBuf.push(s);
    if(recBuf.length > REC_MAX) recBuf.shift();
    updateRecStat();
  }
  if(s.base !== undefined){ setTxt('baseDisp', s.base + '%'); setTxt('annBaseV', s.base + '%'); }
  if(s.vR !== undefined) setTxt('vibRDisp', fOr(s.vR,1));
  if(s.vP !== undefined) setTxt('vibPDisp', fOr(s.vP,1));
  if(d.armed !== undefined && d.armed !== isArmed){ isArmed = d.armed; updateControls(); }
  if(d.fly !== undefined && d.fly !== isFlyMode){ isFlyMode = d.fly; updateRail(); }
  updateDiagReadouts(s);
  chartDirty = true;
}
function updateDiagReadouts(s){
  const isP = diagAxis === 'pitch';
  setTxt('drAng',  fOr(isP ? s.cP   : s.cR,  1, '°'));
  setTxt('drCmd',  fOr(isP ? s.cmdP : s.cmdR,1, '°'));
  setTxt('drRate', fOr(isP ? s.gP   : s.gR,  0, '°/s'));
  setTxt('drDes',  fOr(isP ? s.dRp  : s.dRr, 0));
  setTxt('drOut',  fOr(isP ? s.oP   : s.oR,  0));
  setTxt('drP', fOr(s.Pp,1));
  setTxt('drI', fOr(s.Ip,1));
  setTxt('drD', fOr(s.Dp,1));
}
function setDiagAxis(ax){
  diagAxis = ax;
  document.querySelectorAll('.axch').forEach(b=> b.classList.toggle('active', b.dataset.ax===ax));
  chartDirty = true;
}
function toggleRec(){
  recording = !recording;
  const b = $('recBtn');
  if(recording){ b.textContent = '⏸ STOP'; b.classList.remove('ok'); b.classList.add('bad'); }
  else { b.textContent = '● REC'; b.classList.remove('bad'); b.classList.add('ok'); }
  updateRecStat();
}
function clearRec(){ recBuf = []; updateRecStat(); }
function updateRecStat(){
  const n = recBuf.length;
  const dur = n ? (recBuf[n-1].rxt - recBuf[0].rxt)/1000 : 0;
  setTxt('recStat', n + ' probe · ' + dur.toFixed(1) + 's' + (recording ? ' ●' : ''));
}
function fx(v){ return (v===undefined||v===null||isNaN(v)) ? '' : (+v).toFixed(4); }
function downloadCSV(){
  if(!recBuf.length){ log('Nimic de descărcat — pornește REC întâi.'); return; }
  const head = [
    't_ms_esp','rx_ms_browser','cmdRoll_deg','cmdPitch_deg',
    'compRoll_deg','compPitch_deg','accRoll_deg','accPitch_deg',
    'gyroRoll_dps','gyroPitch_dps','gyroYaw_dps','vibRoll','vibPitch',
    'desRateRoll','desRatePitch','desRateYaw','outRoll','outPitch','outYaw',
    'P_pitch','I_pitch','D_pitch','base_pct','armed','flyMode',
    'us_FL','us_FR','us_RL','us_RR','pct_FL','pct_FR','pct_RL','pct_RR',
  ];
  const lines = [head.join(',')];
  for(const s of recBuf){
    lines.push([
      s.t, s.rxt, fx(s.cmdR), fx(s.cmdP),
      fx(s.cR), fx(s.cP), fx(s.aR), fx(s.aP),
      fx(s.gR), fx(s.gP), fx(s.gY), fx(s.vR), fx(s.vP),
      fx(s.dRr), fx(s.dRp), fx(s.dRy), fx(s.oR), fx(s.oP), fx(s.oY),
      fx(s.Pp), fx(s.Ip), fx(s.Dp),
      (s.base !== undefined ? s.base : ''), s.armed?1:0, s.fly?1:0,
      s.us[0], s.us[1], s.us[2], s.us[3],
      s.pct[0], s.pct[1], s.pct[2], s.pct[3],
    ].join(','));
  }
  const blob = new Blob([lines.join('\n')], {type:'text/csv'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const ts = new Date().toISOString().replace(/[:.]/g,'-').slice(0,19);
  a.href = url; a.download = 'drona-log-' + ts + '.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 1000);
  log('CSV: ' + recBuf.length + ' probe');
}
function toggleBench(){
  benchOn = !benchOn;
  pub({ cmd:'bench', on: benchOn ? 1 : 0 });
  syncBench(benchOn);
}
function syncBench(on){
  benchOn = on;
  const bb = $('benchBtn');
  if(bb){ bb.textContent = 'Bench: ' + (on ? 'ON' : 'OFF'); bb.classList.toggle('active', on); }
}

/* ---- charts ---- */
function fitCanvas(c){
  const r = c.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(r.width*dpr)), H = Math.max(1, Math.round(r.height*dpr));
  if(c.width !== W || c.height !== H){ c.width = W; c.height = H; }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr,0,0,dpr,0,0);
  return { ctx, w:r.width, h:r.height };
}
function niceMax(v){
  if(v<=0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v/p;
  return ((n<=1)?1:(n<=2)?2:(n<=5)?5:10)*p;
}
function niceLabel(v){ return v>=10 ? v.toFixed(0) : v.toFixed(1); }
function drawChart(canvasId, series){
  const c = $(canvasId); if(!c) return;
  const { ctx, w, h } = fitCanvas(c);
  ctx.clearRect(0,0,w,h);
  const padL=4, padR=4, padT=16, padB=6;
  const plotW = w-padL-padR, plotH = h-padT-padB;
  const data = liveRing, n = data.length;

  ctx.strokeStyle = 'rgba(255,255,255,.05)'; ctx.lineWidth = 1;
  for(let i=0;i<=4;i++){
    const y = padT + plotH*i/4;
    ctx.beginPath(); ctx.moveTo(padL,y); ctx.lineTo(w-padR,y); ctx.stroke();
  }
  const groups = {};
  series.forEach(s=> groups[s.group] = 1e-6);
  for(const dd of data) for(const s of series){
    const v = Math.abs(s.get(dd)); if(!isNaN(v) && isFinite(v)) groups[s.group] = Math.max(groups[s.group], v);
  }
  Object.keys(groups).forEach(g=> groups[g] = niceMax(groups[g]));

  const zy = padT + plotH/2;
  ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(padL,zy); ctx.lineTo(w-padR,zy); ctx.stroke();

  if(n >= 2){
    for(const s of series){
      const sc = groups[s.group];
      ctx.strokeStyle = s.color; ctx.lineWidth = s.w || 1.6;
      ctx.beginPath();
      let started = false;
      for(let i=0;i<n;i++){
        const x = padL + plotW*i/(LIVE_N-1);
        let v = s.get(data[i]); if(v===undefined || isNaN(v) || !isFinite(v)) v = 0;
        const y = zy - (v/sc)*(plotH/2);
        if(!started){ ctx.moveTo(x,y); started=true; } else ctx.lineTo(x,y);
      }
      ctx.stroke();
    }
  }
  ctx.font = '10px JetBrains Mono, monospace';
  ctx.textBaseline = 'middle';
  let lx = padL + 2;
  for(const s of series){
    ctx.fillStyle = s.color;
    ctx.fillRect(lx, padT-9, 12, 3);
    ctx.fillStyle = 'rgba(230,236,245,.85)';
    const txt = s.label + ' ±' + niceLabel(groups[s.group]);
    ctx.fillText(txt, lx+16, padT-7);
    lx += 16 + ctx.measureText(txt).width + 14;
  }
}
function renderCharts(){
  const ax = diagAxis;
  drawChart('chartAngle', [
    { label:'comandă°', color:'#b48cff', group:'a', w:1.4, get:d=> ax==='pitch'? d.cmdP : d.cmdR },
    { label:'estimat°', color:'#2fbf71', group:'a', w:1.9, get:d=> ax==='pitch'? d.cP   : d.cR },
  ]);
  drawChart('chartRate', [
    { label:'dorită', color:'#b48cff', group:'r',      get:d=> ax==='pitch'? d.dRp : d.dRr },
    { label:'gyro',   color:'#f5b942', group:'r',      get:d=> ax==='pitch'? d.gP  : d.gR },
    { label:'ieșire', color:'#e6ecf5', group:'r', w:2, get:d=> ax==='pitch'? d.oP  : d.oR },
  ]);
  drawChart('chartVib', [
    { label:'vibRoll',  color:'#fb923c', group:'v', get:d=> d.vR },
    { label:'vibPitch', color:'#c084fc', group:'v', get:d=> d.vP },
  ]);
  drawChart('chartMot', [
    { label:'FL%', color:'#22d3ee', group:'m', get:d=> d.pct ? d.pct[0] : 0 },
    { label:'FR%', color:'#4ade80', group:'m', get:d=> d.pct ? d.pct[1] : 0 },
    { label:'RL%', color:'#facc15', group:'m', get:d=> d.pct ? d.pct[2] : 0 },
    { label:'RR%', color:'#f87171', group:'m', get:d=> d.pct ? d.pct[3] : 0 },
  ]);
}
function diagVisible(){ const t = $('tab-diag'); return t && !t.classList.contains('hidden'); }
function diagLoop(){
  if(chartDirty && diagVisible()){ chartDirty = false; renderCharts(); }
  requestAnimationFrame(diagLoop);
}

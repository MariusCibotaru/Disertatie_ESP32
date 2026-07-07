/* =====================================================================
   control: fly (bază/pitch/roll/yaw), D-pad, tastatură, slidere gaz
   ===================================================================== */
const STEP = 15, THR_STEP = 2, RAMP_RATE = 12, RAMP_TICK = 40;
const BASE_MAX = 50;
let fly = { base:0, pitch:0, roll:0, yaw:0 };
const rampTimers = {};

/* режим теста UI: ползунок/кнопки работают без ARM и без брокера,
   MQTT просто не шлётся */
let uiTest = false;
let lastSentBase = -1;

function toggleUiTest(on){
  uiTest = (on !== undefined) ? !!on : !uiTest;
  const body = $('ctrlBody');
  if(body) body.classList.toggle('ctrl-disabled', !uiTest && !isArmed);
  const btn = $('uiTestBtn');
  if(btn) btn.classList.toggle('act', uiTest);
}

/* ---------- отрисовка слайдеров ---------- */
/* вертикальный (desktop): fill снизу + кружок. thumbR=16 (32px кружок) */
function updateVSlider(v){
  const pct = Math.max(0, Math.min(100, (v / BASE_MAX) * 100));
  const lbl = $('vsliderPct'), fill = $('vsliderFill'), thumb = $('vslThumb');
  if(lbl) lbl.textContent = Math.round(v) + '%';
  if(fill) fill.style.height = pct + '%';
  if(thumb){
    const thumbR = 16;
    thumb.style.bottom = `calc(${pct}% + ${thumbR - (pct/100)*2*thumbR}px)`;
  }
}
/* горизонтальный (mobile): fill + кружок. thumbR=13 (26px кружок) */
function updateHSlider(v){
  const pct = Math.max(0, Math.min(100, (v / BASE_MAX) * 100));
  const fill = $('hslFill'), thumb = $('hslThumb');
  if(fill) fill.style.width = pct + '%';
  if(thumb){
    const thumbR = 13;
    thumb.style.left = `calc(${pct}% + ${thumbR - (pct/100)*2*thumbR}px)`;
  }
}

/* ---------- pointer-драг: общий инициализатор для обоих слайдеров ----------
   vertical=false: значение по X (слева направо)
   vertical=true : значение по Y (снизу вверх)
   Тянуть можно из ЛЮБОЙ точки зоны; мышь и тач — одинаково (pointer events). */
function initSliderTouch(wrapId, vertical){
  const wrap = $(wrapId);
  if(!wrap) return;
  let dragging = false;

  const valFrom = (e)=>{
    const r = wrap.getBoundingClientRect();
    const pct = vertical
      ? Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))
      : Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    return pct * BASE_MAX;
  };
  const apply = (e)=>{
    if(!isArmed && !uiTest) return;
    setBase(valFrom(e));
  };

  wrap.addEventListener('pointerdown', e=>{
    if(!isArmed && !uiTest) return;
    dragging = true;
    wrap.setPointerCapture(e.pointerId);   // драг не срывается при выходе за зону
    apply(e);
    e.preventDefault();
  });
  wrap.addEventListener('pointermove', e=>{ if(dragging) apply(e); });
  const stop = ()=>{ dragging = false; };
  wrap.addEventListener('pointerup', stop);
  wrap.addEventListener('pointercancel', stop);
}

function initSliders(){
  initSliderTouch('vslWrap', true);   // desktop, вертикальный
  initSliderTouch('hslWrap', false);  // mobile, горизонтальный
  updateVSlider(0);
  updateHSlider(0);
}

/* ---------- CONTROL (fly) ---------- */
function sendFly(){
  if(uiTest && !isArmed) return;              // тест UI: не шлём в MQTT
  try{
    pub({ cmd:'fly', base:Math.round(fly.base), pitch:fly.pitch, roll:fly.roll, yaw:fly.yaw });
  }catch(e){ /* брокер не подключен — молча игнорим */ }
}

function setBase(v){
  v = Math.max(0, Math.min(BASE_MAX, Number(v)));   // float — плавный UI
  fly.base = v;
  const shown = Math.round(v);
  setTxt('mobThrottleVal', shown + '%');
  setTxt('baseVal', shown + '%');
  updateVSlider(v);
  updateHSlider(v);
  // MQTT — только когда целое значение реально сменилось (без спама)
  if(shown !== lastSentBase){
    lastSentBase = shown;
    sendFly();
  }
}

function flyCenter(){ fly.pitch = fly.roll = fly.yaw = 0; sendFly(); }

/* force=true (экстренный): stop уходит в MQTT ВСЕГДА, даже в Test UI */
function flyStop(force){
  Object.keys(rampTimers).forEach(a=>{ clearInterval(rampTimers[a]); delete rampTimers[a]; });
  fly = { base:0, pitch:0, roll:0, yaw:0 };
  lastSentBase = 0;
  setTxt('mobThrottleVal', '0%');
  setTxt('baseVal', '0%');
  updateVSlider(0);
  updateHSlider(0);
  if(force || !(uiTest && !isArmed)){
    try{ pub({ cmd:'stop' }); }catch(e){}
  }
}

/* экстренный стоп: шапка + пробел + центр dpad-ов */
function emergencyStop(){
  flyStop(true);
  const b = $('btnStopNav');
  if(b){ b.classList.add('flash'); setTimeout(()=>b.classList.remove('flash'), 600); }
}

function dirPress(b){
  if(!isArmed && !uiTest) return;
  const axis = b.dataset.axis, dir = Number(b.dataset.val);
  b.classList.add('act');
  if(rampTimers[axis]) clearInterval(rampTimers[axis]);
  const inc0 = RAMP_RATE * (RAMP_TICK/1000) * dir;
  fly[axis] = Math.max(-STEP, Math.min(STEP, fly[axis] + inc0));
  sendFly();
  rampTimers[axis] = setInterval(()=>{
    const inc = RAMP_RATE * (RAMP_TICK/1000) * dir;
    fly[axis] = Math.max(-STEP, Math.min(STEP, fly[axis] + inc));
    sendFly();
  }, RAMP_TICK);
}
function dirRelease(b){
  const axis = b.dataset.axis;
  b.classList.remove('act');
  if(rampTimers[axis]){ clearInterval(rampTimers[axis]); delete rampTimers[axis]; }
  fly[axis] = 0;
  sendFly();
}
function initDirPad(){
  document.querySelectorAll('.dir[data-axis]').forEach(b=>{
    const press = e => { e.preventDefault(); dirPress(b); };
    const release = e => { e.preventDefault(); dirRelease(b); };
    b.addEventListener('mousedown', press);
    b.addEventListener('mouseup', release);
    b.addEventListener('mouseleave', release);
    b.addEventListener('touchstart', press, {passive:false});
    b.addEventListener('touchend', release, {passive:false});
  });
}

/* ---------- tastatura ---------- */
const KEY_DIR = {
  KeyW:['pitch',1],  KeyS:['pitch',-1],
  KeyA:['roll',-1],  KeyD:['roll',1],
  KeyQ:['yaw',-1],   KeyE:['yaw',1],
};

const heldBtn = {};
function btnFor(axis, val){ return document.querySelector(`.ctrl-grid .dir[data-axis="${axis}"][data-val="${val}"]`); }
function initKeyboard(){
  window.addEventListener('keydown', e=>{
    if(e.target.id === 'broker') return;

    /* ПРОБЕЛ = экстренный STOP. Работает с любой вкладки, всегда. */
    if(e.code === 'Space'){
      e.preventDefault();          // чтобы не скроллил страницу и не «кликал» фокусную кнопку
      if(e.repeat) return;
      emergencyStop();
      return;
    }

    if(!controlActive()) return;
    if(e.code === 'ArrowUp' || e.code === 'ArrowDown'){
      e.preventDefault();
      if(!isArmed && !uiTest) return;
      setBase(fly.base + (e.code==='ArrowUp' ? THR_STEP : -THR_STEP));
      return;
    }
    const d = KEY_DIR[e.code];
    if(d){
      e.preventDefault();
      if(e.repeat || (!isArmed && !uiTest)) return;
      const b = btnFor(d[0], d[1]);
      if(b){ heldBtn[e.code] = b; dirPress(b); }
    }
  });
  window.addEventListener('keyup', e=>{
    const d = KEY_DIR[e.code];
    if(d){
      const b = heldBtn[e.code] || btnFor(d[0], d[1]);
      if(b) dirRelease(b);
      delete heldBtn[e.code];
    }
  });
  window.addEventListener('blur', ()=>{
    Object.keys(heldBtn).forEach(k=>{ dirRelease(heldBtn[k]); delete heldBtn[k]; });
  });
}

/* ---------- failsafe: heartbeat + sync ---------- */
/* подтверждаем прошивке, что пульт жив (иначе через 1.2с она уйдёт в failsafe) */
setInterval(()=>{
  if(isArmed && !uiTest){
    if(client && client.connected){
      client.publish('drona/comenzi/control', '{"cmd":"hb"}');  // без log-спама
    }
  }
}, 400);

/* при failsafe прошивка сама снижает базу — зеркалим её в UI,
   чтобы после восстановления связи не было рывка газа */
function syncBaseFromTelemetry(b){
  if(b === undefined || b === null) return;
  fly.base = b;
  lastSentBase = Math.round(b);
  setTxt('mobThrottleVal', Math.round(b) + '%');
  setTxt('baseVal', Math.round(b) + '%');
  updateVSlider(b);
  updateHSlider(b);
}
/* =====================================================================
   core: stare globală, helpers, MQTT, tab-uri, annunciator rail
   ===================================================================== */
const $ = id => document.getElementById(id);
let client = null;
let rollV = 0, pitchV = 0, yawV = 0;
let isArmed = false, isCalibrated = false, isIMUCalibrated = false;
let isFlyMode = false, droneOnline = false;
let isFailsafe = false;


let manualTune = false, manualTuneTimer = null;
function markManual(){
  manualTune = true;
  clearTimeout(manualTuneTimer);
  manualTuneTimer = setTimeout(()=>{ manualTune = false; }, 3000);
}

function setTxt(id, v){ const e = $(id); if(e) e.textContent = v; }
function nz(v){ return (v===undefined||v===null||isNaN(v)) ? null : v; }
function fOr(v,dig,suf){ v=nz(v); return v===null ? '--' : v.toFixed(dig)+(suf||''); }


/* ---------- annunciator rail ---------- */
function setAnn(id, cls, val){
  const a = $(id); if(!a) return;
  a.className = 'ann' + (cls ? ' '+cls : '');
  const v = $(id+'V'); if(v) v.textContent = val;
}
function updateRail(){
  const link = client && client.connected;
  setAnn('annLink',  link ? 'on' : 'err', link ? 'OK' : 'FĂRĂ');
  setAnn('annDrone', droneOnline ? 'on' : 'err', droneOnline ? 'ONLINE' : 'OFFLINE');
  const hl = $('hstLink'), hd = $('hstDrone');
  if(hl) hl.className = 'hstat ' + (link ? 'on' : 'err');
  if(hd) hd.className = 'hstat ' + (droneOnline ? 'on' : 'err');
  setAnn('annImu',   isIMUCalibrated ? 'on' : 'err', isIMUCalibrated ? 'CAL' : 'NECAL');
  setAnn('annEsc',   isCalibrated ? 'on' : 'err', isCalibrated ? 'CAL' : 'NECAL');
  setAnn('annArm',   isArmed ? 'hot' : '', isArmed ? 'ARMAT' : 'SIGUR');
  if(isFailsafe) setAnn('annMode', 'hot', 'FAILSAFE');
  else setAnn('annMode', isFlyMode ? 'warn' : '', isFlyMode ? 'ZBOR' : (isArmed ? 'TEST' : '—'));
}

/* ---------- retea dronei ---------- */
let droneSsid = '', droneBroker = '';
function syncNet(ssid, broker){
  if(ssid   !== undefined) droneSsid   = ssid   || '';
  if(broker !== undefined) droneBroker = broker || '';
  const el = $('netName');
  if(el) el.textContent = droneSsid ? droneSsid : '—';
  const box = $('hstNet');
  if(box){
    box.className = 'hstat ' + (droneSsid ? 'on' : 'err');
    box.title = droneBroker ? ('Rețea dronă: ' + droneSsid + '  •  broker ' + droneBroker) : 'Rețea WiFi dronă';
  }
}

function onNetSelect(){
  const sel = $('netSel'); if(!sel) return;
  if(sel.value === '__custom'){ $('broker').focus(); $('broker').select(); }
  else { $('broker').value = sel.value; }
}

/* ---------- stare ---------- */
function updateControls(){
  const canArm = isCalibrated && isIMUCalibrated;
  $('btnArm').disabled = !canArm;
  const armBtn = $('btnArmNav');
  armBtn.disabled = !canArm;
  armBtn.classList.toggle('armed', isArmed);
  setTxt('armNavLbl', isArmed ? 'ARMED' : 'ARM');

  const asl = $('armStateLabel');
  if(asl){ asl.textContent = isArmed ? 'armat' : 'dezarmat'; asl.className = 'pill ' + (isArmed ? 'on' : 'off'); }

  let hint;
  if(!isCalibrated && !isIMUCalibrated) hint = "Calibrează ESC și IMU înainte de ARM.";
  else if(!isCalibrated) hint = "Calibrează ESC înainte de ARM.";
  else if(!isIMUCalibrated) hint = "Calibrează IMU înainte de ARM.";
  else hint = "Calibrat. Poți arma.";
  setTxt('armHint', hint);

  $('throttle').disabled = !isArmed;
  document.querySelectorAll('.tgt').forEach(b => b.disabled = !isArmed);
  $('ctrlLock').style.display = isArmed ? 'none' : 'block';
  $('ctrlBody').classList.toggle('ctrl-disabled', !isArmed);
  updateRail();
}

function updateFlags(d){
    if(d.fs !== undefined){
    const was = isFailsafe;
    isFailsafe = d.fs;
    if(isFailsafe && d.base !== undefined) syncBaseFromTelemetry(d.base);
    if(was !== isFailsafe) updateRail();
  }
  if(d.armed  !== undefined) isArmed = d.armed;
  if(d.fly    !== undefined) isFlyMode = d.fly;
  if(d.escCal !== undefined) syncEscStatus(d.escCal);
  if(d.imuCal !== undefined) syncIMUStatus(d.imuCal);
  if(d.calMode){
    const c = $('calStatus');
    if(c){ c.textContent = "calibrare…"; c.className = "pill"; }
  }
  if(d.base !== undefined){ setTxt('baseDisp', d.base + '%'); setTxt('annBaseV', d.base + '%'); }
  updateControls();
}

/* ---------- conexiune ---------- */
function log(msg){
  const l = $('log'); if(!l) return;
  l.textContent += new Date().toLocaleTimeString() + "  " + msg + "\n";
  l.scrollTop = l.scrollHeight;
}
function setStatus(c){
  setTxt('btnConnect', c ? 'Deconectează' : 'Conectează');
  updateRail();
}
function toggleConfig(){
  $('config').classList.toggle('hidden');
  $('btnConfig').classList.toggle('active', !$('config').classList.contains('hidden'));
}
function toggleConnect(){
  if(client && client.connected){ client.end(true); return; }
  const url = $('broker').value.trim();
  log("Conectare la " + url + " …");
  client = mqtt.connect(url, { clientId: "dashboard-" + Math.random().toString(16).slice(2,8) });
  client.on('connect', () => {
    setStatus(true); log("Conectat la broker.");
    client.subscribe('drona/telemetrie/#');
    client.subscribe('drona/status');
  });
  client.on('message', (topic, payload) => {
    const text = payload.toString();
    if(topic === 'drona/status'){
      droneOnline = (text === 'online');
      updateRail();
      return;
    }
    let d; try{ d = JSON.parse(text); }catch(e){ return; }

    if(topic === 'drona/telemetrie/imu'){
      if(d.compR !== undefined) rollV  = d.compR;
      if(d.compP !== undefined) pitchV = d.compP;
      if(d.yRate !== undefined) integrateYaw(d.yRate);
      updateAttitude();
    }
    else if(topic === 'drona/telemetrie/motoare'){
      if(Array.isArray(d.m)) updateMotors(d.m);
      updateFlags(d);
    }
    else if(topic === 'drona/telemetrie/tune'){
      syncTuneFromTelemetry(d);
      syncLimitsFromTelemetry(d);
      syncNet(d.ssid, d.broker);                    // <-- добавить
      if(d.bench !== undefined) syncBench(!!d.bench);
      if(d.enR   !== undefined) syncAxisEn(d.enR, d.enP, d.enY);
      updateFlags(d);
    }
    else if(topic === 'drona/telemetrie/debug'){
      handleDebug(d);
    }
  });
  client.on('error', e => log("Eroare: " + e.message));
  client.on('close', () => {
    setStatus(false);
    droneOnline = false; isArmed = false;
    updateControls();
    log("Deconectat.");
  });
}
function pub(obj){
  if(!client || !client.connected){ log("Nu ești conectat la broker."); return; }
  const msg = JSON.stringify(obj);
  client.publish('drona/comenzi/control', msg);
  log("→ " + msg);
}
function cmd(c){ pub({ cmd:c }); }

/* ---------- tab-uri (header + bottom nav) ---------- */
function showTab(name){
  document.querySelectorAll('.tab,.bnav-btn').forEach(b=> b.classList.toggle('active', b.dataset.tab===name));
  document.querySelectorAll('.panel').forEach(p=> p.classList.add('hidden'));
  const panel = $('tab-'+name);
  if(panel) panel.classList.remove('hidden');
  if(name === 'diag') chartDirty = true;
}
function initTabs(){
  document.querySelectorAll('.tab,.bnav-btn').forEach(b=>{
    b.addEventListener('click', ()=> showTab(b.dataset.tab));
  });
}
function controlActive(){ return !$('tab-control').classList.contains('hidden'); }

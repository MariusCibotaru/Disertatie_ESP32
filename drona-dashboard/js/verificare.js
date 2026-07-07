/* =====================================================================
   verificare: calibrare IMU/ESC, armare, test motoare
   ===================================================================== */
let selectedIdx = [];

/* ---------- calibrari ---------- */
function calibrateIMU(){
  if(!client || !client.connected){ log("Nu ești conectat la broker."); return; }
  log("Calibrare IMU — ține drona perfect staționară ~3s");
  const el = $('imuStatus');
  if(el){ el.textContent = "calibrare…"; el.className = "pill"; }
  pub({ cmd:'imu_cal' });
}
function resetIMU(){
  if(!client || !client.connected){ log("Nu ești conectat la broker."); return; }
  if(confirm("Resetezi calibrarea IMU? Va trebui refăcută.")){
    pub({ cmd:'imu_reset' });
    syncIMUStatus(false);
  }
}
function syncIMUStatus(c){
  isIMUCalibrated = !!c;
  const el = $('imuStatus');
  if(el){ el.textContent = c ? "calibrat" : "necalibrat"; el.className = "pill " + (c ? "on" : "off"); }
  updateControls();
}
function syncEscStatus(c){
  isCalibrated = !!c;
  const el = $('calStatus');
  if(el){ el.textContent = c ? "calibrat" : "necalibrat"; el.className = "pill " + (c ? "on" : "off"); }
  updateControls();
}
function forceCalibrate(){
  if(!client || !client.connected){ log("Nu ești conectat."); return; }
  pub({cmd:'cal_save'});
  syncEscStatus(true);
}
function resetCalibration(){
  if(!client || !client.connected){ log("Nu ești conectat."); return; }
  if(confirm("Resetezi calibrarea ESC?")){ pub({cmd:'cal_reset'}); syncEscStatus(false); }
}

/* ---------- VERIFICARE ---------- */
function setSelection(arr, name){
  selectedIdx = arr;
  setTxt('selName', name);
  document.querySelectorAll('.tgt').forEach(b=> b.classList.toggle('sel', b.dataset.idx===arr.join(',')));
  const th = Number($('throttle').value);
  if(isArmed) pub({cmd:'set', idx:selectedIdx, th:th});
}
function stopAll(){ $('throttle').value = 0; setTxt('thVal','0%'); pub({cmd:'stop'}); }
function zeroSel(){ $('throttle').value = 0; setTxt('thVal','0%'); if(selectedIdx.length) pub({cmd:'set', idx:selectedIdx, th:0}); }
let thTimer = null;
function sendThrottle(v){
  setTxt('thVal', v + '%');
  clearTimeout(thTimer);
  thTimer = setTimeout(()=>{ if(selectedIdx.length) pub({cmd:'set', idx:selectedIdx, th:Number(v)}); }, 60);
}
function initTargets(){
  document.querySelectorAll('.tgt').forEach(b=>{
    b.addEventListener('click', ()=>{
      const arr = b.dataset.idx.split(',').map(Number);
      setSelection(arr, b.textContent.trim());
    });
  });
}

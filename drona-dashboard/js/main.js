/* =====================================================================
   main: încărcare componente + inițializare aplicație
   ===================================================================== */

/* elemente-santinelă: dovedesc că fiecare componentă chiar s-a montat */
const COMPONENT_SENTINELS = {
  navbar:      'hstLink',
  instruments: 'pitchLadder',
  control:     'tab-control',
  verificare:  'tab-verificare',
  reglaj:      'pidCards',
  diag:        'chartAngle',
};

/* service workers rămași de la alte proiecte pe același origin (127.0.0.1:5500)
   pot deturna fetch-urile și servi conținut greșit — îi dezînregistrăm */
if('serviceWorker' in navigator){
  navigator.serviceWorker.getRegistrations()
    .then(rs => rs.forEach(r => r.unregister()))
    .catch(()=>{});
}

async function mountComponents(){
  const slots = [...document.querySelectorAll('[data-component]')];
  await Promise.all(slots.map(async el=>{
    const name = el.dataset.component;
    const r = await fetch(`components/${name}.html?v=${Date.now()}`, { cache:'no-store' });
    if(!r.ok) throw new Error(`componenta „${name}" nu s-a încărcat (HTTP ${r.status})`);
    let html = await r.text();
    html = html.replace(/<script[\s\S]*?<\/script>/gi, ''); // elimină injecția Live Server
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    el.replaceWith(tpl.content);
  }));
  for(const [name, id] of Object.entries(COMPONENT_SENTINELS)){
    if(!document.getElementById(id)){
      throw new Error(
        `componenta „${name}" s-a încărcat, dar conținutul e greșit (lipsește #${id}). ` +
        `Cauze probabile: cache vechi sau un service worker de la alt proiect pe același port. ` +
        `Soluție: hard refresh (Ctrl+F5); dacă persistă — DevTools → Application → Service Workers → Unregister, apoi reîncarcă.`
      );
    }
  }
}

function initApp(){
  const steps = [
    ['slidere',      initSliders],
    ['instrumente',  initInstruments],
    ['tab-uri',      initTabs],
    ['d-pad',        initDirPad],
    ['tastatură',    initKeyboard],
    ['test motoare', initTargets],
    ['PID',          renderPidCards],
    ['limite',       renderLimits],
  ];
  for(const [name, fn] of steps){
    try{ fn(); }
    catch(e){
      console.error(`initApp/${name}:`, e);
      throw new Error(`inițializare „${name}": ${e.message}`);
    }
  }
  setSelection([0,1,2,3], 'Toate');
  updateAttitude();
  updateControls();
  updateRecStat();
  updateRail();
  requestAnimationFrame(diagLoop);
  setTimeout(()=>{ if(!client || !client.connected) toggleConnect(); }, 500);
}

mountComponents()
  .then(initApp)
  .catch(e=>{
    console.error(e);
    const isFetchFail = /Failed to fetch|NetworkError/i.test(e.message);
    document.body.innerHTML =
      '<div style="color:#f0524c;padding:24px;font-family:monospace;font-size:13.5px;line-height:1.6;max-width:720px">' +
      '<b>Eroare la pornire</b><br>' + e.message +
      (isFetchFail ? '<br><br>Pagina trebuie servită prin HTTP (ex. Live Server), nu deschisă prin file://.' : '') +
      '<br><br>Detalii complete în consolă (F12).</div>';
  });

/* =====================================================================
   instruments: schema motoare, orizont, busolă, telemetrie
   ===================================================================== */
const SVGNS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs){ const el = document.createElementNS(SVGNS, tag); for(const k in attrs) el.setAttribute(k, attrs[k]); return el; }
const RING_R = 33, RING_C = 2*Math.PI*RING_R;
const MOT = [
  {label:'FL', dir:'CW',  cx:55,  cy:55},
  {label:'FR', dir:'CCW', cx:185, cy:55},
  {label:'RL', dir:'CCW', cx:55,  cy:185},
  {label:'RR', dir:'CW',  cx:185, cy:185},
];
function motorPct(v){
  if(v > 200) return Math.max(0, Math.min(100, Math.round((v-1000)/10)));
  return Math.max(0, Math.min(100, Math.round(v)));
}
function ringColor(p){ return p>=80 ? '#f0524c' : p>=55 ? '#f5b942' : '#2fbf71'; }

/* ---------- yaw relativ ---------- */
let yawCont = 0, lastYawMs = 0;
function integrateYaw(rate){
  const now = performance.now();
  if(lastYawMs){ yawCont += rate * (now - lastYawMs) / 1000; }
  lastYawMs = now;
  yawV = ((yawCont % 360) + 360) % 360;
}

/* ---------- instrumente ---------- */
function initInstruments(){
  const px = 4, cx = 150, cy = 150;
  const ladder = $('pitchLadder');
  [-30,-20,-10,10,20,30].forEach(d=>{
    const y = cy - d*px;
    const half = Math.abs(d)===10 ? 22 : (Math.abs(d)===20 ? 34 : 28);
    ladder.appendChild(svgEl('line',{x1:cx-half,y1:y,x2:cx+half,y2:y,stroke:'#fff','stroke-width':2}));
    [cx-half-12, cx+half+12].forEach(tx=>{
      const t = svgEl('text',{x:tx,y:y+3,fill:'#fff','font-size':9,'text-anchor':'middle'});
      t.textContent = Math.abs(d); ladder.appendChild(t);
    });
  });
  const ticks = $('bankTicks');
  [-60,-45,-30,-20,-10,0,10,20,30,45,60].forEach(b=>{
    const rad = b*Math.PI/180, rOut = 130, major = (b===0||Math.abs(b)===30||Math.abs(b)===60), rIn = major?116:122;
    ticks.appendChild(svgEl('line',{x1:cx+rIn*Math.sin(rad),y1:cy-rIn*Math.cos(rad),x2:cx+rOut*Math.sin(rad),y2:cy-rOut*Math.cos(rad),stroke:'#fff','stroke-width':major?2:1}));
  });
  const rose = $('compassRose'), ccx = 80, ccy = 80;
  for(let h=0; h<360; h+=30){
    const rad = h*Math.PI/180, rOut = 70, major = (h%90===0), rIn = major?56:62;
    rose.appendChild(svgEl('line',{x1:ccx+rIn*Math.sin(rad),y1:ccy-rIn*Math.cos(rad),x2:ccx+rOut*Math.sin(rad),y2:ccy-rOut*Math.cos(rad),stroke:'#c9d1d9','stroke-width':major?2:1}));
    if(major){
      const lbl = {0:'N',90:'E',180:'S',270:'W'}[h], lr = 44;
      const t = svgEl('text',{x:ccx+lr*Math.sin(rad),y:ccy-lr*Math.cos(rad)+4,fill:(h===0?'#f0524c':'#c9d1d9'),'font-size':12,'font-weight':'bold','text-anchor':'middle'});
      t.textContent = lbl; rose.appendChild(t);
    }
  }
  const g = $('motors');
  MOT.forEach((m,i)=>{
    g.appendChild(svgEl('circle',{cx:m.cx,cy:m.cy,r:RING_R,fill:'none',stroke:'#171e2b','stroke-width':4}));
    const ring = svgEl('circle',{id:'mr'+i,class:'mring',cx:m.cx,cy:m.cy,r:RING_R,fill:'none',
      stroke:'#171e2b','stroke-width':4,'stroke-linecap':'round',
      'stroke-dasharray':RING_C,'stroke-dashoffset':RING_C,
      transform:`rotate(-90 ${m.cx} ${m.cy})`});
    g.appendChild(ring);
    const c = svgEl('circle',{id:'mc'+i,cx:m.cx,cy:m.cy,r:26,fill:'#10141d',stroke:'#252e40','stroke-width':3});
    c.style.cursor='pointer';
    c.addEventListener('click', ()=> setSelection([i], m.label));
    g.appendChild(c);
    const prop = svgEl('g',{id:'mp'+i,class:'prop',stroke:'#76839a','stroke-width':3,'stroke-linecap':'round'});
    prop.appendChild(svgEl('line',{x1:m.cx-16,y1:m.cy,x2:m.cx+16,y2:m.cy}));
    prop.appendChild(svgEl('line',{x1:m.cx,y1:m.cy-16,x2:m.cx,y2:m.cy+16}));
    g.appendChild(prop);
    const lbl = svgEl('text',{x:m.cx,y:m.cy-39,fill:'#e6ecf5','font-size':12,'font-weight':'bold','text-anchor':'middle'});
    lbl.textContent = m.label; g.appendChild(lbl);
    const val = svgEl('text',{id:'mv'+i,x:m.cx,y:m.cy+5,fill:'#e6ecf5','font-size':12,'text-anchor':'middle','font-family':'JetBrains Mono,monospace','font-weight':'bold'});
    val.textContent='--'; g.appendChild(val);
    const dir = svgEl('text',{x:m.cx,y:m.cy+45,fill:'#76839a','font-size':10,'text-anchor':'middle'});
    dir.textContent = m.dir; g.appendChild(dir);
  });
}

function updateAttitude(){
  const px = 4;
  const p = Math.max(-60, Math.min(60, pitchV));
  $('adiRoll').setAttribute('transform', `rotate(${-rollV} 150 150)`);
  $('adiPitch').setAttribute('transform', `translate(0 ${p*px})`);
  $('compassRose').setAttribute('transform', `rotate(${-yawV} 80 80)`);
  setTxt('rollN',  rollV.toFixed(1) + '°');
  setTxt('pitchN', pitchV.toFixed(1) + '°');
  setTxt('yawN',   yawV.toFixed(1) + '°');
  setTxt('hdgVal', Math.round(((yawV%360)+360)%360) + '°');
}

function updateMotors(arr){
  MOT.forEach((m,i)=>{
    const v = arr[i];
    if(v === undefined || v === null) return;
    const usScale = v > 200, active = usScale ? v > 1040 : v > 2;
    const p = motorPct(v);
    const col = active ? ringColor(p) : '#252e40';
    $('mc'+i).setAttribute('fill', active ? 'rgba(47,191,113,.14)' : '#10141d');
    $('mc'+i).setAttribute('stroke', col);
    const mp = $('mp'+i);
    mp.setAttribute('stroke', active ? col : '#76839a');
    mp.classList.toggle('spin', active);
    if(active) mp.style.animationDuration = (0.42 - p*0.0028).toFixed(3) + 's';
    const ring = $('mr'+i);
    if(ring){
      ring.setAttribute('stroke', active ? col : '#171e2b');
      ring.setAttribute('stroke-dashoffset', RING_C * (1 - p/100));
    }
    $('mv'+i).textContent = p + '%';
  });
}

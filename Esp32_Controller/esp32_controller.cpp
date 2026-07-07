/*
  =====================================================================
  COMET-MQTT  -  ESP32 Flight Controller (cascaded PID, MQTT control)
  =====================================================================
  NOU 2026-07-07: IMU remap pentru montaj X->stanga, Y->spate, Z->sus.
    FIX: ratePitch = -gx (era +gx) -> giroscop consistent cu accel,
    nas SUS => compPitch POZITIV. Serial arata unghiurile pt verificare.
  ⚠️  EXPERIMENTAL. Testeaza INTOTDEAUNA fara elice, apoi maxPct mic.
  =====================================================================
*/

#include <WiFi.h>
#include <PubSubClient.h>
#include <Wire.h>
#include <ESP32Servo.h>
#include <Preferences.h>

// =====================================================================
//  CONFIG RETEA
// =====================================================================
struct WifiNet {
  const char* ssid;
  const char* pass;
  const char* broker;
};



WifiNet wifiNets[] = {
  { "",    "",     "" },  // router casa
  { , "", "" },
};
const int WIFI_NET_COUNT = sizeof(wifiNets)/sizeof(wifiNets[0]);

const int   MQTT_PORT   = 1883;
const char* MQTT_CLIENT = "drona-esp32";

IPAddress   brokerIp;
const char* curBroker = wifiNets[0].broker;
int         wifiIdx = 0;
bool        wifiWasDown = false;

// =====================================================================
//  CONFIG MOTOARE / ESC
// =====================================================================
const int motorPins[4] = {2, 4, 5, 18};
int ESCfreq = 250;
const int MIN_US = 1000;
const int MAX_US = 2000;
int motorTrim[4] = {0, 0, 0, 0};

// =====================================================================
//  LIMITE DE TESTARE
// =====================================================================
int   idlePct  = 0;
int   maxPct   = 40;
float stabGain = 1.00f;
int   limPct   = 60;
const int BASE_MARGIN_PCT = 8;

// =====================================================================
//  BUCLA DE CONTROL
// =====================================================================
const float        t        = 0.004f;     // 250 Hz
const unsigned long CTRL_US = 4000;
const float ANGLE_MAX   = 20.0f;
const float TILT_ABORT  = 60.0f;
const float BENCH_ABORT  = 120.0f;
const float YAW_SCALE   = 0.5f;
const int   BASE_CUTOFF = 3;

// =====================================================================
//  FAILSAFE
// =====================================================================
bool failsafe = false;
unsigned long lastFlyCmd = 0;
unsigned long lastFsStep = 0;
const unsigned long FS_TIMEOUT_MS = 1200;
const unsigned long FS_STEP_MS    = 250;
const int           FS_STEP_PCT   = 1;

// =====================================================================
//  MAPARE AXE IMU
//  MONTAJ FIZIC: chip +X -> STANGA drona,  +Y -> SPATE drona,  +Z -> SUS
//  Conventie iesire:  compPitch POZITIV = NAS SUS
//                     compRoll  POZITIV = partea DREAPTA in jos
//  Daca la test un semn e invers -> pune flag-ul respectiv pe 1
//  (INV_ flip-uieste SIMULTAN rata + unghi -> ramane consistent).
// =====================================================================
#define INV_ROLL    1
#define INV_PITCH   1
#define INV_YAW     1
#define RAD2DEG     57.29578f

// =====================================================================
//  COEFICIENTI PID
// =====================================================================
float PAngleRoll  = 2.0f,  IAngleRoll  = 0.5f,  DAngleRoll  = 0.007f;
float PAnglePitch = 2.0f,  IAnglePitch = 0.5f,  DAnglePitch = 0.007f;
float PRateRoll = 0.625f, IRateRoll = 2.1f, DRateRoll = 0.0088f;
float PRatePitch = 0.625f, IRatePitch = 2.1f, DRatePitch = 0.0088f;
float PRateYaw = 4.0f, IRateYaw = 3.0f, DRateYaw = 0.0f;

// =====================================================================
//  OBIECTE
// =====================================================================
WiFiClient   net;
PubSubClient mqtt(net);
Preferences  prefs;
Servo mot[4];

// =====================================================================
//  STARE
// =====================================================================
bool armed = false, flyMode = false, calMode = false, benchMode = false;
bool escCalibrated = false;
bool imuCalibrated = false;
bool enRoll = true, enPitch = true, enYaw = true;

float cmdRoll = 0, cmdPitch = 0;
int   flyBase = 0;
int   flyYaw  = 0;
int   testTh[4] = {0,0,0,0};

float rGx, rGy, rGz, rAx, rAy, rAz;
float calGx=0, calGy=0, calGz=0, calAx=0, calAy=0, calAz=0;

float RateRoll=0, RatePitch=0, RateYaw=0;
float AngleRoll=0, AnglePitch=0;
float compRoll=0, compPitch=0;

float vibRoll=0, vibPitch=0, fRoll=0, fPitch=0;

float DesiredAngleRoll, DesiredAnglePitch;
float DesiredRateRoll, DesiredRatePitch, DesiredRateYaw;
float ErrAngleRoll, ErrAnglePitch, PrevErrAngleRoll=0, PrevErrAnglePitch=0;
float PrevItermAngleRoll=0, PrevItermAnglePitch=0;
float ErrRateRoll, ErrRatePitch, ErrRateYaw;
float PrevErrRateRoll=0, PrevErrRatePitch=0, PrevErrRateYaw=0;
float PrevItermRateRoll=0, PrevItermRatePitch=0, PrevItermRateYaw=0;
float InputRoll=0, InputPitch=0, InputYaw=0, InputThrottle=0;
float MotorOut[4] = {MIN_US,MIN_US,MIN_US,MIN_US};

float dPtermR=0,dItermR=0,dDtermR=0, dPtermP=0,dItermP=0,dDtermP=0, dPtermY=0,dItermY=0,dDtermY=0;

unsigned long lastCtrl=0, lastImuPub=0, lastMotPub=0, lastDbg=0,
              lastTune=0, lastReconnect=0, lastDiag=0, lastWifiTry=0;
const unsigned long DBG_MS = 50;

// =====================================================================
//  PARSER JSON MINIMAL
// =====================================================================
String jStr(const String& s, const char* key){
  String k = String("\"")+key+"\":\"";
  int i = s.indexOf(k); if(i<0) return "";
  i += k.length(); int j = s.indexOf('"', i);
  return s.substring(i, j);
}
int jInt(const String& s, const char* key, int def){
  String k = String("\"")+key+"\":";
  int i = s.indexOf(k); if(i<0) return def;
  return s.substring(i + k.length()).toInt();
}
float jFloat(const String& s, const char* key, float def){
  String k = String("\"")+key+"\":";
  int i = s.indexOf(k); if(i<0) return def;
  return s.substring(i + k.length()).toFloat();
}
void jIdx(const String& s, bool sel[4]){
  for(int i=0;i<4;i++) sel[i]=false;
  int i = s.indexOf("\"idx\":[");
  if(i<0) return; i += 7;
  int j = s.indexOf(']', i);
  String arr = s.substring(i, j); int start=0;
  while(start <= arr.length()){
    int c = arr.indexOf(',', start);
    String tok = (c<0)? arr.substring(start) : arr.substring(start, c);
    tok.trim();
    if(tok.length()){ int k=tok.toInt(); if(k>=0&&k<4) sel[k]=true; }
    if(c<0) break; start = c+1;
  }
}

// =====================================================================
//  HELPERS LIMITE
// =====================================================================
inline int idleUsCalc(){ return MIN_US + idlePct*(MAX_US-MIN_US)/100; }
inline int ceilUsCalc(){ return MIN_US + maxPct *(MAX_US-MIN_US)/100; }
inline int baseMaxCalc(){ int b = maxPct - BASE_MARGIN_PCT; return b < BASE_CUTOFF ? BASE_CUTOFF : b; }

// =====================================================================
//  ESC OUTPUT
// =====================================================================
inline void escWrite(int i, int us){
  us = constrain(us, MIN_US, MAX_US);
  mot[i].writeMicroseconds(us);
}
void allMin(){
  for(int i=0;i<4;i++){ MotorOut[i]=MIN_US; escWrite(i, MIN_US); }
}

// =====================================================================
//  CITIRE IMU
// =====================================================================
void readRawIMU(){
  Wire.beginTransmission(0x68); Wire.write(0x1A); Wire.write(0x05); Wire.endTransmission();
  Wire.beginTransmission(0x68); Wire.write(0x1C); Wire.write(0x10); Wire.endTransmission();
  Wire.beginTransmission(0x68); Wire.write(0x3B); Wire.endTransmission();
  Wire.requestFrom(0x68, 6);
  int16_t AccXLSB = Wire.read()<<8 | Wire.read();
  int16_t AccYLSB = Wire.read()<<8 | Wire.read();
  int16_t AccZLSB = Wire.read()<<8 | Wire.read();
  Wire.beginTransmission(0x68); Wire.write(0x1B); Wire.write(0x08); Wire.endTransmission();
  Wire.beginTransmission(0x68); Wire.write(0x43); Wire.endTransmission();
  Wire.requestFrom(0x68, 6);
  int16_t GyroX = Wire.read()<<8 | Wire.read();
  int16_t GyroY = Wire.read()<<8 | Wire.read();
  int16_t GyroZ = Wire.read()<<8 | Wire.read();
  rGx = (float)GyroX/65.5f;  rGy = (float)GyroY/65.5f;  rGz = (float)GyroZ/65.5f;
  rAx = (float)AccXLSB/4096.0f; rAy = (float)AccYLSB/4096.0f; rAz = (float)AccZLSB/4096.0f;
}

void updateAttitude(){
  readRawIMU();
  float gx = rGx - calGx, gy = rGy - calGy, gz = rGz - calGz;
  float ax = rAx - calAx, ay = rAy - calAy, az = rAz - calAz;

  // ---- REMAP pentru montaj X->stanga, Y->spate, Z->sus ----
  // ROLL  = rotatie in jurul axei FATA-SPATE (chip -Y) => -gy
  //         unghi din accel pe axa STANGA-DREAPTA (chip X)
  // PITCH = rotatie in jurul axei STANGA-DREAPTA (chip X) => -gx  <-- FIX
  //         (+gx dadea NAS JOS; -gx => NAS SUS pozitiv, ca la accel)
  //         unghi din accel pe axa FATA-SPATE (chip Y)
  // YAW   = rotatie in jurul axei SUS (chip Z) => gz
  float rateRoll0  = -gy;
  float ratePitch0 =  gx;    // <-- было -gx, вернул на +gx
  float rateYaw0   =  gz;
  float angRoll0   =  atan(ax / sqrt(ay*ay + az*az)) * RAD2DEG;
  float angPitch0  =  atan(ay / sqrt(ax*ax + az*az)) * RAD2DEG;

#if INV_ROLL
  rateRoll0 = -rateRoll0; angRoll0 = -angRoll0;
#endif
#if INV_PITCH
  ratePitch0 = -ratePitch0; angPitch0 = -angPitch0;
#endif
#if INV_YAW
  rateYaw0 = -rateYaw0;
#endif

  RateRoll = rateRoll0;  RatePitch = ratePitch0;  RateYaw = rateYaw0;
  AngleRoll = angRoll0;  AnglePitch = angPitch0;

  compRoll  = 0.991f*(compRoll  + RateRoll  * t) + 0.009f*AngleRoll;
  compPitch = 0.991f*(compPitch + RatePitch * t) + 0.009f*AnglePitch;
  compRoll  = constrain(compRoll,  -ANGLE_MAX, ANGLE_MAX);
  compPitch = constrain(compPitch, -ANGLE_MAX, ANGLE_MAX);

  fRoll  += 0.30f*(RateRoll  - fRoll);
  fPitch += 0.30f*(RatePitch - fPitch);
  vibRoll  += 0.05f*(fabsf(RateRoll  - fRoll)  - vibRoll);
  vibPitch += 0.05f*(fabsf(RatePitch - fPitch) - vibPitch);
}

// =====================================================================
//  RESET INTEGRATORI
// =====================================================================
void resetPID(){
  PrevErrAngleRoll=PrevErrAnglePitch=0;
  PrevItermAngleRoll=PrevItermAnglePitch=0;
  PrevErrRateRoll=PrevErrRatePitch=PrevErrRateYaw=0;
  PrevItermRateRoll=PrevItermRatePitch=PrevItermRateYaw=0;
  InputRoll=InputPitch=InputYaw=0;
}

// =====================================================================
//  CONTROL  (un pas la 250 Hz)
// =====================================================================
void controlStep(){
  if(calMode) return;

  int idleUs = idleUsCalc();
  int ceilUs = ceilUsCalc();

  if(armed && !flyMode){
    for(int i=0;i<4;i++){
      int pct = testTh[i];
      int us = (pct<=0)? MIN_US : MIN_US + (long)(MAX_US-MIN_US)*pct/100;
      if(pct>0) us += motorTrim[i];
      MotorOut[i] = constrain(us, MIN_US, ceilUs);
      escWrite(i, (int)MotorOut[i]);
    }
    return;
  }

  if(!armed || !flyMode){ allMin(); resetPID(); return; }

  float abortLim = benchMode ? BENCH_ABORT : TILT_ABORT;
  if(fabs(compRoll) > abortLim || fabs(compPitch) > abortLim){
    allMin(); resetPID(); return;
  }

  int baseC = constrain(flyBase, 0, baseMaxCalc());
  InputThrottle = MIN_US + (float)baseC*(MAX_US-MIN_US)/100.0f;

  if(flyBase < BASE_CUTOFF){
    for(int i=0;i<4;i++){ MotorOut[i]=MIN_US; escWrite(i, MIN_US); }
    resetPID();
    return;
  }

  DesiredAngleRoll  = enRoll  ? constrain(cmdRoll,  -ANGLE_MAX, ANGLE_MAX) : 0;
  DesiredAnglePitch = enPitch ? constrain(cmdPitch, -ANGLE_MAX, ANGLE_MAX) : 0;
  DesiredRateYaw    = enYaw   ? YAW_SCALE * (float)flyYaw : 0;

  // ===== BUCLA EXTERNA: UNGHI -> RATA dorita =====
  ErrAngleRoll = DesiredAngleRoll - compRoll;
  float Pr = PAngleRoll * ErrAngleRoll;
  float Dr = DAngleRoll * ((ErrAngleRoll - PrevErrAngleRoll)/t);
  {
    float iCand = PrevItermAngleRoll + IAngleRoll*(ErrAngleRoll+PrevErrAngleRoll)*(t/2);
    iCand = constrain(iCand, -200, 200);
    float raw = Pr + iCand + Dr;
    if(fabs(raw) < 400 || fabs(iCand) < fabs(PrevItermAngleRoll)) PrevItermAngleRoll = iCand;
  }
  DesiredRateRoll = constrain(Pr + PrevItermAngleRoll + Dr, -400, 400);
  PrevErrAngleRoll = ErrAngleRoll;

  ErrAnglePitch = DesiredAnglePitch - compPitch;
  float Pp = PAnglePitch * ErrAnglePitch;
  float Dp = DAnglePitch * ((ErrAnglePitch - PrevErrAnglePitch)/t);
  {
    float iCand = PrevItermAnglePitch + IAnglePitch*(ErrAnglePitch+PrevErrAnglePitch)*(t/2);
    iCand = constrain(iCand, -200, 200);
    float raw = Pp + iCand + Dp;
    if(fabs(raw) < 400 || fabs(iCand) < fabs(PrevItermAnglePitch)) PrevItermAnglePitch = iCand;
  }
  DesiredRatePitch = constrain(Pp + PrevItermAnglePitch + Dp, -400, 400);
  PrevErrAnglePitch = ErrAnglePitch;

  // ===== BUCLA INTERNA: RATA -> iesire =====
  ErrRateRoll  = DesiredRateRoll  - RateRoll;
  ErrRatePitch = DesiredRatePitch - RatePitch;
  ErrRateYaw   = DesiredRateYaw   - RateYaw;

  float headTop = (float)ceilUs - InputThrottle;
  float headBot = InputThrottle - (float)idleUs;
  float headroom = min(headTop, headBot);
  if(headroom < 0) headroom = 0;
  float corrLim  = headroom * (limPct / 100.0f);
  if(corrLim < 20)  corrLim = 20;
  if(corrLim > 400) corrLim = 400;

  dPtermR = PRateRoll * ErrRateRoll;
  dDtermR = DRateRoll * ((ErrRateRoll - PrevErrRateRoll)/t);
  {
    float iCand = PrevItermRateRoll + IRateRoll*(ErrRateRoll+PrevErrRateRoll)*(t/2);
    iCand = constrain(iCand, -corrLim, corrLim);
    float raw = dPtermR + iCand + dDtermR;
    if(fabs(raw) < corrLim || fabs(iCand) < fabs(PrevItermRateRoll)) PrevItermRateRoll = iCand;
    dItermR = PrevItermRateRoll;
  }
  InputRoll = constrain(dPtermR + dItermR + dDtermR, -corrLim, corrLim);
  PrevErrRateRoll = ErrRateRoll;

  dPtermP = PRatePitch * ErrRatePitch;
  dDtermP = DRatePitch * ((ErrRatePitch - PrevErrRatePitch)/t);
  {
    float iCand = PrevItermRatePitch + IRatePitch*(ErrRatePitch+PrevErrRatePitch)*(t/2);
    iCand = constrain(iCand, -corrLim, corrLim);
    float raw = dPtermP + iCand + dDtermP;
    if(fabs(raw) < corrLim || fabs(iCand) < fabs(PrevItermRatePitch)) PrevItermRatePitch = iCand;
    dItermP = PrevItermRatePitch;
  }
  InputPitch = constrain(dPtermP + dItermP + dDtermP, -corrLim, corrLim);
  PrevErrRatePitch = ErrRatePitch;

  dPtermY = PRateYaw * ErrRateYaw;
  dDtermY = DRateYaw * ((ErrRateYaw - PrevErrRateYaw)/t);
  {
    float iCand = PrevItermRateYaw + IRateYaw*(ErrRateYaw+PrevErrRateYaw)*(t/2);
    iCand = constrain(iCand, -corrLim, corrLim);
    float raw = dPtermY + iCand + dDtermY;
    if(fabs(raw) < corrLim || fabs(iCand) < fabs(PrevItermRateYaw)) PrevItermRateYaw = iCand;
    dItermY = PrevItermRateYaw;
  }
  InputYaw = constrain(dPtermY + dItermY + dDtermY, -corrLim, corrLim);
  PrevErrRateYaw = ErrRateYaw;

  if(!enRoll)  { InputRoll = 0;  PrevItermRateRoll=0;  PrevItermAngleRoll=0; }
  if(!enPitch) { InputPitch = 0; PrevItermRatePitch=0; PrevItermAnglePitch=0; }
  if(!enYaw)   { InputYaw = 0;   PrevItermRateYaw=0; }

  float R = InputRoll  * stabGain;
  float P = InputPitch * stabGain;
  float Y = InputYaw   * stabGain;
  float T = InputThrottle;

  float worstCase = fabs(R) + fabs(P) + fabs(Y);
  if(worstCase > headroom && worstCase > 0.0001f){
    float scale = headroom / worstCase;
    R *= scale; P *= scale; Y *= scale;
  }

  float m[4];
  m[0] = T + R - P + Y;   // FL
  m[1] = T - R - P - Y;   // FR
  m[2] = T + R + P - Y;   // RL
  m[3] = T - R + P + Y;   // RR

  for(int i=0;i<4;i++){
    float us = m[i] + motorTrim[i];
    us = constrain(us, idleUs, ceilUs);
    MotorOut[i] = us;
    escWrite(i, (int)us);
  }
}

// =====================================================================
//  CALIBRARE IMU
// =====================================================================
void calibrateIMU(){
  Serial.println("Calibrare IMU... NU MISCA!");
  calMode = true; armed = false; flyMode = false;
  allMin();
  float sGx=0,sGy=0,sGz=0,sAx=0,sAy=0,sAz=0;
  const int N = 2000;
  for(int i=0;i<N;i++){
    readRawIMU();
    sGx+=rGx; sGy+=rGy; sGz+=rGz;
    sAx+=rAx; sAy+=rAy; sAz+=rAz;
    delay(1);
  }
  calGx=sGx/N; calGy=sGy/N; calGz=sGz/N;
  calAx=sAx/N; calAy=sAy/N; calAz=(sAz/N)-1.0f;
  prefs.putFloat("calGx",calGx); prefs.putFloat("calGy",calGy); prefs.putFloat("calGz",calGz);
  prefs.putFloat("calAx",calAx); prefs.putFloat("calAy",calAy); prefs.putFloat("calAz",calAz);
  prefs.putBool("imu_cal", true);
  imuCalibrated = true; calMode = false;
  Serial.println("Calibrare IMU gata.");
}
bool loadIMUCal(){
  imuCalibrated = prefs.getBool("imu_cal", false);
  if(!imuCalibrated) return false;
  calGx=prefs.getFloat("calGx",0); calGy=prefs.getFloat("calGy",0); calGz=prefs.getFloat("calGz",0);
  calAx=prefs.getFloat("calAx",0); calAy=prefs.getFloat("calAy",0); calAz=prefs.getFloat("calAz",0);
  return true;
}

// =====================================================================
//  SALVARE / INCARCARE PID
// =====================================================================
void savePID(){
  prefs.putFloat("aPr",PAngleRoll); prefs.putFloat("aIr",IAngleRoll); prefs.putFloat("aDr",DAngleRoll);
  prefs.putFloat("aPp",PAnglePitch);prefs.putFloat("aIp",IAnglePitch);prefs.putFloat("aDp",DAnglePitch);
  prefs.putFloat("rPr",PRateRoll);  prefs.putFloat("rIr",IRateRoll);  prefs.putFloat("rDr",DRateRoll);
  prefs.putFloat("rPp",PRatePitch); prefs.putFloat("rIp",IRatePitch); prefs.putFloat("rDp",DRatePitch);
  prefs.putFloat("rPy",PRateYaw);   prefs.putFloat("rIy",IRateYaw);   prefs.putFloat("rDy",DRateYaw);
}
void loadPID(){
  PAngleRoll =prefs.getFloat("aPr",PAngleRoll);  IAngleRoll =prefs.getFloat("aIr",IAngleRoll);  DAngleRoll =prefs.getFloat("aDr",DAngleRoll);
  PAnglePitch=prefs.getFloat("aPp",PAnglePitch); IAnglePitch=prefs.getFloat("aIp",IAnglePitch); DAnglePitch=prefs.getFloat("aDp",DAnglePitch);
  PRateRoll  =prefs.getFloat("rPr",PRateRoll);   IRateRoll  =prefs.getFloat("rIr",IRateRoll);   DRateRoll  =prefs.getFloat("rDr",DRateRoll);
  PRatePitch =prefs.getFloat("rPp",PRatePitch);  IRatePitch =prefs.getFloat("rIp",IRatePitch);  DRatePitch =prefs.getFloat("rDp",DRatePitch);
  PRateYaw   =prefs.getFloat("rPy",PRateYaw);    IRateYaw   =prefs.getFloat("rIy",IRateYaw);    DRateYaw   =prefs.getFloat("rDy",DRateYaw);
}

// =====================================================================
//  MQTT - publicare tune
// =====================================================================
void publishTune(){
  if(!mqtt.connected()) return;
  String ssid = WiFi.SSID();
  char p[640];
  snprintf(p,sizeof(p),
    "{\"aPr\":%.3f,\"aIr\":%.3f,\"aDr\":%.4f"
    ",\"aPp\":%.3f,\"aIp\":%.3f,\"aDp\":%.4f"
    ",\"rPr\":%.4f,\"rIr\":%.3f,\"rDr\":%.4f"
    ",\"rPp\":%.4f,\"rIp\":%.3f,\"rDp\":%.4f"
    ",\"rPy\":%.3f,\"rIy\":%.3f,\"rDy\":%.4f"
    ",\"escCal\":%s,\"imuCal\":%s,\"bench\":%s"
    ",\"enR\":%s,\"enP\":%s,\"enY\":%s,\"base\":%d"
    ",\"maxPct\":%d,\"idlePct\":%d,\"lim\":%d,\"gain\":%.2f,\"baseMax\":%d"
    ",\"ssid\":\"%s\",\"broker\":\"%s\"}",
    PAngleRoll,IAngleRoll,DAngleRoll, PAnglePitch,IAnglePitch,DAnglePitch,
    PRateRoll,IRateRoll,DRateRoll, PRatePitch,IRatePitch,DRatePitch,
    PRateYaw,IRateYaw,DRateYaw,
    escCalibrated?"true":"false", imuCalibrated?"true":"false", benchMode?"true":"false",
    enRoll?"true":"false", enPitch?"true":"false", enYaw?"true":"false", flyBase,
    maxPct, idlePct, limPct, stabGain, baseMaxCalc(),
    ssid.c_str(), curBroker);
  mqtt.publish("drona/telemetrie/tune", p);
}

// =====================================================================
//  MQTT - receptie comenzi
// =====================================================================
void onMessage(char* topic, byte* payload, unsigned int len){
  String msg; for(unsigned int i=0;i<len;i++) msg += (char)payload[i];
  String cmd = jStr(msg, "cmd");

  if(cmd == "cal_max"){
    calMode = true; armed = false; flyMode = false;
    for(int i=0;i<4;i++){ escWrite(i, MAX_US); MotorOut[i]=MAX_US; }
  }
  else if(cmd == "cal_min"){
    for(int i=0;i<4;i++){ escWrite(i, MIN_US); MotorOut[i]=MIN_US; }
    escCalibrated = true; calMode = false; armed = false;
    prefs.putBool("escCal", true);
  }
  else if(cmd == "cal_save"){ escCalibrated = true; prefs.putBool("escCal", true); publishTune(); }
  else if(cmd == "cal_reset"){ escCalibrated = false; prefs.putBool("escCal", false); publishTune(); }

  else if(cmd == "imu_cal"){ calibrateIMU(); publishTune(); }
  else if(cmd == "imu_reset"){ imuCalibrated=false; prefs.putBool("imu_cal", false); publishTune(); }

  else if(cmd == "arm"){
    if(!escCalibrated || !imuCalibrated) return;
    armed = true; flyMode = false; flyBase = 0; failsafe = false;
    lastFlyCmd = millis();
    resetPID(); allMin();
  }
  else if(cmd == "disarm"){ armed=false; flyMode=false; failsafe=false; resetPID(); allMin(); }
  else if(cmd == "stop"){ armed=false; flyMode=false; calMode=false; failsafe=false; flyBase=0; resetPID(); allMin(); }

  else if(cmd == "bench"){ benchMode = (jInt(msg,"on",0)!=0); publishTune(); }

  else if(cmd == "cfg"){
    maxPct   = constrain(jInt(msg,"max",  maxPct),  5, 100);
    idlePct  = constrain(jInt(msg,"idle", idlePct), 0, 30);
    limPct   = constrain(jInt(msg,"lim",  limPct),  10, 200);
    stabGain = constrain(jFloat(msg,"gain", stabGain), 0.0f, 1.0f);
    prefs.putInt("maxPct",maxPct);
    prefs.putInt("idlePct",idlePct);
    prefs.putInt("limPct",limPct);
    prefs.putFloat("stabGain",stabGain);
    publishTune();
  }

  else if(cmd == "axis"){
    enRoll  = (jInt(msg,"r", enRoll ?1:0)!=0);
    enPitch = (jInt(msg,"p", enPitch?1:0)!=0);
    enYaw   = (jInt(msg,"y", enYaw  ?1:0)!=0);
    resetPID(); publishTune();
  }

  else if(cmd == "set"){
    flyMode = false;
    if(!armed) return;
    bool sel[4]; jIdx(msg, sel);
    int th = jInt(msg, "th", 0);
    for(int i=0;i<4;i++) testTh[i] = sel[i] ? th : 0;
  }

  else if(cmd == "fly"){
    if(!armed) return;
    lastFlyCmd = millis();
    if(failsafe){
      failsafe = false;
      cmdPitch = 0; cmdRoll = 0; flyYaw = 0;
      cmdPitch = constrain(jFloat(msg, "pitch", 0), -ANGLE_MAX, ANGLE_MAX);
      cmdRoll  = constrain(jFloat(msg, "roll",  0), -ANGLE_MAX, ANGLE_MAX);
      return;
    }
    if(!flyMode){ resetPID(); }
    flyMode = true;
    flyBase  = jInt(msg, "base", flyBase);
    cmdPitch = constrain(jFloat(msg, "pitch", cmdPitch), -ANGLE_MAX, ANGLE_MAX);
    cmdRoll  = constrain(jFloat(msg, "roll",  cmdRoll),  -ANGLE_MAX, ANGLE_MAX);
    flyYaw   = jInt(msg, "yaw", flyYaw);
  }
  else if(cmd == "hb"){
    lastFlyCmd = millis();
  }

  else if(cmd == "tune"){
    PAngleRoll =jFloat(msg,"aPr",PAngleRoll);  IAngleRoll =jFloat(msg,"aIr",IAngleRoll);  DAngleRoll =jFloat(msg,"aDr",DAngleRoll);
    PAnglePitch=jFloat(msg,"aPp",PAnglePitch); IAnglePitch=jFloat(msg,"aIp",IAnglePitch); DAnglePitch=jFloat(msg,"aDp",DAnglePitch);
    PRateRoll  =jFloat(msg,"rPr",PRateRoll);   IRateRoll  =jFloat(msg,"rIr",IRateRoll);   DRateRoll  =jFloat(msg,"rDr",DRateRoll);
    PRatePitch =jFloat(msg,"rPp",PRatePitch);  IRatePitch =jFloat(msg,"rIp",IRatePitch);  DRatePitch =jFloat(msg,"rDp",DRatePitch);
    PRateYaw   =jFloat(msg,"rPy",PRateYaw);    IRateYaw   =jFloat(msg,"rIy",IRateYaw);    DRateYaw   =jFloat(msg,"rDy",DRateYaw);
    publishTune();
  }
  else if(cmd == "tune_link"){
    PAnglePitch=PAngleRoll; IAnglePitch=IAngleRoll; DAnglePitch=DAngleRoll;
    PRatePitch=PRateRoll;   IRatePitch=IRateRoll;   DRatePitch=DRateRoll;
    publishTune();
  }
  else if(cmd == "save"){ savePID(); publishTune(); }
}

// =====================================================================
//  WiFi / MQTT
// =====================================================================
void pickBroker(){
  String ssid = WiFi.SSID();
  const char* b = wifiNets[0].broker;
  for(int i=0;i<WIFI_NET_COUNT;i++){
    if(ssid == wifiNets[i].ssid){ b = wifiNets[i].broker; wifiIdx = i; break; }
  }
  curBroker = b;
  brokerIp.fromString(b);
  mqtt.setServer(brokerIp, MQTT_PORT);
  Serial.printf("WiFi conectat: [%s]  ->  broker %s\n", ssid.c_str(), b);
}

void connectWiFi(){
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.disconnect();
  delay(100);
  Serial.println("=== SCAN retele vizibile ===");
  int n = WiFi.scanNetworks();
  if(n <= 0){
    Serial.println("  (nicio retea - hotspot oprit sau 5GHz?)");
  } else {
    for(int i=0;i<n;i++)
      Serial.printf("  %2d: [%s]  rssi:%d  ch:%d\n", i, WiFi.SSID(i).c_str(), WiFi.RSSI(i), WiFi.channel(i));
  }
  Serial.println("============================");
  for(int i=0;i<WIFI_NET_COUNT;i++){
    Serial.printf("Incerc retea: [%s]\n", wifiNets[i].ssid);
    WiFi.begin(wifiNets[i].ssid, wifiNets[i].pass);
    unsigned long t0 = millis();
    while(WiFi.status()!=WL_CONNECTED && millis()-t0 < 8000){ delay(200); }
    if(WiFi.status()==WL_CONNECTED){ wifiIdx = i; break; }
  }
  pickBroker();
}

bool tryConnectMQTT(){
  if(mqtt.connect(MQTT_CLIENT, NULL, NULL, "drona/status", 0, true, "offline")){
    mqtt.publish("drona/status","online",true);
    mqtt.subscribe("drona/comenzi/control");
    publishTune();
    return true;
  }
  return false;
}

// =====================================================================
//  SETUP
// =====================================================================
void setup(){
  Serial.begin(115200);
  delay(300);

  prefs.begin("drona", false);
  escCalibrated = prefs.getBool("escCal", false);
  loadPID();
  loadIMUCal();
  maxPct   = prefs.getInt("maxPct", 40);
  idlePct  = prefs.getInt("idlePct", 0);
  limPct   = prefs.getInt("limPct", 60);
  stabGain = prefs.getFloat("stabGain", 1.0f);

  ESP32PWM::allocateTimer(0); ESP32PWM::allocateTimer(1);
  ESP32PWM::allocateTimer(2); ESP32PWM::allocateTimer(3);
  for(int i=0;i<4;i++){
    mot[i].attach(motorPins[i], 1000, 2000);
    mot[i].setPeriodHertz(ESCfreq);
  }
  allMin();
  delay(500);

  Wire.setClock(400000);
  Wire.begin();
  delay(250);
  Wire.beginTransmission(0x68); Wire.write(0x6B); Wire.write(0x00); Wire.endTransmission();
  delay(250);

  if(!imuCalibrated){ calibrateIMU(); }

  connectWiFi();
  mqtt.setCallback(onMessage);
  mqtt.setBufferSize(1024);
  mqtt.setKeepAlive(30);
  mqtt.setSocketTimeout(1);
  tryConnectMQTT();

  lastCtrl = micros();
  lastFlyCmd = millis();
}

// =====================================================================
//  LOOP
// =====================================================================
void loop(){
  yield();

  if(WiFi.status()!=WL_CONNECTED){
    wifiWasDown = true;
    unsigned long noww = millis();
    if(noww - lastWifiTry > 8000){
      lastWifiTry = noww;
      wl_status_t st = (wl_status_t)WiFi.status();
      if(st==WL_DISCONNECTED || st==WL_CONNECT_FAILED ||
         st==WL_NO_SSID_AVAIL || st==WL_IDLE_STATUS){
        wifiIdx = (wifiIdx + 1) % WIFI_NET_COUNT;
        WiFi.disconnect();
        WiFi.begin(wifiNets[wifiIdx].ssid, wifiNets[wifiIdx].pass);
      }
    }
  } else if(wifiWasDown){
    wifiWasDown = false;
    pickBroker();
  }

  if(!mqtt.connected()){
    unsigned long nowr = millis();
    if(nowr - lastReconnect > 1000){ lastReconnect = nowr; tryConnectMQTT(); }
  } else {
    mqtt.loop();
  }

  unsigned long nowu = micros();
  if((unsigned long)(nowu - lastCtrl) >= CTRL_US){
    lastCtrl += CTRL_US;
    if((unsigned long)(micros() - lastCtrl) > CTRL_US*4) lastCtrl = micros();
    updateAttitude();
    controlStep();
  }

  unsigned long now = millis();

  if(armed && flyMode && flyBase >= BASE_CUTOFF){
    if(!failsafe && (now - lastFlyCmd > FS_TIMEOUT_MS)){
      failsafe = true;
      lastFsStep = now;
      cmdRoll = 0; cmdPitch = 0; flyYaw = 0;
      Serial.println("!! FAILSAFE: link pierdut, coborare controlata");
    }
    if(failsafe && (now - lastFsStep >= FS_STEP_MS)){
      lastFsStep += FS_STEP_MS;
      flyBase -= FS_STEP_PCT;
      if(flyBase < BASE_CUTOFF){
        armed = false; flyMode = false; failsafe = false; flyBase = 0;
        resetPID(); allMin();
        Serial.println("!! FAILSAFE: jos, dezarmat");
      }
    }
  } else if(failsafe && (!armed || !flyMode)){
    failsafe = false;
  }

  if(mqtt.connected() && now - lastImuPub >= 100){
    lastImuPub = now;
    char p[200];
    snprintf(p,sizeof(p),
      "{\"roll\":%.1f,\"pitch\":%.1f,\"compR\":%.1f,\"compP\":%.1f,\"rRate\":%.1f,\"pRate\":%.1f,\"yRate\":%.1f}",
      AngleRoll, AnglePitch, compRoll, compPitch, RateRoll, RatePitch, RateYaw);
    mqtt.publish("drona/telemetrie/imu", p);
  }

  if(mqtt.connected() && now - lastMotPub >= 200){
    lastMotPub = now;
    char p[260];
    snprintf(p,sizeof(p),
      "{\"m\":[%d,%d,%d,%d],\"armed\":%s,\"escCal\":%s,\"imuCal\":%s,\"fly\":%s,\"base\":%d,\"calMode\":%s,\"maxPct\":%d,\"gain\":%.2f,\"fs\":%s}",
      (int)MotorOut[0],(int)MotorOut[1],(int)MotorOut[2],(int)MotorOut[3],
      armed?"true":"false", escCalibrated?"true":"false", imuCalibrated?"true":"false",
      flyMode?"true":"false", flyBase, calMode?"true":"false", maxPct, stabGain,
      failsafe?"true":"false");
    mqtt.publish("drona/telemetrie/motoare", p);
  }

  if(mqtt.connected() && now - lastDbg >= DBG_MS){
    lastDbg = now;
    int mp[4];
    for(int i=0;i<4;i++) mp[i] = ((int)MotorOut[i] <= MIN_US) ? 0 : ((int)MotorOut[i]-MIN_US)/10;
    char p[720];
    snprintf(p,sizeof(p),
      "{\"t\":%lu"
      ",\"cR\":%.2f,\"cP\":%.2f,\"aR\":%.2f,\"aP\":%.2f"
      ",\"gR\":%.2f,\"gP\":%.2f,\"gY\":%.2f,\"vR\":%.2f,\"vP\":%.2f"
      ",\"dRr\":%.1f,\"dRp\":%.1f,\"dRy\":%.1f"
      ",\"oR\":%.1f,\"oP\":%.1f,\"oY\":%.1f"
      ",\"Pp\":%.1f,\"Ip\":%.1f,\"Dp\":%.1f"
      ",\"us\":[%d,%d,%d,%d],\"mp\":[%d,%d,%d,%d]"
      ",\"base\":%d,\"armed\":%s,\"fly\":%s,\"imuCal\":%s,\"fs\":%s}",
      now,
      compRoll, compPitch, AngleRoll, AnglePitch,
      RateRoll, RatePitch, RateYaw, vibRoll, vibPitch,
      DesiredRateRoll, DesiredRatePitch, DesiredRateYaw,
      InputRoll, InputPitch, InputYaw,
      dPtermP, dItermP, dDtermP,
      (int)MotorOut[0],(int)MotorOut[1],(int)MotorOut[2],(int)MotorOut[3],
      mp[0],mp[1],mp[2],mp[3],
      flyBase, armed?"true":"false", flyMode?"true":"false", imuCalibrated?"true":"false",
      failsafe?"true":"false");
    mqtt.publish("drona/telemetrie/debug", p);
  }

  if(mqtt.connected() && now - lastTune >= 1000){ lastTune = now; publishTune(); }

  // ===== VERIFICARE IMU + WiFi (roteste drona cu mana si citeste) =====
  if(now - lastDiag >= 500){
    lastDiag = now;
    bool w = (WiFi.status()==WL_CONNECTED);
    Serial.printf("IMU cP:%+6.1f cR:%+6.1f (aP:%+6.1f aR:%+6.1f) gP:%+6.1f gR:%+6.1f gY:%+6.1f | WiFi:%s ip:%s mqtt:%s\n",
      compPitch, compRoll, AnglePitch, AngleRoll, RatePitch, RateRoll, RateYaw,
      w?"OK":"DOWN", w?WiFi.localIP().toString().c_str():"-", mqtt.connected()?"OK":"DOWN");
  }
}
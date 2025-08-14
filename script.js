
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const calibBtn = document.getElementById('calibBtn');
const statusEl = document.getElementById('status');
const playback = document.getElementById('playback');
const results = document.getElementById('results');

const API_VAD = '/api/vad';

const CALIB_KEY = 'voz_emociones_calib_vad_es';

function setBar(id, v01){ const el=document.getElementById(id); el && (el.style.width = `${Math.round(Math.max(0, Math.min(1, v01))*100)}%`); }
function setText(id, text){ const el=document.getElementById(id); el && (el.textContent = text); }
function pct(x){ return `${Math.round(x*100)}%`; }

let mediaRecorder, chunks = [], stream;
let isCalibrating = false;

function getCalib(){ try{ return JSON.parse(localStorage.getItem(CALIB_KEY)||'null'); } catch{ return null; } }
function setCalib(obj){ localStorage.setItem(CALIB_KEY, JSON.stringify(obj)); }

calibBtn.addEventListener('click', ()=>{
  isCalibrating = !isCalibrating;
  calibBtn.textContent = isCalibrating ? 'Calibrando… (habla neutral)' : 'Calibrar neutralidad';
  statusEl.textContent = isCalibrating ? 'Modo calibración: habla en tono neutral y luego Detener.' : 'Micrófono: sin grabar';
});

startBtn.addEventListener('click', async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mt = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/ogg';
    mediaRecorder = new MediaRecorder(stream, { mimeType: mt });
    chunks = [];

    mediaRecorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    mediaRecorder.onstart = () => {
      statusEl.textContent = isCalibrating ? 'Grabando (calibración)…' : 'Grabando…';
      startBtn.disabled = true; stopBtn.disabled = false; calibBtn.disabled = true;
    };
    mediaRecorder.start();
  } catch (e) {
    console.error(e);
    alert('No se pudo acceder al micrófono: ' + e.message);
  }
});

stopBtn.addEventListener('click', async () => {
  if (!mediaRecorder) return;
  mediaRecorder.onstop = async () => {
    const blob = new Blob(chunks, { type: mediaRecorder.mimeType });
    const url = URL.createObjectURL(blob);
    playback.src = url; playback.classList.remove('hidden');
    statusEl.textContent = 'Procesando…';

    try {
      const arrbuf = await blob.arrayBuffer();
      const tmpCtx = new (window.AudioContext || window.webkitAudioContext)();
      const decoded = await tmpCtx.decodeAudioData(arrbuf.slice(0));
      const mono = toMono(decoded);
      const resampled = resampleLinear(mono, decoded.sampleRate, 16000);

      if (isCalibrating){
        const A = analyzeProsody(resampled.data, resampled.sampleRate);
        setCalib({ f0Mean: A.f0Mean||0, rmsMean: A.rmsMean||0, v:0.5, a:0.5, d:0.5 });
        statusEl.textContent = 'Calibración guardada.';
        isCalibrating = false;
        calibBtn.textContent = 'Calibrar neutralidad';
      } else {
        // Call VAD model (HF) with WAV16k mono
        const wavBytes = encodeWavMono16k(resampled.data, resampled.sampleRate);
        let val=0.5, aro=0.5, dom=0.5;
        try {
          const r = await fetch(API_VAD, { method:'POST', headers:{'Content-Type':'application/octet-stream'}, body: wavBytes });
          if (r.ok){
            const j = await r.json();
            val = j.valence ?? 0.5;
            aro = j.arousal ?? 0.5;
            dom = j.dominance ?? 0.5;
          } else if (r.status === 501){
            statusEl.textContent = 'Falta HF_TOKEN para VAD. Mostrando solo prosodia local.';
          }
        } catch(_) { /* ignore network errors */ }

        // Local prosody (for derived states)
        const A = analyzeProsody(resampled.data, resampled.sampleRate);

        // Optional Spanish calibration / blending
        const calib = getCalib();
        if (calib){
          // small pull toward calibrated neutral
          const alpha = 0.2;
          val = (1-alpha)*val + alpha*(calib.v ?? 0.5);
          aro = (1-alpha)*aro + alpha*(calib.a ?? 0.5);
          dom = (1-alpha)*dom + alpha*(calib.d ?? 0.5);
        }

        // Render VAD
        setBar('valenciaBar', val); setText('valenciaVal', val.toFixed(2));
        setBar('arousalBar', aro);  setText('arousalVal', aro.toFixed(2));
        setBar('dominanceBar', dom);setText('dominanceVal', dom.toFixed(2));

        // Derived states (combine VAD from model + prosody)
        const seguridad = clamp01( 0.55*dom + 0.25*val + 0.20*(1 - Math.abs(aro - 0.6)) );
        const inseguridad = clamp01( 0.5*(1-dom) + 0.3*(1-val) + 0.2*(A.pauseRatio||0) );
        const nerviosismo = clamp01( 0.55*aro + 0.25*n01(A.jitter||0, 0.005, 0.06) + 0.20*(1-dom) );

        renderLocal(A);
        setBar('seguridadBar', seguridad); setText('seguridadVal', pct(seguridad));
        setBar('inseguridadBar', inseguridad); setText('inseguridadVal', pct(inseguridad));
        setBar('nerviosismoBar', nerviosismo); setText('nerviosismoVal', pct(nerviosismo));
        results.classList.remove('hidden');
        statusEl.textContent = 'Listo.';
      }
    } catch (e) {
      console.error(e);
      statusEl.textContent = 'Error al procesar audio.';
      alert('Error: ' + e.message);
    } finally {
      stream.getTracks().forEach(t => t.stop());
      startBtn.disabled = false; stopBtn.disabled = true; calibBtn.disabled = false;
    }
  };
  mediaRecorder.stop();
});

// ===== Helpers: DSP + WAV + Local prosody (ligero) =====
function toMono(audioBuffer){
  if (audioBuffer.numberOfChannels === 1) return audioBuffer;
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.getChannelData(1);
  const out = new Float32Array(audioBuffer.length);
  for (let i=0;i<audioBuffer.length;i++){ out[i]=(ch0[i]+ch1[i])/2; }
  return { getChannelData:()=>out, length: out.length, sampleRate: audioBuffer.sampleRate, numberOfChannels:1 };
}

function resampleLinear(audio, srcRate, targetRate){
  const data = audio.getChannelData ? audio.getChannelData(0) : audio;
  if (srcRate === targetRate) return { data, sampleRate: srcRate };
  const ratio = targetRate / srcRate;
  const outLen = Math.round(data.length * ratio);
  const out = new Float32Array(outLen);
  for (let i=0;i<outLen;i++){
    const srcIndex = i / ratio;
    const i0 = Math.floor(srcIndex);
    const i1 = Math.min(i0+1, data.length-1);
    const t = srcIndex - i0;
    out[i] = data[i0]*(1-t) + data[i1]*t;
  }
  return { data: out, sampleRate: targetRate };
}

function encodeWavMono16k(float32Array, sampleRate){
  const sr = sampleRate || 16000;
  const data = float32Array;
  const bytesPerSample = 2, blockAlign = 2, byteRate = sr * blockAlign;
  const buffer = new ArrayBuffer(44 + data.length * bytesPerSample);
  const view = new DataView(buffer);
  function writeString(off, s){ for (let i=0;i<s.length;i++) view.setUint8(off+i, s.charCodeAt(i)); }
  function floatTo16BitPCM(off, input){
    for (let i=0;i<input.length;i++, off+=2){
      let s = Math.max(-1, Math.min(1, input[i]));
      s = s < 0 ? s * 0x8000 : s * 0x7FFF;
      view.setInt16(off, s, true);
    }
  }
  writeString(0,'RIFF'); view.setUint32(4, 36 + data.length*bytesPerSample, true);
  writeString(8,'WAVE'); writeString(12,'fmt '); view.setUint32(16,16,true);
  view.setUint16(20,1,true); view.setUint16(22,1,true); view.setUint32(24,sr,true);
  view.setUint32(28,byteRate,true); view.setUint16(32,blockAlign,true); view.setUint16(34,16,true);
  writeString(36,'data'); view.setUint32(40, data.length*bytesPerSample, true);
  floatTo16BitPCM(44, data);
  return new Blob([buffer], { type:'audio/wav' });
}

function analyzeProsody(samples, sr){
  const frameMs = 20, hopMs = 10;
  const frameSize = Math.round(sr * frameMs/1000);
  const hop = Math.round(sr * hopMs/1000);
  const frames = [];
  for (let i=0;i+frameSize<=samples.length;i+=hop){ frames.push(samples.subarray(i, i+frameSize)); }
  const rmsAll = frames.map(rms);
  const rmsMedian = median(rmsAll);
  const thresh = Math.max(0.02, rmsMedian*0.6);
  const voiced = rmsAll.map(v=> v > thresh);

  const f0s = frames.map((f,i)=> voiced[i] ? (estimateF0ACF(f, sr)) : null);
  const f0Valid = f0s.filter(x => x && isFinite(x) && x>40 && x<320);
  const f0Mean = mean(f0Valid);
  const f0Std = std(f0Valid);
  const rmsVoiced = rmsAll.filter((_,i)=>voiced[i]);
  const jitter = calcJitter(f0s);
  const shimmer = calcShimmer(rmsVoiced);
  const pauseRatio = 1 - (rmsVoiced.length / frames.length);
  const rmsMean = mean(rmsVoiced)||0;
  const rmsStd = std(rmsVoiced)||0;

  return { f0Mean, f0Std, jitter, shimmer, pauseRatio, rmsMean, rmsStd };
}

// Rendering local prosody + derived will be set after VAD call
function renderLocal(A){
  const grid = document.getElementById('metrics');
  grid.innerHTML = '';
  const items = [
    ['F0 medio (Hz)', (A.f0Mean||0).toFixed(1)],
    ['F0 σ (Hz)', (A.f0Std||0).toFixed(1)],
    ['Jitter (rel.)', (A.jitter||0).toFixed(3)],
    ['Shimmer (rel.)', (A.shimmer||0).toFixed(3)],
    ['Pausa (%)', Math.round((A.pauseRatio||0)*100)+'%'],
    ['RMS medio', (A.rmsMean||0).toFixed(3)],
    ['RMS σ', (A.rmsStd||0).toFixed(3)],
  ];
  for (const [k,v] of items){
    const div = document.createElement('div'); div.className='metric card';
    div.innerHTML = `<span>${k}</span><div><strong>${v}</strong></div>`;
    grid.appendChild(div);
  }
}

// DSP helpers
function rms(frame){ let s=0; for (let i=0;i<frame.length;i++){ const x=frame[i]; s+=x*x; } return Math.sqrt(s/frame.length); }
function mean(a){ if (!a || !a.length) return 0; return a.reduce((x,y)=>x+y,0)/a.length; }
function std(a){ if (!a || a.length<2) return 0; const m=mean(a); return Math.sqrt(a.reduce((s,x)=>s+(x-m)*(x-m),0)/(a.length-1)); }
function median(a){ if (!a || !a.length) return 0; const b=[...a].sort((x,y)=>x-y); const mid=Math.floor(b.length/2); return b.length%2?b[mid]:(b[mid-1]+b[mid])/2; }
function clamp01(x){ return Math.max(0, Math.min(1, x)); }
function n01(x, lo, hi){ const xc=Math.max(lo, Math.min(hi, x)); return (xc-lo)/(hi-lo); }
function estimateF0ACF(frame, sr){
  const minLag = Math.max(Math.floor(sr/320), 2);
  const maxLag = Math.min(Math.floor(sr/40), frame.length-2);
  let bestLag=-1, bestR=0; let energy=0;
  for (let i=0;i<frame.length;i++) energy+=frame[i]*frame[i];
  if (energy<1e-6) return null;
  for (let lag=minLag; lag<=maxLag; lag++){
    let sum=0; for (let i=0;i+lag<frame.length;i++) sum+=frame[i]*frame[i+lag];
    const r = sum/energy; if (r>bestR){ bestR=r; bestLag=lag; }
  }
  if (bestR<0.3 || bestLag<=0) return null;
  return sr / bestLag;
}
function calcJitter(f0s){
  const seq = f0s.filter(x=>x && isFinite(x));
  if (seq.length<3) return 0;
  let diffs=0, count=0; for (let i=1;i<seq.length;i++){ diffs+=Math.abs(seq[i]-seq[i-1]); count++; }
  const m = mean(seq); if (!m) return 0; return (diffs/count)/m;
}
function calcShimmer(rmsSeq){
  if (!rmsSeq || rmsSeq.length<3) return 0;
  let diffs=0; for (let i=1;i<rmsSeq.length;i++){ diffs+=Math.abs(rmsSeq[i]-rmsSeq[i-1]); }
  const m = mean(rmsSeq); if (!m) return 0; return (diffs/(rmsSeq.length-1))/m;
}


const PRIMARY = "tiantiaf/wavlm-large-msp-podcast-emotion-dim";
const FALLBACK = "audeering/wav2vec2-large-robust-12-ft-emotion-msp-dim";

async function callHF(model, audioBuf){
  const r = await fetch(`https://api-inference.huggingface.co/models/${model}`, {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + process.env.HF_TOKEN,
      'Content-Type': 'application/octet-stream'
    },
    body: audioBuf
  });
  if (!r.ok){
    const t = await r.text();
    throw new Error(`HF ${model} error ${r.status}: ${t}`);
  }
  const data = await r.json();
  // Expected format: [{label:'arousal', score:...}, {label:'dominance', ...}, {label:'valence', ...}]
  const map = {};
  if (Array.isArray(data)){
    for (const item of data){
      if (item && item.label) map[item.label.toLowerCase()] = item.score;
    }
  } else if (data && data.dimensional){
    // in case model returns an object
    Object.assign(map, data.dimensional);
  }
  const val = Number(map.valence ?? map.valencia ?? 0);
  const aro = Number(map.arousal ?? map.activacion_arousal ?? 0);
  const dom = Number(map.dominance ?? map.dominancia ?? 0);
  return { valence: val, arousal: aro, dominance: dom, raw: data };
}

module.exports = async (req, res) => {
  if (req.method !== 'POST'){
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!process.env.HF_TOKEN){
    return res.status(501).json({ error: 'HF_TOKEN not configured' });
  }
  try {
    // Read raw body
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const audioBuf = Buffer.concat(chunks);
    if (!audioBuf?.length) return res.status(400).json({ error: 'Empty body' });

    let out;
    try {
      out = await callHF(PRIMARY, audioBuf);
    } catch (e) {
      // try fallback model
      out = await callHF(FALLBACK, audioBuf);
    }
    return res.status(200).json({ ok: true, ...out });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};

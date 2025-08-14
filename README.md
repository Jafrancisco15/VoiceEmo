# VAD (Valencia/Arousal/Dominancia) para Español — Vercel

Este paquete añade un endpoint `/api/vad` que consulta un **modelo dimensional** (Valence/Arousal/Dominance) de Hugging Face y lo integra en tu web.
Funciona con **WAV 16 kHz mono** que se genera en el navegador.

## Modelos usados (config por defecto)
- `tiantiaf/wavlm-large-msp-podcast-emotion-dim` → devuelve Valence/Arousal/Dominance (0..1). *(Reciente, basado en WavLM Large; entrenado en MSP-Podcast)*
- Fallback: `audeering/wav2vec2-large-robust-12-ft-emotion-msp-dim` → también V/A/D (0..1).

> Nota: ambos están entrenados en **MSP-Podcast** (inglés), pero la salida es dimensional y suele transferir a otros idiomas. Para óptimo rendimiento en español, lo ideal es **ajustar/entrenar** con corpus ES (p. ej., EMOVOME) y usar este endpoint solo como baseline.

## Pasos
1. Copia `api/vad.js`, `index.html`, `styles.css`, `script.js` a tu proyecto Vercel.
2. En Vercel → Project → **Settings → Environment Variables**, agrega:
   - `HF_TOKEN` = tu token de Hugging Face.
3. Deploy (si puedes, con **Clear build cache**).
4. Abre la página, graba, y verás el bloque **Dimensional (VAD)** con barras de **Valencia / Arousal / Dominancia**.

## Ajustes
- En cliente (`script.js`), puedes activar **calibración por hablante**: “Calibrar neutralidad”.
- Puedes mezclar VAD del modelo con prosodia local (promedio 50/50) o cambiar pesos.

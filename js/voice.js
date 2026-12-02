const DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const END_WORDS = [null, "一", "二", "三", "四", "五"];

export const OPENING_CUES = ["十", "九", "八", "七", "六", "五", "四", "三", "二", "一", "開始"];

export function numberToChinese(value) {
  const number = Math.max(0, Math.floor(value));
  if (number < 10) return DIGITS[number];
  if (number < 20) return `十${number === 10 ? "" : DIGITS[number - 10]}`;
  if (number < 100) {
    const tens = Math.floor(number / 10);
    const ones = number % 10;
    return `${DIGITS[tens]}十${ones ? DIGITS[ones] : ""}`;
  }
  if (number < 1000) {
    const hundreds = Math.floor(number / 100);
    const rest = number % 100;
    const head = `${DIGITS[hundreds]}百`;
    if (rest === 0) return head;
    if (rest < 10) return `${head}零${DIGITS[rest]}`;
    if (rest < 20) return `${head}一${numberToChinese(rest)}`;
    return head + numberToChinese(rest);
  }
  return String(number);
}

export function countPhrase(value) {
  const number = Math.max(0, Math.floor(value));
  if (number === 0) return "沒有計到";
  return `${numberToChinese(number)}下`;
}

export function cueForRemaining(remainingMs, lastSpoken) {
  if (remainingMs <= 0) return { done: true, speak: "停", second: 0 };
  const second = Math.ceil(remainingMs / 1000);
  if (second <= 5 && second >= 1 && second !== lastSpoken) {
    return { done: false, speak: END_WORDS[second], second };
  }
  return { done: false, speak: null, second: lastSpoken };
}

const CLIP_FILE = {
  "零": "ling.wav",
  "一": "yi.wav",
  "二": "er.wav",
  "三": "san.wav",
  "四": "si.wav",
  "五": "wu.wav",
  "六": "liu.wav",
  "七": "qi.wav",
  "八": "ba.wav",
  "九": "jiu.wav",
  "十": "shi.wav",
  "百": "bai.wav",
  "下": "xia.wav",
  "開始": "kaishi.wav",
  "停": "ting.wav",
  "沒有計到": "none.wav",
};

export function soundParts(text) {
  if (!text) return [];
  if (CLIP_FILE[text]) return [text];
  return [...text].filter((part) => CLIP_FILE[part]);
}

const canPlay = typeof window !== "undefined" && !!(window.AudioContext || window.webkitAudioContext);
let context = null;
let decoded = null;
let loading = null;
let sources = [];
let playToken = 0;

const clipData = canPlay
  ? Promise.all(Object.entries(CLIP_FILE).map(async ([word, file]) => {
    const response = await fetch(new URL(`../sounds/${file}?v=20261203c`, import.meta.url));
    if (!response.ok) throw new Error(`missing sound ${file}`);
    return [word, await response.arrayBuffer()];
  }))
  : null;

export function unlockSound() {
  if (!canPlay) return null;
  const session = navigator.audioSession;
  if (session) {
    try { session.type = "playback"; } catch { /* 這支瀏覽器不讓網頁自行開聲 */ }
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!context) context = new AudioCtx();
  if (context.state === "suspended") context.resume();
  const silent = context.createBuffer(1, 1, context.sampleRate);
  const primer = context.createBufferSource();
  primer.buffer = silent;
  primer.connect(context.destination);
  try { primer.start(); } catch { /* already started */ }
  warmSounds();
  return context;
}

export function prepareSpeech() {
  unlockSound();
}

function warmSounds() {
  if (!context) return null;
  if (decoded) return Promise.resolve(decoded);
  if (!loading) {
    loading = clipData.then((entries) => Promise.all(entries.map(async ([word, bytes]) => {
      const copy = bytes.slice(0);
      const audio = await context.decodeAudioData(copy);
      return [word, audio];
    }))).then((entries) => {
      decoded = new Map(entries);
      return decoded;
    });
  }
  return loading;
}

export function speak(text) {
  const parts = soundParts(text);
  if (!parts.length) return;
  const token = ++playToken;
  stopSources();
  const ctx = unlockSound();
  if (!ctx) {
    speakWithSystem(text);
    return;
  }
  warmSounds().then((clips) => {
    if (token !== playToken || !clips) return;
    let when = ctx.currentTime + 0.02;
    for (const part of parts) {
      const buffer = clips.get(part);
      if (!buffer) continue;
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      gain.gain.value = 0.95;
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(ctx.destination);
      source.start(when);
      sources.push(source);
      when += buffer.duration + 0.06;
    }
  }).catch((error) => {
    console.error(error);
    if (token === playToken) speakWithSystem(text);
  });
}

function speakWithSystem(text) {
  const synth = window.speechSynthesis;
  if (!synth || !text) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "zh-TW";
  utterance.rate = 1.05;
  synth.resume();
  synth.speak(utterance);
}

function stopSources() {
  for (const source of sources) {
    try { source.stop(); } catch { /* already finished */ }
  }
  sources = [];
}

export function stopSpeech() {
  playToken += 1;
  stopSources();
  window.speechSynthesis?.cancel();
}

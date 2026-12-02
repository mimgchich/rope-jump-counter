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

export function prepareSpeech() {
  const synth = window.speechSynthesis;
  if (!synth) return;
  synth.getVoices();
}

let activeUtterance = null;
let pendingSpeech = 0;

export function speak(text) {
  const synth = window.speechSynthesis;
  if (!synth || !text) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "zh-TW";
  utterance.rate = text.length > 4 ? 1 : 1.08;
  const voices = synth.getVoices();
  const voice = voices.find((item) => item.lang.toLowerCase().replace("_", "-").startsWith("zh-tw"))
    || voices.find((item) => item.lang.toLowerCase().startsWith("zh"));
  if (voice) utterance.voice = voice;
  activeUtterance = utterance;
  synth.resume();
  synth.cancel();
  window.clearTimeout(pendingSpeech);
  pendingSpeech = window.setTimeout(() => {
    synth.resume();
    synth.speak(utterance);
  }, 50);
}

export function stopSpeech() {
  window.clearTimeout(pendingSpeech);
  pendingSpeech = 0;
  window.speechSynthesis?.cancel();
}

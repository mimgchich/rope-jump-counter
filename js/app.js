import { FootStepCounter, JumpCounter } from "./jump-counter.js?v=20261203n";
import { ropeHop } from "./motion.js";
import { OPENING_CUES, countPhrase, cueForRemaining, planCue, prepareSpeech, resultLine, speak, stopSpeech, unlockSound } from "./voice.js?v=20261203m";

const VISION_VERSION = "1.2.3";
const WASM_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VERSION}/wasm`;
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const SETTINGS_KEY = "rope-settings";
const BEST_KEY = "rope-best";
const SENSITIVITY = [0.0423, 0.0317, 0.0211, 0.0159, 0.0117];
const SENSITIVITY_LABELS = ["很低", "較低", "標準", "較高", "很高"];
const FALLBACK_CONNECTIONS = [
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31],
  [24, 26], [26, 28], [28, 30], [30, 32],
];

const app = document.querySelector("#app");
const stage = document.querySelector("#stage");
const video = document.querySelector("#camera");
const flash = document.querySelector("#flash");
const welcome = document.querySelector("#welcome");
const welcomeError = document.querySelector("#welcome-error");
const hud = document.querySelector("#hud");
const settingsPanel = document.querySelector("#settings");
const countdownEl = document.querySelector("#countdown");
const statusPill = document.querySelector("#status");
const statusText = document.querySelector("#status-text");
const countEl = document.querySelector("#count");
const countWrap = document.querySelector("#count-wrap");
const meterFill = document.querySelector("#meter-fill");
const hint = document.querySelector("#hint");
const elapsedEl = document.querySelector("#elapsed");
const paceEl = document.querySelector("#pace");
const averageEl = document.querySelector("#average");
const bestEl = document.querySelector("#best");
const scoreCard = document.querySelector(".score-card");
const plansEl = document.querySelector("#plans");
const welcomePlans = document.querySelector("#welcome-plans");
const runControls = document.querySelector("#run-controls");
const timeLabel = document.querySelector("#time-label");
const startBtn = document.querySelector("#start-btn");
const resetBtn = document.querySelector("#reset-btn");
const openBtn = document.querySelector("#open-camera");
const demoBtn = document.querySelector("#demo-btn");
const reloadBtn = document.querySelector("#reload-btn");
const flipBtn = document.querySelector("#flip-btn");
const settingsBtn = document.querySelector("#settings-btn");
const settingsDone = document.querySelector("#settings-done");
const sensInput = document.querySelector("#sens");
const sensLabel = document.querySelector("#sens-label");
const soundInput = document.querySelector("#sound");
const vibrateInput = document.querySelector("#vibrate");
const manualBtn = document.querySelector("#manual-btn");
const fpsEl = document.querySelector("#fps");
const ctx = stage.getContext("2d", { alpha: false });
const detectCanvas = document.createElement("canvas");
const detectCtx = detectCanvas.getContext("2d", { alpha: false });

const counter = new JumpCounter();
const footCounter = new FootStepCounter();
const FOOT_SENSITIVITY_GAIN = 6;
const session = {
  mode: "welcome",
  phase: "idle",
  startedAt: 0,
  accumulated: 0,
  demoT0: 0,
  demoDone: false,
  demoStopped: false,
  style: "single",
  multiplier: 1,
  durationMs: 0,
  planLabel: "",
  lastSpokenSecond: null,
  announceTimer: 0,
};

let settings = loadSettings();
let stream = null;
let cameras = [];
let cameraIndex = 0;
let mirror = true;
let landmarker = null;
let poseConnections = null;
let modelError = null;
let latest = { level: 0, ready: false, airborne: false, count: 0 };
let tracking = { lost: true, feetOk: false, scale: 0, seenAt: 0 };
let jumpTimes = [];
let countdownToken = 0;
let looping = false;
let lastVideoTime = -1;
let lastTimestamp = 0;
let lastLandmarks = null;
let detectTimes = [];
let lastFpsUi = 0;
let wakeLock = null;
let startingPlan = false;

video.playsInline = true;
video.muted = true;

applySettings(false);
renderBest();
resize();
new ResizeObserver(resize).observe(app);

const landmarkerReady = loadLandmarker()
  .then((created) => {
    landmarker = created.landmarker;
    poseConnections = created.connections;
  })
  .catch((error) => {
    console.error(error);
    modelError = error;
  });

reloadBtn.addEventListener("click", reloadApp);
openBtn.addEventListener("click", () => openCamera());
demoBtn.addEventListener("click", () => {
  if (settings.sound) ensureAudio();
  startDemo();
});
startBtn.addEventListener("click", onPrimary);
resetBtn.addEventListener("click", () => {
  if (session.phase === "result") {
    cancelTest();
    return;
  }
  cancelCountdown();
  if (session.mode === "demo") {
    startDemo();
    return;
  }
  resetCounting();
});
plansEl.addEventListener("click", onPlanClick);
welcomePlans.addEventListener("click", onPlanClick);
flipBtn.addEventListener("click", flipCamera);
settingsBtn.addEventListener("click", () => setSettingsOpen(settingsPanel.hidden));
settingsDone.addEventListener("click", () => setSettingsOpen(false));
sensInput.addEventListener("input", () => {
  settings.sensitivity = Number(sensInput.value);
  applySettings(true);
});
soundInput.addEventListener("change", () => {
  settings.sound = soundInput.checked;
  saveSettings();
  if (settings.sound) ensureAudio();
});
vibrateInput.addEventListener("change", () => {
  settings.vibrate = vibrateInput.checked;
  saveSettings();
});
manualBtn.addEventListener("click", () => {
  const times = session.multiplier || 1;
  for (let index = 0; index < times; index += 1) activeCounter().addManual();
  onJump(performance.now());
});

window.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  if (hud.hidden) return;
  if (event.code === "Space") {
    event.preventDefault();
    onPrimary();
  } else if (event.key === "r" || event.key === "R") {
    resetBtn.click();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && session.phase === "running") requestWakeLock();
});

window.addEventListener("pagehide", stopStream);

if (new URLSearchParams(location.search).has("demo")) startDemo();

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    return {
      sensitivity: clamp(Number(saved.sensitivity ?? 3), 1, 5),
      sound: saved.sound !== false,
      vibrate: saved.vibrate !== false,
    };
  } catch {
    return { sensitivity: 3, sound: true, vibrate: true };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode */
  }
}

function applySettings(persist) {
  const level = clamp(settings.sensitivity, 1, 5);
  settings.sensitivity = level;
  sensInput.value = String(level);
  sensLabel.textContent = SENSITIVITY_LABELS[level - 1];
  soundInput.checked = settings.sound;
  vibrateInput.checked = settings.vibrate;
  counter.setSensitivity(SENSITIVITY[level - 1]);
  footCounter.setSensitivity(SENSITIVITY[level - 1] * FOOT_SENSITIVITY_GAIN);
  if (persist) saveSettings();
}

function readBest() {
  try {
    return Number(localStorage.getItem(BEST_KEY) || 0);
  } catch {
    return 0;
  }
}

function renderBest(best = readBest()) {
  if (session.planLabel && session.mode === "live" && session.phase !== "idle") {
    bestEl.textContent = session.planLabel;
    return;
  }
  bestEl.textContent = best > 0 ? `最高 ${best} 下` : "還沒有紀錄";
}

function rememberBest(count) {
  if (session.mode !== "live" || count <= 0) return;
  const best = Math.max(readBest(), count);
  try {
    localStorage.setItem(BEST_KEY, String(best));
  } catch {
    /* ignore */
  }
  renderBest(best);
}

async function loadLandmarker() {
  const { FilesetResolver, PoseLandmarker } = await import(
    `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VERSION}`
  );
  const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
  const options = {
    runningMode: "VIDEO",
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  };
  try {
    const created = await PoseLandmarker.createFromOptions(fileset, {
      ...options,
      baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
    });
    return { landmarker: created, connections: PoseLandmarker.POSE_CONNECTIONS };
  } catch (error) {
    console.warn(error);
    const created = await PoseLandmarker.createFromOptions(fileset, {
      ...options,
      baseOptions: { modelAssetPath: MODEL_URL, delegate: "CPU" },
    });
    return { landmarker: created, connections: PoseLandmarker.POSE_CONNECTIONS };
  }
}

function onPlanClick(event) {
  const button = event.target.closest("button[data-seconds]");
  if (!button) return;
  startPlan(button.dataset.style, Number(button.dataset.seconds), button);
}

async function openCamera(triggerButton) {
  showError("");
  if (!window.isSecureContext) {
    showError("請用 localhost 或 https 開啟，瀏覽器才會允許攝影機。");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    showError("這個瀏覽器不能使用攝影機。請改用 Chrome 或 Safari。");
    return;
  }

  const trigger = triggerButton || (welcome.hidden ? startBtn : openBtn);
  const triggerLabel = trigger.textContent;
  trigger.disabled = true;
  trigger.textContent = "開啟中…";
  try {
    await startStream({
      facingMode: "user",
      width: { ideal: 720 },
      height: { ideal: 1280 },
      frameRate: { ideal: 30, max: 30 },
    });
    cameras = await listCameras();
    const currentId = stream?.getVideoTracks()[0]?.getSettings?.().deviceId;
    cameraIndex = Math.max(0, cameras.findIndex((device) => device.deviceId === currentId));
    session.mode = "live";
    session.demoStopped = true;
    cancelCountdown();
    resetCounting();
    showHud();
    ensureLoop();
    landmarkerReady.catch(() => {});
  } catch (error) {
    console.error(error);
    showError(cameraErrorMessage(error));
  } finally {
    trigger.disabled = false;
    if (trigger === startBtn) updateButtons();
    else trigger.textContent = triggerLabel;
  }
}

async function flipCamera() {
  if (cameras.length < 2) return;
  cameraIndex = (cameraIndex + 1) % cameras.length;
  try {
    await startStream({
      deviceId: { exact: cameras[cameraIndex].deviceId },
      width: { ideal: 720 },
      height: { ideal: 1280 },
      frameRate: { ideal: 30, max: 30 },
    });
  } catch (error) {
    console.error(error);
    showError(cameraErrorMessage(error));
  }
}

async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === "videoinput");
}

async function startStream(videoConstraints) {
  stopStream();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });
  } catch (error) {
    if (error?.name === "OverconstrainedError") {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
    } else {
      throw error;
    }
  }
  video.srcObject = stream;
  await video.play();
  updateMirror();
  updateChrome();
}

function stopStream() {
  if (!stream) return;
  for (const track of stream.getTracks()) track.stop();
  stream = null;
  video.srcObject = null;
}

function updateMirror() {
  const facingMode = stream?.getVideoTracks()[0]?.getSettings?.().facingMode;
  if (facingMode === "environment") mirror = false;
  else if (facingMode === "user") mirror = true;
  else mirror = cameraIndex === 0;
}

function cameraErrorMessage(error) {
  const name = error?.name || "";
  if (!window.isSecureContext) return "請用 localhost 或 https 開啟，瀏覽器才會允許攝影機。";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "需要攝影機權限。請在瀏覽器設定裡允許後再試一次。";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return "找不到可用的攝影機。";
  if (name === "NotReadableError" || name === "TrackStartError") return "攝影機正在被別的程式使用。";
  return "無法開啟攝影機，請再試一次。";
}

function startDemo() {
  cancelCountdown();
  delete document.documentElement.dataset.demoCount;
  resetCounting();
  session.mode = "demo";
  session.demoStopped = false;
  session.demoDone = false;
  session.phase = "running";
  session.demoT0 = performance.now();
  session.demoCursor = session.demoT0;
  session.startedAt = session.demoT0;
  showHud();
  ensureLoop();
}

function showHud() {
  welcome.hidden = true;
  hud.hidden = false;
  settingsBtn.hidden = false;
  updateChrome();
  updateButtons();
}

function activeCounter() {
  return session.style === "run" ? footCounter : counter;
}

function scoreCount() {
  return activeCounter().count * (session.multiplier || 1);
}

function planName(style, seconds) {
  const styleName = style === "run" ? "一廻旋跑步跳" : style === "double" ? "一跳二廻旋" : "一跳一廻旋併腳跳";
  const length = seconds === 120 ? "2分鐘" : seconds === 60 ? "1分鐘" : `${seconds}秒`;
  return `${styleName} · ${length}`;
}

async function ensureStream(triggerButton) {
  const live = stream?.getVideoTracks?.().some((track) => track.readyState === "live");
  if (live && video.srcObject) return true;
  await openCamera(triggerButton);
  return Boolean(stream);
}

async function startPlan(style, seconds, triggerButton) {
  if (startingPlan || session.phase === "countdown" || session.phase === "running") return;
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  startingPlan = true;
  prepareSpeech();
  try {
    const ready = await ensureStream(triggerButton);
    if (!ready) return;
    clearAnnouncements();
    const token = ++countdownToken;
    resetCounting();
    session.mode = "live";
    session.style = style === "double" ? "double" : style === "run" ? "run" : "single";
    session.multiplier = 1;
    session.durationMs = seconds * 1000;
    session.planLabel = planName(session.style, seconds);
    session.lastSpokenSecond = null;
    showHud();
    const started = await runOpeningCountdown(token);
    if (!started || token !== countdownToken) return;
    session.phase = "running";
    session.startedAt = performance.now();
    session.accumulated = 0;
    session.lastSpokenSecond = null;
    updateButtons();
    requestWakeLock();
  } finally {
    startingPlan = false;
  }
}

async function runOpeningCountdown(token) {
  session.phase = "countdown";
  updateButtons();
  const name = planCue(session.style, session.durationMs / 1000);
  showCountdown(name, false, true);
  await speak(name);
  if (token !== countdownToken) return false;
  const origin = performance.now();
  for (let index = 0; index < OPENING_CUES.length; index += 1) {
    const delay = origin + index * 1000 - performance.now();
    if (delay > 0) await sleep(delay);
    if (token !== countdownToken) return false;
    showCountdown(OPENING_CUES[index]);
    speak(OPENING_CUES[index]);
  }
  await sleep(350);
  if (token !== countdownToken) return false;
  hideCountdown();
  return true;
}

function watchTimer(now) {
  if (session.mode !== "live" || session.phase !== "running" || !session.durationMs) return;
  const remaining = session.durationMs - (now - session.startedAt);
  const cue = cueForRemaining(remaining, session.lastSpokenSecond);
  if (cue.done) {
    finishTest(now);
    return;
  }
  if (cue.speak) {
    session.lastSpokenSecond = cue.second;
    showCountdown(cue.speak);
    speak(cue.speak);
  } else if (cue.second == null || cue.second > 5) {
    hideCountdown();
  }
}

function finishTest(now) {
  if (session.phase === "result") return;
  session.accumulated = session.durationMs;
  session.clockAt = now;
  session.phase = "result";
  session.lastSpokenSecond = 0;
  hideCountdown();
  releaseWakeLock();
  stopStream();
  const total = scoreCount();
  renderCount(total, true);
  rememberBest(total);
  updateStats(now, true);
  updateButtons();
  speak("停");
  clearTimeout(session.announceTimer);
  session.announceTimer = setTimeout(() => {
    if (session.phase !== "result") return;
    const line = resultLine(total);
    showCountdown(line, false, true);
    speak(line).then(() => {
      session.announceTimer = setTimeout(() => {
        if (session.phase === "result") hideCountdown();
      }, 900);
    });
  }, 850);
}

function clearAnnouncements() {
  stopSpeech();
  clearTimeout(session.announceTimer);
  session.announceTimer = 0;
}

function cancelTest() {
  countdownToken += 1;
  clearAnnouncements();
  hideCountdown();
  resetCounting();
  session.phase = "idle";
  session.durationMs = 0;
  session.planLabel = "";
  updateButtons();
}

function updateChrome() {
  flipBtn.hidden = !(session.mode === "live" && cameras.length > 1);
}

function showError(message) {
  if (!welcome.hidden) {
    welcomeError.hidden = !message;
    welcomeError.textContent = message;
    return;
  }
  if (!message) {
    delete hint.dataset.lock;
    hint.hidden = true;
    return;
  }
  hint.dataset.lock = "error";
  hint.hidden = false;
  hint.textContent = message;
}

function setSettingsOpen(open) {
  settingsPanel.hidden = !open;
  settingsBtn.setAttribute("aria-pressed", open ? "true" : "false");
}

async function onPrimary() {
  if (session.mode !== "live") {
    await openCamera();
    return;
  }
  if (session.phase === "result") {
    await startPlan(session.style, session.durationMs / 1000);
    return;
  }
  if (session.phase === "countdown" || session.phase === "running") cancelTest();
}

function cancelCountdown() {
  countdownToken += 1;
  stopSpeech();
  hideCountdown();
  if (session.phase === "countdown") session.phase = "idle";
  updateButtons();
}

function pause() {
  if (session.phase !== "running") return;
  const now = performance.now();
  session.accumulated += now - session.startedAt;
  session.clockAt = now;
  session.phase = "paused";
  releaseWakeLock();
  updateButtons();
  updateStats(now, true);
}

function resume() {
  session.phase = "running";
  session.startedAt = performance.now();
  updateButtons();
  requestWakeLock();
}

function resetCounting() {
  counter.reset();
  footCounter.reset();
  counter.setSensitivity(SENSITIVITY[settings.sensitivity - 1]);
  footCounter.setSensitivity(SENSITIVITY[settings.sensitivity - 1] * FOOT_SENSITIVITY_GAIN);
  jumpTimes = [];
  latest = { level: 0, ready: false, airborne: false, count: 0 };
  tracking = { lost: true, feetOk: false, scale: 0, seenAt: 0 };
  session.phase = "idle";
  session.accumulated = 0;
  session.startedAt = 0;
  session.clockAt = 0;
  session.multiplier = 1;
  session.durationMs = 0;
  session.planLabel = "";
  session.lastSpokenSecond = null;
  hint.hidden = true;
  renderCount(0, false);
  updateStats(performance.now(), true);
  updateButtons();
  releaseWakeLock();
}

function updateButtons() {
  const choosing = session.mode === "live" && session.phase === "idle";
  const busy = session.mode === "live" && (session.phase === "countdown" || session.phase === "running");
  const result = session.mode === "live" && session.phase === "result";
  plansEl.hidden = !choosing;
  runControls.hidden = choosing;
  scoreCard.classList.toggle("is-choosing", choosing);
  resetBtn.hidden = busy;
  runControls.classList.toggle("is-single", busy);
  timeLabel.textContent = session.durationMs && session.mode === "live" && session.phase !== "idle" ? "剩餘" : "時間";
  resetBtn.textContent = result ? "重選時間" : "歸零";

  let label = "開始";
  if (session.mode !== "live") label = session.mode === "demo" && !session.demoDone ? "改用攝影機" : "開啟攝影機";
  else if (busy) label = "取消";
  else if (result) label = "再測一次";
  startBtn.textContent = label;
  startBtn.className = label === "取消" ? "btn btn-ghost" : "btn btn-primary";
  renderBest();
}

function onJump(now) {
  const total = scoreCount();
  renderCount(total, true);
  jumpTimes.push(now);
  flash.classList.remove("on");
  void flash.offsetWidth;
  flash.classList.add("on");
  const remaining = session.durationMs && session.phase === "running"
    ? session.durationMs - (now - session.startedAt)
    : Infinity;
  if (remaining > 5000) {
    const tenth = total % 10 === 0;
    beep(tenth ? 1240 : 980, tenth ? 0.1 : 0.07, 0.045);
  }
  if (settings.vibrate && remaining > 5000) navigator.vibrate?.(total % 10 === 0 ? [16, 30, 16] : 12);
  rememberBest(total);
  countWrap.setAttribute("aria-label", `已跳 ${total} 下`);
  updateStats(now, true);
}

function renderCount(value, animate) {
  countEl.textContent = String(value);
  if (!animate) return;
  countEl.classList.remove("pop");
  void countEl.offsetWidth;
  countEl.classList.add("pop");
}

function ensureLoop() {
  if (looping) return;
  looping = true;
  requestAnimationFrame(loop);
}

function loop(now) {
  try {
    tick(now);
  } catch (error) {
    console.error(error);
  } finally {
    requestAnimationFrame(loop);
  }
}

function tick(now) {
  resize();
  if (session.mode === "demo") stepDemo(now);
  else if (session.mode === "live") {
    stepLive(now);
    watchTimer(now);
  }
  if ((session.phase === "running" || session.phase === "countdown") && now - tick.speechKeep > 4000) {
    tick.speechKeep = now;
    window.speechSynthesis?.resume();
  }
  meterFill.style.transform = `scaleX(${tracking.lost ? 0 : latest.level || 0})`;
  updateStats(now, false);
  updateHint(now);
  const status = currentStatus();
  setStatus(status.text, status.tone);
  if (now - lastFpsUi > 500) {
    lastFpsUi = now;
    const fps = detectTimes.filter((time) => now - time < 1000).length;
    detectTimes = detectTimes.filter((time) => now - time < 1000);
    fpsEl.textContent = session.mode === "live" && landmarker
      ? `辨識速度 ${fps} FPS${fps > 0 && fps < 8 ? "，這支手機會比較吃力" : ""}`
      : "辨識速度 —";
  }
}
tick.speechKeep = 0;

function stepDemo(now) {
  const hop = { amplitude: 0.07, scale: 0.22, hz: 2, start: 0.5 };
  const duration = 0.5 + 10 / 2 + 0.35;
  if (!session.demoCursor) session.demoCursor = session.demoT0;
  if (!(session.demoStopped || session.demoDone)) {
    const step = 1000 / 30;
    while (session.demoCursor + step <= now && !session.demoDone) {
      session.demoCursor += step;
      const elapsed = (session.demoCursor - session.demoT0) / 1000;
      const motion = ropeHop(elapsed, hop);
      const result = counter.update(motion.y, motion.scale, session.demoCursor, true);
      latest = result;
      tracking = { lost: false, feetOk: true, scale: motion.scale, seenAt: session.demoCursor };
      if (result.jumped) onJump(session.demoCursor);
      if (elapsed >= duration) finishDemo(session.demoCursor);
    }
  }
  const still = session.demoStopped || session.demoDone;
  const shown = still ? 0 : (session.demoCursor - session.demoT0) / 1000;
  drawDemo(ropeHop(Math.max(0, shown), hop).y, shown, still);
}

function finishDemo(now) {
  if (session.demoDone) return;
  session.demoDone = true;
  if (session.phase === "running") {
    session.accumulated += now - session.startedAt;
    session.clockAt = now;
    session.phase = "paused";
  }
  updateStats(now, true);
  document.documentElement.dataset.demoCount = String(counter.count);
  updateButtons();
}

function stepLive(now) {
  const frame = beginFrame();
  try {
    if (video.readyState >= 2 && landmarker && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      const timestamp = Math.max(now, lastTimestamp + 1);
      lastTimestamp = timestamp;
      let result = null;
      try {
        result = landmarker.detectForVideo(detectionFrame(), timestamp);
      } catch (error) {
        console.error(error);
      }
      const landmarks = result?.landmarks?.[0] || null;
      lastLandmarks = landmarks;
      const signal = landmarks ? extractSignal(landmarks) : null;
      if (signal) {
        const counting = session.phase === "running";
        const output = session.style === "run"
          ? footCounter.update(signal.ankles, signal.scale, timestamp, counting)
          : counter.update(signal.y, signal.scale, timestamp, counting);
        latest = output;
        tracking = { lost: false, feetOk: signal.feetOk, scale: signal.scale, seenAt: timestamp };
        if (output.jumped) onJump(timestamp);
      } else if (!tracking.seenAt || timestamp - tracking.seenAt > 350) {
        tracking = { ...tracking, lost: true, feetOk: false };
        latest = { ...latest, level: 0, airborne: false };
      }
      detectTimes.push(timestamp);
    }
    if (lastLandmarks && frame) drawSkeleton(frame, lastLandmarks, latest.airborne);
  } finally {
    if (frame) ctx.restore();
  }
}

function detectionFrame() {
  const maxSide = 480;
  const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  if (detectCanvas.width !== width || detectCanvas.height !== height) {
    detectCanvas.width = width;
    detectCanvas.height = height;
  }
  detectCtx.drawImage(video, 0, 0, width, height);
  return detectCanvas;
}

function extractSignal(landmarks) {
  const hipL = landmarks[23];
  const hipR = landmarks[24];
  const shoulderL = landmarks[11];
  const shoulderR = landmarks[12];
  if (!hipL || !hipR || !shoulderL || !shoulderR) return null;
  if (Math.min(visibility(hipL), visibility(hipR), visibility(shoulderL), visibility(shoulderR)) < 0.45) {
    return null;
  }
  const hipY = (hipL.y + hipR.y) / 2;
  const shoulderY = (shoulderL.y + shoulderR.y) / 2;
  const scale = Math.abs(hipY - shoulderY);
  if (scale < 0.03) return null;
  const leftAnkle = landmarks[27];
  const rightAnkle = landmarks[28];
  const anklePoint = (landmark) => {
    if (!landmark || visibility(landmark) < 0.35 || !Number.isFinite(landmark.y)) return null;
    return { y: landmark.y, z: Number.isFinite(landmark.z) ? landmark.z : 0 };
  };
  const ankles = [anklePoint(leftAnkle), anklePoint(rightAnkle)];
  const ankleScore = Math.max(visibility(leftAnkle || {}), visibility(rightAnkle || {}));
  return { y: hipY, scale, feetOk: ankleScore > 0.35, ankles };
}

function visibility(landmark) {
  return landmark.visibility ?? landmark.presence ?? 0;
}

function currentStatus() {
  if (session.mode === "demo") {
    if (session.demoDone) return { text: `示範結束，數到 ${counter.count} 下`, tone: "ok" };
    return { text: "示範中", tone: "ok" };
  }
  if (session.phase === "result") return { text: `${session.planLabel}，共 ${scoreCount()} 下`, tone: "ok" };
  if (session.phase === "countdown") {
    return { text: session.style === "run" ? "側面拍，只算靠近手機的腳" : "聽倒數，準備跳", tone: "ok" };
  }
  if (modelError) return { text: "模型載入失敗，請檢查網路後重新整理", tone: "bad" };
  if (!landmarker) return { text: "正在準備辨識模型", tone: "warn" };
  if (!video.videoWidth) return { text: "正在開啟攝影機", tone: "warn" };
  if (tracking.lost) return { text: "請整個人站進畫面", tone: "bad" };
  if (tracking.scale && tracking.scale < 0.09) return { text: "離太遠了，請把手機拿近一點", tone: "warn" };
  if (!latest.ready) return { text: "校正中，請先站好", tone: "warn" };
  if (!tracking.feetOk) {
    if (session.style === "run") return { text: "請從側面拍，讓靠近手機的腳入鏡", tone: "warn" };
    if (session.phase === "running") return { text: "計次中，腳還沒完整入鏡", tone: "warn" };
    return { text: "看得到人了，再讓腳入鏡會更準", tone: "warn" };
  }
  if (session.style === "run" && session.phase === "running") {
    return { text: latest.airborne ? "靠近的腳離地" : "靠近的腳落地會計 1 次", tone: "ok" };
  }
  if (session.phase === "running" && latest.airborne) return { text: session.planLabel || "跳起來了", tone: "ok" };
  if (session.phase === "running") return { text: session.planLabel || "計次中", tone: "ok" };
  if (session.phase === "paused") return { text: "已暫停", tone: "warn" };
  if (session.mode === "live") return { text: "選一個時間開始", tone: "ok" };
  return { text: "可以開始了", tone: "ok" };
}

function setStatus(text, tone) {
  if (statusText.textContent === text && statusPill.dataset.tone === tone) return;
  statusText.textContent = text;
  statusPill.dataset.tone = tone;
}

function updateHint(now) {
  if (hint.dataset.lock === "error") return;
  const runningFor = session.phase === "running" ? now - session.startedAt + session.accumulated : 0;
  const show = session.mode === "live"
    && session.phase === "running"
    && scoreCount() === 0
    && runningFor > 8000
    && !tracking.lost
    && latest.ready;
  hint.hidden = !show;
  if (show) hint.textContent = "有在跳卻沒計到的話，打開設定把靈敏度調高";
}

function updateStats(now, force) {
  if (!force && now - updateStats.last < 200) return;
  updateStats.last = now;
  const stamp = session.phase === "running" ? now : session.clockAt || now;
  elapsedEl.textContent = formatClock(displayedTime(now));
  paceEl.textContent = formatRate(currentPace(stamp));
  averageEl.textContent = formatRate(currentAverage(now));
}
updateStats.last = 0;

function displayedTime(now) {
  if (session.durationMs && session.mode === "live" && session.phase !== "idle") {
    if (session.phase === "running") return Math.max(0, session.durationMs - (now - session.startedAt));
    if (session.phase === "result") return 0;
    return session.durationMs;
  }
  return elapsedNow(now);
}

function elapsedNow(now) {
  if (session.phase === "running") return session.accumulated + (now - session.startedAt);
  if (session.phase === "result" && session.durationMs) return session.durationMs;
  return session.accumulated;
}

function currentPace(now) {
  const recent = jumpTimes.filter((time) => now - time <= 6000);
  if (recent.length < 2) return 0;
  const span = recent[recent.length - 1] - recent[0];
  if (span < 700) return 0;
  return Math.round((((recent.length - 1) * 60000) / span) * (session.multiplier || 1));
}

function currentAverage(now) {
  const elapsed = elapsedNow(now);
  if (elapsed < 1200 || scoreCount() < 1) return 0;
  return Math.round(scoreCount() / (elapsed / 60000));
}

function formatClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatRate(value) {
  return value > 0 ? String(value) : "—";
}

function showCountdown(label, numeric = false, longText = false) {
  countdownEl.hidden = false;
  countdownEl.textContent = label;
  countdownEl.classList.toggle("is-number", numeric);
  countdownEl.classList.toggle("is-long", longText);
}

function hideCountdown() {
  countdownEl.hidden = true;
}

function resize() {
  const rect = app.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (stage.width !== width || stage.height !== height) {
    stage.width = width;
    stage.height = height;
  }
}

function beginFrame() {
  const width = stage.width;
  const height = stage.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#070807";
  ctx.fillRect(0, 0, width, height);
  if (!video.videoWidth || !video.videoHeight) return null;
  const crop = coverRect(video.videoWidth, video.videoHeight, width, height);
  ctx.save();
  if (mirror) {
    ctx.translate(width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, width, height);
  return { crop, width, height };
}

function drawSkeleton(frame, landmarks, airborne) {
  const links = poseConnections
    ? poseConnections.map((link) => [link.start, link.end])
    : FALLBACK_CONNECTIONS;
  ctx.lineWidth = Math.max(2, frame.width / 220);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = airborne ? "#f7ffe2" : "rgba(214, 255, 60, 0.95)";
  ctx.fillStyle = ctx.strokeStyle;
  for (const [start, end] of links) {
    const a = landmarks[start];
    const b = landmarks[end];
    if (!a || !b || visibility(a) < 0.4 || visibility(b) < 0.4) continue;
    const from = mapPoint(a.x, a.y, frame);
    const to = mapPoint(b.x, b.y, frame);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }
  for (const index of [23, 24]) {
    const point = landmarks[index];
    if (!point || visibility(point) < 0.4) continue;
    const mapped = mapPoint(point.x, point.y, frame);
    ctx.beginPath();
    ctx.arc(mapped.x, mapped.y, Math.max(5, frame.width / 70), 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawDemo(y, elapsed, still) {
  const width = stage.width;
  const height = stage.height;
  const ground = 0.55;
  const amplitude = 0.07;
  const lift = Math.max(0, Math.min(1, (ground - y) / amplitude));
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, "#171a12");
  gradient.addColorStop(1, "#070807");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  const cx = width * 0.5;
  const floor = height * 0.5;
  const liftPx = lift * height * 0.09;
  const footY = floor - liftPx;
  const hipY = footY - height * 0.12;
  const shoulderY = hipY - height * 0.09;
  const headY = shoulderY - height * 0.045;
  const stroke = Math.max(6, width / 48);

  ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
  ctx.beginPath();
  ctx.ellipse(cx, floor + height * 0.012, width * (0.075 - lift * 0.03), height * 0.008, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "#d6ff3c";
  ctx.lineWidth = Math.max(3, stroke * 0.45);
  if (still) {
    ctx.beginPath();
    ctx.arc(cx, shoulderY + height * 0.02, height * 0.16, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
  } else {
    const phase = elapsed >= 0.5 ? ((elapsed - 0.5) * 2) % 1 : 0;
    ctx.save();
    ctx.translate(cx, hipY);
    ctx.rotate((phase - 0.7) * Math.PI * 2);
    ctx.beginPath();
    ctx.ellipse(0, 0, width * 0.16, height * 0.2, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.strokeStyle = "#f4f6ef";
  ctx.fillStyle = "#f4f6ef";
  ctx.lineWidth = stroke;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx, shoulderY);
  ctx.lineTo(cx, hipY);
  ctx.moveTo(cx - width * 0.07, shoulderY + height * 0.03);
  ctx.lineTo(cx, shoulderY);
  ctx.lineTo(cx + width * 0.07, shoulderY + height * 0.03);
  ctx.moveTo(cx - width * 0.045, footY);
  ctx.lineTo(cx, hipY);
  ctx.lineTo(cx + width * 0.045, footY);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, headY, height * 0.028, 0, Math.PI * 2);
  ctx.fill();
}

function coverRect(srcW, srcH, dstW, dstH) {
  const srcAspect = srcW / srcH;
  const dstAspect = dstW / dstH;
  if (srcAspect > dstAspect) {
    const sw = srcH * dstAspect;
    return { sx: (srcW - sw) / 2, sy: 0, sw, sh: srcH };
  }
  const sh = srcW / dstAspect;
  return { sx: 0, sy: (srcH - sh) / 2, sw: srcW, sh };
}

function mapPoint(nx, ny, frame) {
  const x = ((nx * video.videoWidth - frame.crop.sx) / frame.crop.sw) * frame.width;
  const y = ((ny * video.videoHeight - frame.crop.sy) / frame.crop.sh) * frame.height;
  return { x, y };
}

function beep(freq, duration, gainValue) {
  if (!settings.sound) return;
  const context = ensureAudio();
  if (!context || context.state === "suspended") return;
  const time = context.currentTime;
  const osc = context.createOscillator();
  const gain = context.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, time);
  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.exponentialRampToValueAtTime(gainValue, time + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
  osc.connect(gain);
  gain.connect(context.destination);
  osc.start(time);
  osc.stop(time + duration + 0.02);
}

function ensureAudio() {
  return unlockSound();
}

async function requestWakeLock() {
  try {
    wakeLock = await navigator.wakeLock?.request("screen");
  } catch {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  wakeLock?.release?.().catch(() => {});
  wakeLock = null;
}

function reloadApp() {
  stopSpeech();
  const url = new URL(location.href);
  url.searchParams.set("fresh", String(Date.now()));
  location.replace(url.href);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

import { JumpCounter } from "./jump-counter.js";
import { ropeHop } from "./motion.js";

const VISION_VERSION = "1.2.3";
const WASM_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VERSION}/wasm`;
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const SETTINGS_KEY = "rope-settings";
const BEST_KEY = "rope-best";
const SENSITIVITY = [0.2, 0.15, 0.1, 0.075, 0.055];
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
const startBtn = document.querySelector("#start-btn");
const resetBtn = document.querySelector("#reset-btn");
const openBtn = document.querySelector("#open-camera");
const demoBtn = document.querySelector("#demo-btn");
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
const session = {
  mode: "welcome",
  phase: "idle",
  startedAt: 0,
  accumulated: 0,
  demoT0: 0,
  demoDone: false,
  demoStopped: false,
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
let audioCtx = null;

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

openBtn.addEventListener("click", () => openCamera());
demoBtn.addEventListener("click", () => {
  if (settings.sound) ensureAudio();
  startDemo();
});
startBtn.addEventListener("click", onPrimary);
resetBtn.addEventListener("click", () => {
  cancelCountdown();
  if (session.mode === "demo") {
    startDemo();
    return;
  }
  resetCounting();
});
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
  counter.addManual();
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

async function openCamera() {
  showError("");
  if (!window.isSecureContext) {
    showError("請用 localhost 或 https 開啟，瀏覽器才會允許攝影機。");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    showError("這個瀏覽器不能使用攝影機。請改用 Chrome 或 Safari。");
    return;
  }

  const trigger = welcome.hidden ? startBtn : openBtn;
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
    if (trigger === openBtn) trigger.textContent = "開啟攝影機";
    else updateButtons();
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
  if (session.phase === "idle") await beginCountdown();
  else if (session.phase === "countdown") cancelCountdown();
  else if (session.phase === "running") pause();
  else if (session.phase === "paused") resume();
}

async function beginCountdown() {
  if (settings.sound) ensureAudio();
  const token = ++countdownToken;
  session.phase = "countdown";
  updateButtons();
  for (const label of ["3", "2", "1"]) {
    showCountdown(label);
    beep(520, 0.09, 0.05);
    await sleep(680);
    if (token !== countdownToken) return;
  }
  showCountdown("跳");
  beep(760, 0.12, 0.06);
  await sleep(420);
  if (token !== countdownToken) return;
  hideCountdown();
  session.phase = "running";
  session.startedAt = performance.now();
  updateButtons();
  requestWakeLock();
}

function cancelCountdown() {
  countdownToken += 1;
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
  counter.setSensitivity(SENSITIVITY[settings.sensitivity - 1]);
  jumpTimes = [];
  latest = { level: 0, ready: false, airborne: false, count: 0 };
  tracking = { lost: true, feetOk: false, scale: 0, seenAt: 0 };
  session.phase = "idle";
  session.accumulated = 0;
  session.startedAt = 0;
  session.clockAt = 0;
  hint.hidden = true;
  renderCount(0, false);
  updateStats(performance.now(), true);
  updateButtons();
  releaseWakeLock();
}

function updateButtons() {
  let label = "開始";
  if (session.mode !== "live") label = session.mode === "demo" && !session.demoDone ? "改用攝影機" : "開啟攝影機";
  else if (session.phase === "countdown") label = "取消";
  else if (session.phase === "running") label = "暫停";
  else if (session.phase === "paused") label = "繼續";
  startBtn.textContent = label;
  startBtn.className = label === "暫停" || label === "取消" ? "btn btn-ghost" : "btn btn-primary";
}

function onJump(now) {
  renderCount(counter.count, true);
  jumpTimes.push(now);
  flash.classList.remove("on");
  void flash.offsetWidth;
  flash.classList.add("on");
  const tenth = counter.count % 10 === 0;
  beep(tenth ? 1240 : 980, tenth ? 0.1 : 0.07, 0.045);
  if (settings.vibrate) navigator.vibrate?.(tenth ? [16, 30, 16] : 12);
  rememberBest(counter.count);
  countWrap.setAttribute("aria-label", `已跳 ${counter.count} 下`);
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
  else if (session.mode === "live") stepLive(now);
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
        const output = counter.update(signal.y, signal.scale, timestamp, session.phase === "running");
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
  const ankleScore = Math.max(visibility(landmarks[27] || {}), visibility(landmarks[28] || {}));
  return { y: hipY, scale, feetOk: ankleScore > 0.35 };
}

function visibility(landmark) {
  return landmark.visibility ?? landmark.presence ?? 0;
}

function currentStatus() {
  if (session.mode === "demo") {
    if (session.demoDone) return { text: `示範結束，數到 ${counter.count} 下`, tone: "ok" };
    return { text: "示範中", tone: "ok" };
  }
  if (modelError) return { text: "模型載入失敗，請檢查網路後重新整理", tone: "bad" };
  if (!landmarker) return { text: "正在準備辨識模型", tone: "warn" };
  if (!video.videoWidth) return { text: "正在開啟攝影機", tone: "warn" };
  if (tracking.lost) return { text: "請整個人站進畫面", tone: "bad" };
  if (tracking.scale && tracking.scale < 0.09) return { text: "離太遠了，請把手機拿近一點", tone: "warn" };
  if (!latest.ready) return { text: "校正中，請先站好", tone: "warn" };
  if (!tracking.feetOk) {
    if (session.phase === "running") return { text: "計次中，腳還沒完整入鏡", tone: "warn" };
    return { text: "看得到人了，再讓腳入鏡會更準", tone: "warn" };
  }
  if (session.phase === "countdown") return { text: "準備跳", tone: "ok" };
  if (session.phase === "running" && latest.airborne) return { text: "跳起來了", tone: "ok" };
  if (session.phase === "running") return { text: "計次中", tone: "ok" };
  if (session.phase === "paused") return { text: "已暫停", tone: "warn" };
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
    && counter.count === 0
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
  elapsedEl.textContent = formatClock(elapsedNow(now));
  paceEl.textContent = formatRate(currentPace(stamp));
  averageEl.textContent = formatRate(currentAverage(now));
}
updateStats.last = 0;

function elapsedNow(now) {
  if (session.phase === "running") return session.accumulated + (now - session.startedAt);
  return session.accumulated;
}

function currentPace(now) {
  const recent = jumpTimes.filter((time) => now - time <= 6000);
  if (recent.length < 2) return 0;
  const span = recent[recent.length - 1] - recent[0];
  if (span < 700) return 0;
  return Math.round(((recent.length - 1) * 60000) / span);
}

function currentAverage(now) {
  const elapsed = elapsedNow(now);
  if (elapsed < 1200 || counter.count < 1) return 0;
  return Math.round(counter.count / (elapsed / 60000));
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

function showCountdown(label) {
  countdownEl.hidden = false;
  countdownEl.textContent = label;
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
  if (!audioCtx) {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return null;
    audioCtx = new AudioContext();
  }
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

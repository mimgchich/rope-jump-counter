import assert from "node:assert/strict";
import { JumpCounter } from "../js/jump-counter.js";
import { ropeHop } from "../js/motion.js";
import { countPhrase, cueForRemaining, numberToChinese, planCue, resultLine, soundParts } from "../js/voice.js";

function simulate(seconds, options = {}, mutate) {
  const counter = new JumpCounter({ sensitivity: options.sensitivity ?? 0.1 });
  const fps = options.fps ?? 30;
  let jumps = 0;
  const frames = Math.round(seconds * fps);
  for (let i = 0; i < frames; i += 1) {
    const t = (i * 1000) / fps;
    const sample = ropeHop(t / 1000, options);
    if (mutate) mutate(sample, i, t);
    const enabled = options.countEnabled ?? true;
    const result = counter.update(sample.y, sample.scale, t, enabled);
    if (result.jumped) jumps += 1;
  }
  return { jumps, counter };
}

function expectedHops(seconds, options = {}) {
  const start = options.start ?? 0.5;
  const hz = options.hz ?? 2;
  return Math.floor((seconds - start) * hz + 1e-9);
}

const cases = [];

function check(name, fn) {
  try {
    fn();
    cases.push(`ok  ${name}`);
  } catch (error) {
    cases.push(`FAIL ${name}\n${error.stack || error.message}`);
  }
}

check("counts a clean set of jumps", () => {
  const seconds = 6.2;
  const options = { amplitude: 0.07, scale: 0.22, hz: 2, start: 0.5 };
  const { jumps } = simulate(seconds, options);
  assert.equal(jumps, expectedHops(seconds, options));
});

check("ignores standing still", () => {
  const { jumps } = simulate(8, { amplitude: 0, hz: 0, start: 0 });
  assert.equal(jumps, 0);
});

check("ignores camera jitter", () => {
  const { jumps } = simulate(8, { amplitude: 0, hz: 0, start: 0 }, (sample, index) => {
    const wave = Math.sin(index * 12.9898) * 43758.5453;
    const unit = wave - Math.floor(wave);
    sample.y += (unit - 0.5) * 0.024;
  });
  assert.equal(jumps, 0);
});

check("ignores slow stance drift", () => {
  const { jumps } = simulate(8, { amplitude: 0, hz: 0, start: 0 }, (sample, _index, t) => {
    sample.y -= t / 1000 * 0.03;
  });
  assert.equal(jumps, 0);
});

check("ignores hops that are too small for the current sensitivity", () => {
  const { jumps } = simulate(6.2, { amplitude: 0.012, scale: 0.2, sensitivity: 0.1 });
  assert.equal(jumps, 0);
});

check("counts smaller hops after sensitivity is raised", () => {
  const seconds = 6.2;
  const options = { amplitude: 0.02, scale: 0.2, sensitivity: 0.055, hz: 2 };
  const { jumps } = simulate(seconds, options);
  const expected = expectedHops(seconds, options);
  assert.ok(jumps >= expected - 1, `got ${jumps}, expected about ${expected}`);
});

check("counts a normal jump rope cadence", () => {
  const seconds = 8;
  const options = { amplitude: 0.036, scale: 0.2, hz: 2.2, groundFraction: 0.42, sensitivity: 0.1 };
  const { jumps } = simulate(seconds, options);
  const expected = expectedHops(seconds, options);
  assert.ok(jumps >= expected - 1 && jumps <= expected, `got ${jumps}, expected ${expected}`);
});

check("counts faster jumping with short ground contact", () => {
  const seconds = 6;
  const options = {
    amplitude: 0.04,
    scale: 0.2,
    hz: 3.4,
    groundFraction: 0.28,
    sensitivity: 0.1,
    start: 0.45,
  };
  const { jumps } = simulate(seconds, options);
  const expected = expectedHops(seconds, options);
  assert.ok(jumps >= Math.floor(expected * 0.85), `got ${jumps}, expected about ${expected}`);
});

check("counts at a lower camera frame rate", () => {
  const seconds = 6.2;
  const options = { amplitude: 0.05, scale: 0.22, fps: 15, hz: 2 };
  const { jumps } = simulate(seconds, options);
  const expected = expectedHops(seconds, options);
  assert.ok(jumps >= expected - 1, `got ${jumps}, expected about ${expected}`);
});

check("rejects a single pose glitch", () => {
  const seconds = 6.2;
  const options = { amplitude: 0.05, scale: 0.22, hz: 2 };
  const { jumps } = simulate(seconds, options, (sample, index) => {
    if (index === 90) sample.y -= 0.45;
  });
  const expected = expectedHops(seconds, options);
  assert.ok(Math.abs(jumps - expected) <= 1, `got ${jumps}, expected ${expected}`);
});

check("does not count while disarmed, then counts after arming", () => {
  const counter = new JumpCounter({ sensitivity: 0.1 });
  const fps = 30;
  let jumps = 0;
  for (let i = 0; i < 6.2 * fps; i += 1) {
    const t = (i * 1000) / fps;
    const sample = ropeHop(t / 1000, { amplitude: 0.05, scale: 0.22, hz: 2 });
    const result = counter.update(sample.y, sample.scale, t, t >= 3200);
    if (result.jumped) jumps += 1;
  }
  assert.ok(jumps >= 4 && jumps <= 7, `got ${jumps}`);
});

check("reset clears the count and can count again", () => {
  const first = simulate(6.2, { amplitude: 0.05, scale: 0.22 });
  assert.ok(first.jumps >= 9);
  first.counter.reset();
  assert.equal(first.counter.count, 0);
  let jumps = 0;
  const fps = 30;
  for (let i = 0; i < 6.2 * fps; i += 1) {
    const t = (i * 1000) / fps;
    const sample = ropeHop(t / 1000, { amplitude: 0.05, scale: 0.22 });
    if (first.counter.update(sample.y, sample.scale, t, true).jumped) jumps += 1;
  }
  assert.ok(jumps >= 9, `got ${jumps}`);
  assert.equal(first.counter.addManual(), jumps + 1);
});

check("speaks the final count in Chinese", () => {
  assert.equal(numberToChinese(0), "零");
  assert.equal(numberToChinese(10), "十");
  assert.equal(numberToChinese(15), "十五");
  assert.equal(numberToChinese(20), "二十");
  assert.equal(numberToChinese(21), "二十一");
  assert.equal(numberToChinese(101), "一百零一");
  assert.equal(numberToChinese(110), "一百一十");
  assert.equal(numberToChinese(123), "一百二十三");
  assert.equal(countPhrase(86), "八十六下");
  assert.equal(countPhrase(0), "沒有計到");
  assert.equal(planCue("single", 30), "一跳一廻旋拼腳跳30秒");
  assert.equal(planCue("single", 60), "一跳一廻旋拼腳跳1分鐘");
  assert.equal(planCue("single", 120), "一跳一廻旋拼腳跳2分鐘");
  assert.equal(planCue("double", 30), "一跳二廻旋30秒");
  assert.equal(planCue("double", 60), "一跳二廻旋1分鐘");
  assert.deepEqual(soundParts(planCue("single", 30)), ["一跳一廻旋拼腳跳30秒"]);
  assert.deepEqual(soundParts(planCue("double", 60)), ["一跳二廻旋1分鐘"]);
  assert.deepEqual(soundParts("開始"), ["開始"]);
  assert.deepEqual(soundParts(countPhrase(123)), ["一", "百", "二", "十", "三", "下"]);
  assert.deepEqual(soundParts(countPhrase(0)), ["沒有計到"]);
  assert.equal(resultLine(86), "恭喜您獲得\n八十六下");
  assert.equal(resultLine(0), "恭喜您獲得\n沒有計到");
  assert.deepEqual(soundParts(resultLine(123)), ["恭喜您獲得", "一", "百", "二", "十", "三", "下"]);
  assert.deepEqual(soundParts(resultLine(0)), ["恭喜您獲得", "沒有計到"]);
});

check("counts down the last five seconds and then stops", () => {
  assert.deepEqual(cueForRemaining(5300, null), { done: false, speak: null, second: null });
  assert.deepEqual(cueForRemaining(5000, null), { done: false, speak: "五", second: 5 });
  assert.deepEqual(cueForRemaining(4600, 5), { done: false, speak: null, second: 5 });
  assert.deepEqual(cueForRemaining(4000, 5), { done: false, speak: "四", second: 4 });
  assert.deepEqual(cueForRemaining(1000, 2), { done: false, speak: "一", second: 1 });
  assert.deepEqual(cueForRemaining(0, 1), { done: true, speak: "停", second: 0 });
});

const failed = cases.filter((line) => line.startsWith("FAIL"));
console.log(cases.join("\n"));
if (failed.length) process.exit(1);

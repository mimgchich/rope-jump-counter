export function soleClearanceY(parts) {
  const ys = [];
  for (const part of parts || []) {
    const y = typeof part === "number" ? part : part?.y;
    if (Number.isFinite(y)) ys.push(y);
  }
  if (!ys.length) return null;
  return Math.max(...ys);
}

function quantile(values, q) {
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)));
  return sorted[index];
}

export class JumpCounter {
  constructor(options = {}) {
    this.sensitivity = options.sensitivity ?? 0.1;
    this.minInterval = options.minInterval ?? 150;
    this.windowMs = options.windowMs ?? 1000;
    this.groundQuantile = options.groundQuantile ?? 0.86;
    this.minAirMs = options.minAirMs ?? 90;
    this.maxAirMs = options.maxAirMs ?? 700;
    this.smoothAlpha = options.smoothAlpha ?? 0.58;
    this.landRatio = options.landRatio ?? 0.7;
    this.readyMs = options.readyMs ?? 320;
    this.reset();
  }

  reset() {
    this.count = 0;
    this.samples = [];
    this.smoothY = null;
    this.scaleSmooth = null;
    this.state = "ground";
    this.airFrames = 0;
    this.airStarted = 0;
    this.peak = 0;
    this.lastJumpAt = -Infinity;
    this.lastAccepted = null;
    this.height = 0;
    this.ready = false;
  }

  setSensitivity(value) {
    if (Number.isFinite(value) && value > 0) this.sensitivity = value;
  }

  addManual() {
    this.count += 1;
    this.lastJumpAt = this.lastAccepted ?? 0;
    return this.count;
  }

  snapshot(jumped) {
    const scale = this.scaleSmooth ?? 0;
    const threshold = scale * this.sensitivity;
    const level = threshold > 0 ? Math.max(0, Math.min(1, this.height / (threshold * 2.2))) : 0;
    return {
      jumped,
      ready: this.ready,
      airborne: this.state === "air",
      level,
      height: this.height,
      count: this.count,
    };
  }

  update(y, scale, now, countEnabled = true) {
    if (!Number.isFinite(y) || !Number.isFinite(scale) || !Number.isFinite(now) || scale < 0.025) {
      return this.snapshot(false);
    }

    if (this.lastAccepted != null && now - this.lastAccepted > 450) {
      this.samples = [];
      this.smoothY = null;
      this.state = "ground";
      this.airFrames = 0;
      this.height = 0;
      this.ready = false;
    }

    if (this.smoothY != null && Math.abs(y - this.smoothY) > Math.max(0.08, scale * 0.65)) {
      return this.snapshot(false);
    }

    this.lastAccepted = now;
    this.smoothY = this.smoothY == null ? y : this.smoothY + this.smoothAlpha * (y - this.smoothY);
    this.scaleSmooth = this.scaleSmooth == null ? scale : this.scaleSmooth + 0.12 * (scale - this.scaleSmooth);

    this.samples.push({ t: now, y: this.smoothY });
    const oldest = now - this.windowMs;
    while (this.samples.length > 2 && this.samples[0].t < oldest) this.samples.shift();

    const span = now - this.samples[0].t;
    this.ready = span >= this.readyMs && this.samples.length >= 5;
    if (!this.ready) {
      this.state = "ground";
      this.height = 0;
      return this.snapshot(false);
    }

    const ground = quantile(
      this.samples.map((sample) => sample.y),
      this.groundQuantile,
    );
    this.height = ground - this.smoothY;
    const threshold = this.scaleSmooth * this.sensitivity;
    let jumped = false;

    if (this.state === "ground") {
      if (this.height > threshold) {
        this.state = "air";
        this.airFrames = 1;
        this.airStarted = now;
        this.peak = this.height;
      }
    } else {
      this.airFrames += 1;
      if (this.height > this.peak) this.peak = this.height;
      const airTime = now - this.airStarted;
      const landed = this.height < threshold * this.landRatio;
      const tooLong = airTime > this.maxAirMs;
      if (landed || tooLong) {
        if (
          landed &&
          !tooLong &&
          countEnabled &&
          airTime >= this.minAirMs &&
          this.airFrames >= 2 &&
          now - this.lastJumpAt >= this.minInterval
        ) {
          this.count += 1;
          this.lastJumpAt = now;
          jumped = true;
        }
        this.state = "ground";
        this.airFrames = 0;
        this.peak = 0;
      }
    }

    return this.snapshot(jumped);
  }
}

export class FootStepCounter {
  constructor(options = {}) {
    const sensitivity = options.sensitivity ?? 0.12;
    this.left = new JumpCounter({ ...options, sensitivity });
    this.right = new JumpCounter({ ...options, sensitivity });
    this.count = 0;
    this.lastStepAt = -Infinity;
    this.minInterval = options.minInterval ?? 160;
  }

  reset() {
    this.left.reset();
    this.right.reset();
    this.count = 0;
    this.lastStepAt = -Infinity;
  }

  setSensitivity(value) {
    this.left.setSensitivity(value);
    this.right.setSensitivity(value);
  }

  addManual() {
    this.count += 1;
    return this.count;
  }

  footY(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (value && Number.isFinite(value.y)) return value.y;
    return Number.NaN;
  }

  update(feet, scale, now, countEnabled = true) {
    const allow = countEnabled && now - this.lastStepAt >= this.minInterval;
    const left = this.left.update(this.footY(feet?.[0]), scale, now, allow);
    const right = this.right.update(this.footY(feet?.[1]), scale, now, allow && !left.jumped);
    const jumped = Boolean(left.jumped || right.jumped);
    if (jumped) {
      this.count += 1;
      this.lastStepAt = now;
    }
    return {
      jumped,
      ready: left.ready || right.ready,
      airborne: left.airborne || right.airborne,
      level: Math.max(left.level, right.level),
      height: Math.max(left.height, right.height),
      count: this.count,
    };
  }
}

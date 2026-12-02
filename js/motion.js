export function ropeHop(timeSec, options = {}) {
  const ground = options.ground ?? 0.55;
  const amplitude = options.amplitude ?? 0.05;
  const hz = options.hz ?? 2;
  const groundFraction = options.groundFraction ?? 0.4;
  const start = options.start ?? 0.5;
  const scale = options.scale ?? 0.22;

  let y = ground;
  if (timeSec >= start) {
    const phase = ((timeSec - start) * hz) % 1;
    if (phase >= groundFraction) {
      const progress = (phase - groundFraction) / (1 - groundFraction);
      y = ground - Math.sin(Math.PI * progress) * amplitude;
    }
  }

  return { y, scale };
}

"use strict";

const video = document.querySelector("#camera");
const canvas = document.querySelector("#scene");
const ctx = canvas.getContext("2d", { alpha: true });
const statusText = document.querySelector("#status");
const startAudioButton = document.querySelector("#startAudio");
const controls = document.querySelector("#controls");

const fingerConfig = {
  thumb: { label: "River", landmark: 4, color: "#77e5ff", maxGain: 0.58 },
  index: { label: "Birds", landmark: 8, color: "#ffdf72", maxGain: 0.82 },
  middle: { label: "Rain", landmark: 12, color: "#bda4ff", maxGain: 0.28 },
  ring: { label: "Wind", landmark: 16, color: "#8dffca", maxGain: 0.58 },
  pinky: { label: "Ocean", landmark: 20, color: "#ff8fcf", maxGain: 0.6 }
};

const fingerNames = Object.keys(fingerConfig);
const meters = Object.fromEntries(
  fingerNames.map((name) => [name, document.querySelector(`[data-meter="${name}"]`)])
);

const state = Object.fromEntries(
  fingerNames.map((name) => [
    name,
    {
      enabled: true,
      point: null,
      target: null,
      previousTarget: null,
      extended: false,
      intensity: 0,
      pulse: 0,
      lastRipple: 0
    }
  ])
);

const particles = [];
const ripples = [];
let audioEngine = null;
let hasHand = false;
let lastHandAt = 0;
let lastFrame = performance.now();
let cameraStarted = false;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function landmarkDistance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
}

function detectExtendedFingers(landmarks) {
  const wrist = landmarks[0];
  const middleMcp = landmarks[9];
  const palmSize = Math.max(0.001, landmarkDistance(wrist, middleMcp));
  const palmCenter = {
    x: (landmarks[0].x + landmarks[5].x + landmarks[17].x) / 3,
    y: (landmarks[0].y + landmarks[5].y + landmarks[17].y) / 3,
    z: ((landmarks[0].z || 0) + (landmarks[5].z || 0) + (landmarks[17].z || 0)) / 3
  };

  const isFingerExtended = (tipIndex, pipIndex, mcpIndex) => {
    const tip = landmarks[tipIndex];
    const pip = landmarks[pipIndex];
    const mcp = landmarks[mcpIndex];
    const tipFromWrist = landmarkDistance(tip, wrist);
    const pipFromWrist = landmarkDistance(pip, wrist);
    const tipFromPalm = landmarkDistance(tip, palmCenter);
    const pipFromPalm = landmarkDistance(pip, palmCenter);
    const directionExtension = tipFromWrist > pipFromWrist + palmSize * 0.045;
    const palmExtension = tipFromPalm > pipFromPalm + palmSize * 0.045;
    const jointExtension = landmarkDistance(tip, mcp) > landmarkDistance(pip, mcp) * 1.04;
    const upwardFallback = tip.y < pip.y - palmSize * 0.09 && tipFromWrist > pipFromWrist * 0.96;

    return (directionExtension && palmExtension && jointExtension) || upwardFallback;
  };

  const thumbTip = landmarks[4];
  const thumbIp = landmarks[3];
  const thumbMcp = landmarks[2];
  const indexMcp = landmarks[5];
  const thumbFromPalm = landmarkDistance(thumbTip, palmCenter);
  const thumbSpread = landmarkDistance(thumbTip, indexMcp);
  const thumbBentSpread = landmarkDistance(thumbIp, indexMcp);
  const thumbJointExtension = landmarkDistance(thumbTip, thumbMcp) > landmarkDistance(thumbIp, thumbMcp) * 1.05;

  return {
    thumb: thumbFromPalm > palmSize * 0.72 && thumbSpread > Math.max(palmSize * 0.44, thumbBentSpread * 1.03) && thumbJointExtension,
    index: isFingerExtended(8, 6, 5) || landmarkDistance(landmarks[8], wrist) > landmarkDistance(landmarks[6], wrist) + palmSize * 0.035,
    middle: isFingerExtended(12, 10, 9),
    ring: isFingerExtended(16, 14, 13),
    pinky: isFingerExtended(20, 18, 17)
  };
}

function resizeCanvas() {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.floor(canvas.clientWidth * ratio);
  const height = Math.floor(canvas.clientHeight * ratio);

  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
}

function makeNoiseBuffer(audio, seconds = 2) {
  const buffer = audio.createBuffer(1, audio.sampleRate * seconds, audio.sampleRate);
  const data = buffer.getChannelData(0);

  for (let index = 0; index < data.length; index += 1) {
    data[index] = Math.random() * 2 - 1;
  }

  return buffer;
}

class NatureAudio {
  constructor() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    this.audio = new AudioContext();
    this.compressor = this.audio.createDynamicsCompressor();
    this.master = this.audio.createGain();
    this.compressor.threshold.value = -18;
    this.compressor.knee.value = 24;
    this.compressor.ratio.value = 3;
    this.compressor.attack.value = 0.006;
    this.compressor.release.value = 0.18;
    this.master.gain.value = 0.9;
    this.master.connect(this.compressor);
    this.compressor.connect(this.audio.destination);
    this.noise = makeNoiseBuffer(this.audio, 3);
    this.channels = {
      thumb: this.createRiver(),
      index: this.createBirds(),
      middle: this.createRain(),
      ring: this.createWind(),
      pinky: this.createOcean()
    };
  }

  async resume() {
    if (this.audio.state !== "running") {
      await this.audio.resume();
    }
  }

  createLoopingNoise() {
    const source = this.audio.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    source.start();
    return source;
  }

  createChannel(maxGain) {
    const gain = this.audio.createGain();
    gain.gain.value = 0;
    gain.connect(this.master);
    return { gain, maxGain };
  }

  createRiver() {
    const channel = this.createChannel(fingerConfig.thumb.maxGain);
    const source = this.createLoopingNoise();
    const source2 = this.createLoopingNoise();
    const lowpass = this.audio.createBiquadFilter();
    const stream = this.audio.createBiquadFilter();
    const body = this.audio.createBiquadFilter();
    const lfo = this.audio.createOscillator();
    const lfoGain = this.audio.createGain();

    lowpass.type = "lowpass";
    lowpass.frequency.value = 1050;
    lowpass.Q.value = 0.8;
    stream.type = "bandpass";
    stream.frequency.value = 480;
    stream.Q.value = 0.7;
    body.type = "peaking";
    body.frequency.value = 220;
    body.gain.value = 10;
    body.Q.value = 0.8;
    lfo.frequency.value = 0.18;
    lfoGain.gain.value = 190;

    lfo.connect(lfoGain);
    lfoGain.connect(lowpass.frequency);
    source.connect(body);
    body.connect(lowpass);
    lowpass.connect(channel.gain);
    source2.connect(stream);
    stream.connect(channel.gain);
    lfo.start();

    this.riverTimer = window.setInterval(() => {
      if (channel.gain.gain.value < 0.018 || Math.random() > 0.72) return;
      this.playDroplet(channel.gain, 150 + Math.random() * 180, 0.12, 0, "triangle", 0.2);
    }, 180);

    return channel;
  }

  createBirds() {
    const channel = this.createChannel(fingerConfig.index.maxGain);
    const forestBed = this.createLoopingNoise();
    const air = this.audio.createBiquadFilter();
    const shimmer = this.audio.createBiquadFilter();
    const bedGain = this.audio.createGain();
    const warble = this.audio.createOscillator();
    const warbleGain = this.audio.createGain();

    air.type = "highpass";
    air.frequency.value = 1900;
    shimmer.type = "bandpass";
    shimmer.frequency.value = 3600;
    shimmer.Q.value = 1.3;
    bedGain.gain.value = 0.16;
    warble.frequency.value = 0.42;
    warbleGain.gain.value = 420;

    warble.connect(warbleGain);
    warbleGain.connect(shimmer.frequency);
    forestBed.connect(air);
    air.connect(shimmer);
    shimmer.connect(bedGain);
    bedGain.connect(channel.gain);
    warble.start();

    const playBirdPhrase = (boost = 1) => {
      const now = this.audio.currentTime;
      const chirps = 2 + Math.floor(Math.random() * 3);

      for (let i = 0; i < chirps; i += 1) {
        const osc = this.audio.createOscillator();
        const gain = this.audio.createGain();
        const start = now + i * (0.07 + Math.random() * 0.04);
        const base = 1450 + Math.random() * 1300;

        osc.type = Math.random() > 0.5 ? "sine" : "triangle";
        osc.frequency.setValueAtTime(base, start);
        osc.frequency.exponentialRampToValueAtTime(base * (1.25 + Math.random() * 0.75), start + 0.075);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.82 * boost, start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
        osc.connect(gain);
        gain.connect(channel.gain);
        osc.start(start);
        osc.stop(start + 0.21);
      }
    };

    channel.playPhrase = playBirdPhrase;

    this.birdTimer = window.setInterval(() => {
      if (channel.gain.gain.value < 0.006) return;
      playBirdPhrase(1);
    }, 190);
    return channel;
  }

  createRain() {
    const channel = this.createChannel(fingerConfig.middle.maxGain);
    const source = this.createLoopingNoise();
    const highpass = this.audio.createBiquadFilter();
    const sparkle = this.audio.createBiquadFilter();

    highpass.type = "highpass";
    highpass.frequency.value = 1700;
    sparkle.type = "peaking";
    sparkle.frequency.value = 5200;
    sparkle.gain.value = 2.8;
    sparkle.Q.value = 1.8;
    source.connect(highpass);
    highpass.connect(sparkle);
    sparkle.connect(channel.gain);

    this.rainTimer = window.setInterval(() => {
      if (channel.gain.gain.value < 0.02 || Math.random() > 0.55) return;
      this.playDroplet(channel.gain, 2600 + Math.random() * 2200, 0.06, 0, "sine", 0.11);
    }, 90);

    return channel;
  }

  createWind() {
    const channel = this.createChannel(fingerConfig.ring.maxGain);
    const source = this.createLoopingNoise();
    const lowpass = this.audio.createBiquadFilter();
    const highpass = this.audio.createBiquadFilter();
    const gainDrift = this.audio.createGain();
    const lfo = this.audio.createOscillator();
    const lfoGain = this.audio.createGain();

    highpass.type = "highpass";
    highpass.frequency.value = 150;
    lowpass.type = "lowpass";
    lowpass.frequency.value = 980;
    lowpass.Q.value = 0.65;
    gainDrift.gain.value = 0.86;
    lfo.frequency.value = 0.12;
    lfoGain.gain.value = 260;

    lfo.connect(lfoGain);
    lfoGain.connect(lowpass.frequency);
    source.connect(highpass);
    highpass.connect(lowpass);
    lowpass.connect(gainDrift);
    gainDrift.connect(channel.gain);
    lfo.start();
    return channel;
  }

  createOcean() {
    const channel = this.createChannel(fingerConfig.pinky.maxGain);
    const source = this.createLoopingNoise();
    const lowpass = this.audio.createBiquadFilter();
    const body = this.audio.createBiquadFilter();
    const lfo = this.audio.createOscillator();
    const waveGain = this.audio.createGain();
    const lfoGain = this.audio.createGain();

    lowpass.type = "lowpass";
    lowpass.frequency.value = 700;
    lowpass.Q.value = 0.7;
    body.type = "peaking";
    body.frequency.value = 95;
    body.gain.value = 8;
    body.Q.value = 0.9;
    waveGain.gain.value = 0.68;
    lfo.frequency.value = 0.1;
    lfoGain.gain.value = 0.34;

    lfo.connect(lfoGain);
    lfoGain.connect(waveGain.gain);
    source.connect(lowpass);
    lowpass.connect(body);
    body.connect(waveGain);
    waveGain.connect(channel.gain);
    lfo.start();

    this.cricketTimer = window.setInterval(() => {
      if (channel.gain.gain.value < 0.018 || Math.random() > 0.34) return;
      const count = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < count; i += 1) {
      this.playDroplet(channel.gain, 5200 + Math.random() * 900, 0.045, i * 0.07, "square", 0.24);
      }
    }, 700);

    return channel;
  }

  playDroplet(destination, frequency, duration, delay = 0, type = "sine", peak = 0.22) {
    const now = this.audio.currentTime + delay;
    const osc = this.audio.createOscillator();
    const gain = this.audio.createGain();

    osc.type = type;
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  update(name, intensity, enabled) {
    const channel = this.channels[name];
    const now = this.audio.currentTime;
    const target = enabled ? clamp(intensity, 0, 1) * channel.maxGain : 0;
    channel.gain.gain.setTargetAtTime(target, now, 0.09);
  }
}

async function ensureAudio() {
  if (!audioEngine) {
    audioEngine = new NatureAudio();
  }
  await audioEngine.resume();
  startAudioButton.textContent = "Sound On";
  startAudioButton.classList.add("ready");
}

function addRipple(name, x, y, strength) {
  ripples.push({
    x,
    y,
    color: fingerConfig[name].color,
    strength,
    radius: 8,
    life: 1
  });
}

function seedParticles() {
  particles.length = 0;
  const count = Math.floor(clamp(window.innerWidth / 11, 42, 120));
  for (let index = 0; index < count; index += 1) {
    particles.push({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      size: 0.8 + Math.random() * 2.2,
      speed: 0.12 + Math.random() * 0.52,
      drift: -0.22 + Math.random() * 0.44,
      opacity: 0.18 + Math.random() * 0.38
    });
  }
}

function onResults(results) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  hasHand = Boolean(results.multiHandLandmarks && results.multiHandLandmarks.length);

  if (!hasHand) {
    for (const name of fingerNames) {
      state[name].extended = false;
    }
    statusText.textContent = cameraStarted ? "Raise one hand into the light." : "Allow camera, then raise one hand.";
    return;
  }

  lastHandAt = performance.now();
  const landmarks = results.multiHandLandmarks[0];
  const extended = detectExtendedFingers(landmarks);
  const activeFingers = fingerNames.filter((name) => extended[name] && state[name].enabled);

  if (activeFingers.length === 0) {
    statusText.textContent = audioEngine ? "Closed hand detected - sound off." : "Tap Start Sound, then raise one finger.";
  } else if (activeFingers.length === 1) {
    statusText.textContent = audioEngine
      ? `Playing ${fingerConfig[activeFingers[0]].label}.`
      : `Tap Start Sound for ${fingerConfig[activeFingers[0]].label}.`;
  } else {
    statusText.textContent = audioEngine ? "Mixing raised fingers." : "Tap Start Sound to hear the mix.";
  }

  for (const name of fingerNames) {
    const item = state[name];
    const config = fingerConfig[name];
    const landmark = landmarks[config.landmark];
    const target = {
      x: (1 - landmark.x) * width,
      y: landmark.y * height,
      z: landmark.z || 0
    };

    item.previousTarget = item.target;
    item.target = target;
    const wasExtended = item.extended;
    item.extended = extended[name];

    if (!item.point) {
      item.point = { ...target };
    } else {
      item.point.x = lerp(item.point.x, target.x, 0.42);
      item.point.y = lerp(item.point.y, target.y, 0.42);
      item.point.z = lerp(item.point.z, target.z, 0.28);
    }

    const previous = item.previousTarget || target;
    const movement = Math.hypot(target.x - previous.x, target.y - previous.y) / Math.max(width, height);
    const depthPulse = Math.abs((target.z || 0) - (previous.z || 0)) * 18;
    const rawIntensity = item.extended ? clamp(0.32 + movement * 9 + depthPulse, 0, 1) : 0;
    item.intensity = lerp(item.intensity, rawIntensity, 0.34);
    item.pulse = item.extended ? Math.max(item.pulse * 0.86, item.intensity) : item.pulse * 0.78;

    const now = performance.now();
    if (name === "index" && item.extended && !wasExtended && audioEngine?.channels.index.playPhrase) {
      audioEngine.update("index", 0.9, true);
      window.setTimeout(() => audioEngine?.channels.index.playPhrase(1.2), 50);
    }

    if (item.extended && (movement > 0.014 || depthPulse > 0.12) && now - item.lastRipple > 150) {
      addRipple(name, item.point.x, item.point.y, item.intensity);
      item.lastRipple = now;
    }
  }
}

function drawSoftFlowerField(width, height, time) {
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let i = 0; i < 22; i += 1) {
    const x = ((i * 193) % width) + Math.sin(time * 0.00012 + i) * 18;
    const y = height * (0.58 + ((i * 31) % 38) / 100);
    const radius = 18 + ((i * 17) % 42);
    const hue = i % 3 === 0 ? "255, 172, 218" : i % 3 === 1 ? "255, 226, 150" : "126, 233, 214";
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(${hue}, 0.13)`);
    gradient.addColorStop(1, `rgba(${hue}, 0)`);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawFinger(name, item, time) {
  if (!item.point) return;

  const { x, y } = item.point;
  const config = fingerConfig[name];
  const pulse = item.enabled && item.extended ? item.pulse : 0.04;
  const radius = 18 + pulse * 38;

  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.shadowColor = config.color;
  ctx.shadowBlur = 28 + pulse * 42;

  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, `${config.color}ee`);
  gradient.addColorStop(0.26, `${config.color}80`);
  gradient.addColorStop(1, `${config.color}00`);
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.lineWidth = 1.5 + pulse * 3.5;
  ctx.strokeStyle = `${config.color}cc`;
  ctx.beginPath();
  ctx.arc(x, y, 14 + pulse * 20 + Math.sin(time * 0.006) * 2, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,0.72)";
  ctx.beginPath();
  ctx.arc(x + 2.4, y - 1.4, 5 + pulse * 6, 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha = 0.42;
  ctx.strokeStyle = "#ff8fb8";
  ctx.beginPath();
  ctx.arc(x - 2.2, y, 18 + pulse * 22, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = "#6ee9ff";
  ctx.beginPath();
  ctx.arc(x + 2.2, y, 18 + pulse * 22, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawConnections() {
  const visible = fingerNames.filter((name) => state[name].point);
  if (visible.length < 2) return;

  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.shadowColor = "rgba(255,255,255,0.4)";
  ctx.shadowBlur = 16;
  ctx.beginPath();
  visible.forEach((name, index) => {
    const point = state[name].point;
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  ctx.stroke();
  ctx.restore();
}

function animate(time) {
  resizeCanvas();
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const delta = Math.min(34, time - lastFrame);
  lastFrame = time;

  ctx.clearRect(0, 0, width, height);
  drawSoftFlowerField(width, height, time);

  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (const particle of particles) {
    particle.y -= particle.speed * delta * 0.06;
    particle.x += particle.drift * delta * 0.05 + Math.sin(time * 0.0008 + particle.y) * 0.08;

    if (particle.y < -12) {
      particle.y = height + 12;
      particle.x = Math.random() * width;
    }

    ctx.globalAlpha = particle.opacity;
    ctx.fillStyle = "rgba(255, 245, 218, 0.82)";
    ctx.shadowColor = "rgba(255, 230, 180, 0.9)";
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  if (performance.now() - lastHandAt > 700) {
    for (const name of fingerNames) {
      state[name].extended = false;
      state[name].intensity = lerp(state[name].intensity, 0, 0.04);
      state[name].pulse *= 0.9;
      if (audioEngine) audioEngine.update(name, 0, false);
    }
  }

  drawConnections();
  for (const name of fingerNames) {
    const item = state[name];
    drawFinger(name, item, time);
    if (meters[name]) {
      const meterValue = item.enabled && item.extended ? item.intensity : 0.04;
      meters[name].style.transform = `scaleX(${clamp(meterValue, 0.04, 1)})`;
    }
    if (audioEngine) {
      audioEngine.update(name, item.intensity, item.enabled && item.extended && hasHand);
    }
  }

  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let index = ripples.length - 1; index >= 0; index -= 1) {
    const ripple = ripples[index];
    ripple.radius += (1.8 + ripple.strength * 5.8) * (delta / 16);
    ripple.life -= 0.018 * (delta / 16);

    ctx.globalAlpha = Math.max(0, ripple.life) * 0.7;
    ctx.strokeStyle = ripple.color;
    ctx.lineWidth = 1 + ripple.strength * 2.5;
    ctx.shadowColor = ripple.color;
    ctx.shadowBlur = 22;
    ctx.beginPath();
    ctx.arc(ripple.x, ripple.y, ripple.radius, 0, Math.PI * 2);
    ctx.stroke();

    if (ripple.life <= 0) {
      ripples.splice(index, 1);
    }
  }
  ctx.restore();

  requestAnimationFrame(animate);
}

async function startTracking() {
  if (!window.Hands || !window.Camera) {
    statusText.textContent = "Hand tracking library is still loading. Check your connection and refresh.";
    return;
  }

  const hands = new window.Hands({
    locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`
  });

  hands.setOptions({
    maxNumHands: 1,
    modelComplexity: 1,
    minDetectionConfidence: 0.68,
    minTrackingConfidence: 0.64,
    selfieMode: false
  });

  hands.onResults(onResults);

  const camera = new window.Camera(video, {
    onFrame: async () => {
      await hands.send({ image: video });
    },
    width: 1280,
    height: 720
  });

  try {
    await camera.start();
    cameraStarted = true;
    statusText.textContent = "Raise one hand into the light.";
  } catch (error) {
    statusText.textContent = "Camera permission is needed for hand tracking.";
    console.error(error);
  }
}

controls.addEventListener("click", (event) => {
  const button = event.target.closest(".sound-toggle");
  if (!button) return;
  const finger = button.dataset.finger;
  state[finger].enabled = !state[finger].enabled;
  button.classList.toggle("active", state[finger].enabled);
});

startAudioButton.addEventListener("click", () => {
  ensureAudio().catch((error) => {
    statusText.textContent = "Sound could not start in this browser.";
    console.error(error);
  });
});

window.addEventListener("resize", () => {
  resizeCanvas();
  seedParticles();
});

window.addEventListener("load", () => {
  resizeCanvas();
  seedParticles();
  requestAnimationFrame(animate);
  setTimeout(startTracking, 250);
});

// Общий движок атмосферы: туман, арт за туманом и звук места.
// Страницы переключаются без перезагрузки (ClientRouter), поэтому движок живёт между ними:
// музыка, ветер и свеча плавно перетекают от места к месту, и нажимать «звук» заново не нужно.
import { scenes, type Scene, type SceneName } from '../data/scenes';

const BELL_VOLUME = 0.01; // громкость колокола при клике, 0..1
const FADE = 2.5; // секунд на перетекание звука между местами
const SOUND_KEY = 'fog-sound'; // 'on' или 'off': выбор посетителя в этой вкладке

const root = document.documentElement;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Track { el: HTMLAudioElement; gain: GainNode }

let scene: Scene = scenes.quiet;
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let windMaster: GainNode | null = null;
let candleMaster: GainNode | null = null;
const tracks = new Map<string, Track>();
let currentTrack: string | null = null;
let noiseBrown: AudioBuffer | null = null;
let noiseWhite: AudioBuffer | null = null;
let enabled = false; // посетитель хочет звук
let calm = 0; // 0 вверху страницы, 1 когда прокрутили вниз: туман реже, арт темнее
let fogTarget = 1; // плотность тумана места; текущая плавно подтягивается к ней
let fogCur = 1;
let artSrc: string | null = null;
let started = false;

/* ------------------------------ состояние ------------------------------ */

function getPref(): boolean {
  try { return sessionStorage.getItem(SOUND_KEY) === 'on'; } catch { return false; }
}
function setPref(on: boolean) {
  try { sessionStorage.setItem(SOUND_KEY, on ? 'on' : 'off'); } catch { /* приватный режим */ }
}

function updateUI() {
  const m = document.getElementById('mute');
  if (!m) return;
  m.setAttribute('aria-pressed', String(enabled));
  const label = m.querySelector('.mute-label');
  if (label) label.textContent = enabled ? 'Звук' : 'Тишина';
}

/* -------------------------------- звук --------------------------------- */

function ramp(param: AudioParam, to: number, seconds: number) {
  if (!ctx) return;
  const now = ctx.currentTime;
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(to, now + seconds);
}

function makeNoises(c: AudioContext) {
  // Коричневый шум для ветра и пламени: 8 секунд с плавным швом, чтобы петля не щёлкала
  const len = c.sampleRate * 8;
  const fade = Math.floor(c.sampleRate * 0.5);
  const g = new Float32Array(len + fade);
  let last = 0;
  for (let i = 0; i < g.length; i++) {
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    g[i] = last * 3.5;
  }
  const brown = c.createBuffer(1, len, c.sampleRate);
  const b = brown.getChannelData(0);
  for (let i = 0; i < len; i++) {
    b[i] = i < fade ? g[i] * (i / fade) + g[len + i] * (1 - i / fade) : g[i];
  }
  // Белый шум для потрескивания
  const white = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
  const w = white.getChannelData(0);
  for (let i = 0; i < w.length; i++) w[i] = Math.random() * 2 - 1;
  noiseBrown = brown;
  noiseWhite = white;
}

function lfo(c: AudioContext, hz: number, depth: number, param: AudioParam) {
  const o = c.createOscillator();
  const g = c.createGain();
  o.frequency.value = hz;
  g.gain.value = depth;
  o.connect(g).connect(param);
  o.start();
}

/** Ветер звучит всегда, а громкость места задаёт общий регулятор windMaster (0 тишина). */
function buildWind(c: AudioContext, dest: AudioNode): GainNode {
  const level = c.createGain();
  level.gain.value = 0;
  level.connect(dest);
  const src = c.createBufferSource();
  src.buffer = noiseBrown;
  src.loop = true;
  const low = c.createBiquadFilter();
  low.type = 'bandpass'; low.frequency.value = 380; low.Q.value = 0.6;
  const high = c.createBiquadFilter();
  high.type = 'bandpass'; high.frequency.value = 900; high.Q.value = 2.5;
  const gLow = c.createGain(); gLow.gain.value = 0.35;
  const gHigh = c.createGain(); gHigh.gain.value = 0.04;
  src.connect(low).connect(gLow).connect(level);
  src.connect(high).connect(gHigh).connect(level);
  // порывы: медленные колебания высоты и силы
  lfo(c, 0.06, 140, low.frequency);
  lfo(c, 0.09, 0.12, gLow.gain);
  lfo(c, 0.047, 250, high.frequency);
  lfo(c, 0.07, 0.02, gHigh.gain);
  src.start();
  return level;
}

/* Свеча: настоящая запись горящей свечи (CC0, roisingleeson) в бесшовной петле. Если файл не загрузился, остаётся синтез ниже. */
const CANDLE_GAIN = 0.25; // громкость записи свечи; общий уровень задаётся scene.candle в scenes.ts
let candleReal = false;
let candleLevel: GainNode | null = null;
let hushGain: GainNode | null = null;
let candleLoading = false;
function loadCandle(c: AudioContext) {
  if (candleLoading) return;
  candleLoading = true;
  fetch('/audio/candle/candle.m4a')
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
    .then((ab) => c.decodeAudioData(ab))
    .then((buf) => {
      if (!candleLevel) return;
      const src = c.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const g = c.createGain();
      g.gain.value = CANDLE_GAIN;
      src.connect(g).connect(candleLevel);
      src.start(0, Math.random() * buf.duration);
      hushGain?.disconnect(); // синтетический гул больше не нужен
      candleReal = true;      // и синтетические щелчки тоже: в записи они настоящие
    })
    .catch(() => { /* нет файла: останется синтез */ });
}

function crackle(c: AudioContext, dest: AudioNode) {
  if (candleReal || !enabled || c.state !== 'running' || !noiseWhite || scene.candle < 0.01) return;
  const s = c.createBufferSource();
  s.buffer = noiseWhite;
  const hp = c.createBiquadFilter();
  hp.type = 'highpass'; hp.frequency.value = 1800 + Math.random() * 2500;
  const g = c.createGain();
  const t = c.currentTime;
  const peak = 0.04 + Math.random() * 0.12;
  const dur = 0.01 + Math.random() * 0.05;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(hp).connect(g).connect(dest);
  s.start(t, Math.random() * 1.5, dur + 0.02);
}
function buildCandle(c: AudioContext, dest: AudioNode): GainNode {
  const level = c.createGain();
  level.gain.value = 0;
  level.connect(dest);
  const hush = c.createBufferSource();
  hush.buffer = noiseBrown;
  hush.loop = true;
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 260;
  const gh = c.createGain(); gh.gain.value = 0.05;
  hush.connect(lp).connect(gh).connect(level);
  candleLevel = level;
  hushGain = gh;
  loadCandle(c);

  hush.start(0, 3.3);
  lfo(c, 0.31, 0.02, gh.gain);
  const tick = () => {
    crackle(c, level);
    window.setTimeout(tick, 90 + Math.random() * Math.random() * 1400);
  };
  window.setTimeout(tick, 400);
  return level;
}

/** Файл главной темы начинает качаться сразу при открытии сайта, а не после клика по «Войти». */
const prewarmed = new Map<string, HTMLAudioElement>();
function prewarm(src: string) {
  if (prewarmed.has(src)) return;
  const el = new Audio();
  el.preload = 'auto';
  el.src = src;
  el.load();
  prewarmed.set(src, el);
}
if (typeof window !== 'undefined' && scenes.home.music) prewarm(scenes.home.music.src);

function getTrack(src: string): Track {
  let t = tracks.get(src);
  if (t) return t;
  const el = prewarmed.get(src) ?? new Audio(src);
  el.loop = true;
  el.preload = 'auto';
  const gain = ctx!.createGain();
  gain.gain.value = 0;
  ctx!.createMediaElementSource(el).connect(gain).connect(master!);
  t = { el, gain };
  tracks.set(src, t);
  return t;
}

function ensureGraph() {
  if (ctx) return;
  const AC = window.AudioContext || (window as any).webkitAudioContext;
  ctx = new AC({ latencyHint: 'interactive' }) as AudioContext;
  master = ctx.createGain();
  master.gain.value = 0;
  master.connect(ctx.destination);
  makeNoises(ctx);
  // почти неслышный «пилот-сигнал»: не даёт аудиоустройству заснуть
  const keep = ctx.createOscillator();
  const keepGain = ctx.createGain();
  keepGain.gain.value = 0.00005;
  keep.connect(keepGain).connect(master);
  keep.start();
  windMaster = buildWind(ctx, master);
  loadFlips();
  candleMaster = buildCandle(ctx, master);
}

/** Подтягивает звук к настройкам текущего места: ветер, свеча и музыка перетекают плавно. */
function applyScene() {
  if (!ctx || !master || !windMaster || !candleMaster) return;
  ramp(windMaster.gain, scene.wind, FADE);
  ramp(candleMaster.gain, scene.candle, FADE);

  const want = scene.music?.src ?? null;
  if (currentTrack && currentTrack !== want) {
    const oldSrc = currentTrack;
    const old = tracks.get(oldSrc);
    if (old) {
      ramp(old.gain.gain, 0, FADE);
      window.setTimeout(() => { if (currentTrack !== oldSrc) old.el.pause(); }, FADE * 1000 + 100);
    }
  }
  currentTrack = want;
  if (want && scene.music) {
    const t = getTrack(want);
    ramp(t.gain.gain, scene.music.volume, FADE);
    if (enabled) t.el.play().catch(() => {}); // если браузер не пускает без касания, сыграет после него
  }
}

function applyAudioState() {
  if (!ctx || !master) return;
  if (enabled) {
    ctx.resume().catch(() => {});
    applyScene();
    ramp(master.gain, 1, 0.8);
  } else {
    ramp(master.gain, 0, 0.4);
    window.setTimeout(() => { if (!enabled) tracks.forEach((t) => t.el.pause()); }, 450);
  }
}

function setSound(on: boolean) {
  enabled = on;
  setPref(on);
  if (on) ensureGraph();
  applyAudioState();
  updateUI();
}

/** Колокол идёт мимо общей громкости и продолжает звенеть, пока открывается новая страница. */
function bell(freq: number) {
  if (!enabled || !ctx || ctx.state !== 'running') return;
  const now = ctx.currentTime;
  const out = ctx.createGain();
  out.gain.value = BELL_VOLUME;
  out.connect(ctx.destination);
  [1, 2.76, 5.4, 8.93].forEach((ratio, i) => {
    const o = ctx!.createOscillator();
    const g = ctx!.createGain();
    o.type = 'sine';
    o.frequency.value = freq * ratio;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(1 / (i + 1), now + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 2.6 / (i + 1));
    o.connect(g).connect(out);
    o.start(now);
    o.stop(now + 2.8);
  });
}

/** Звук перелистывания: настоящие записи (CC0, StarNinjas), случайная на каждый раз; если не загрузились, синтез. */
const PAPER_VOLUME = 0.25; // громкость записей, 0..1 (записи нормализованы к тихому уровню)
const FLIP_FILES = [1, 3, 4, 5, 6, 8, 9, 10].map((n) => `/audio/flip/flip${n}.m4a`);
let flipBuffers: AudioBuffer[] = [];
let flipsLoading = false;
let lastFlip = -1;
function loadFlips() {
  if (flipsLoading || !ctx) return;
  flipsLoading = true;
  const c = ctx;
  FLIP_FILES.forEach((url) =>
    fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
      .then((ab) => c.decodeAudioData(ab))
      .then((buf) => { flipBuffers.push(buf); })
      .catch(() => { /* нет файла: останется синтез */ })
  );
}

function paper(dir = 1) {
  if (!enabled || !ctx || !master || ctx.state !== 'running') return;
  if (flipBuffers.length) {
    let i = Math.floor(Math.random() * flipBuffers.length);
    if (flipBuffers.length > 1 && i === lastFlip) i = (i + 1) % flipBuffers.length; // не два раза подряд одно и то же
    lastFlip = i;
    const src = ctx.createBufferSource();
    src.buffer = flipBuffers[i];
    src.playbackRate.value = (dir > 0 ? 1 : 0.94) + (Math.random() - 0.5) * 0.08;
    const g = ctx.createGain();
    g.gain.value = PAPER_VOLUME * (0.85 + Math.random() * 0.3);
    src.connect(g).connect(master);
    src.start();
    return;
  }
  synthPaper(dir);
}

/** Запасной вариант: один короткий взмах шума. */
function synthPaper(dir: number) {
  if (!ctx || !master || !noiseWhite) return;
  const now = ctx.currentTime;
  const src = ctx.createBufferSource();
  src.buffer = noiseWhite;
  src.playbackRate.value = 0.85 + Math.random() * 0.3;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 900;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 0.7;
  bp.frequency.setValueAtTime(dir > 0 ? 1800 : 3200, now);
  bp.frequency.exponentialRampToValueAtTime(dir > 0 ? 3000 : 1900, now + 0.35);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(0.1, now + 0.09);
  g.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
  src.connect(hp).connect(bp).connect(g).connect(master);
  src.start(now, Math.random() * 0.8);
  src.stop(now + 0.5);
}

/** Если страница открылась «с нуля» без клика, браузер молчит: включим звук при первом касании. */
function armUnlock() {
  const unlock = () => { if (enabled) applyAudioState(); };
  (['pointerdown', 'keydown', 'touchend'] as const).forEach((ev) =>
    window.addEventListener(ev, unlock, { once: true, passive: true })
  );
}

/* ------------------------------ арт и туман ----------------------------- */

function setArt(src: string | null) {
  const el = document.getElementById('backdrop');
  if (!el || artSrc === src) return;
  artSrc = src;
  const delay = el.classList.contains('has-art') ? 1200 : 0; // старый арт сначала гаснет
  el.classList.remove('has-art');
  if (!src) return;
  const img = new Image();
  img.onload = () => {
    window.setTimeout(() => {
      if (artSrc !== src) return;
      el.style.backgroundImage = `url(${src})`;
      el.classList.add('has-art');
    }, delay);
  };
  img.src = src;
}

function onScroll() {
  calm = Math.min(1, scrollY / (innerHeight * 0.8));
  root.style.setProperty('--calm', calm.toFixed(3));
}

function startFog() {
  const canvas = document.getElementById('fog') as HTMLCanvasElement | null;
  const gl = canvas && (canvas.getContext('webgl', { premultipliedAlpha: true }) as WebGLRenderingContext | null);
  if (!canvas || !gl) { root.classList.add('no-gl'); return; }

  const vs = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }';
  const fs = `
      #ifdef GL_FRAGMENT_PRECISION_HIGH
      precision highp float;
      #else
      precision mediump float;
      #endif
      uniform vec2 r; uniform float t; uniform vec2 m; uniform float k;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){
        vec2 i = floor(p), f = fract(p);
        f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x),
                   mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      // oct = Detail, gain = Roughness, 2.1 = Lacunarity (как в ноде Noise Texture в Blender)
      float fbm(vec2 p, float oct, float gain){
        float v = 0.0, a = 1.0, s = 0.0;
        for (int i = 0; i < 7; i++){
          if (float(i) >= oct) break;
          v += a * n(p); s += a;
          p = p * 2.1 + vec2(17.3, 4.1);
          a *= gain;
        }
        return v / s;
      }
      // пласт тумана: вытянут по горизонтали, едет только вбок, по вертикали лишь слегка волнуется
      float bank(vec2 uv, float fx, float fy, float speed, float seed, float oct){
        vec2 p = vec2(uv.x * fx - t * speed, uv.y * fy + seed);
        p.x += 0.35 * (n(vec2(p.y * 1.3 + seed, t * 0.02)) - 0.5); // лёгкое искажение (Distortion)
        p.y += 0.7 * (n(vec2(p.x * 0.4 + seed, t * 0.03)) - 0.5);
        return fbm(p, oct, 0.55);
      }
      vec4 over(vec4 acc, vec3 col, float a){
        return vec4(col * a + acc.rgb * (1.0 - a), a + acc.a * (1.0 - a));
      }
      void main(){
        vec2 uv = gl_FragCoord.xy / r.y;
        vec2 st = gl_FragCoord.xy / r;
        float d = length(gl_FragCoord.xy - m) / (r.y * 0.34);
        float hole = mix(0.15, 1.0, smoothstep(0.0, 1.0, d));

        // три пласта на разной «глубине»: чем ближе, тем быстрее, плотнее и светлее
        float fine  = fbm(vec2(uv.x * 5.0 - t * 0.11, uv.y * 16.0), 3.0, 0.5); // тонкие горизонтальные прядки
        float farD  = smoothstep(0.34, 0.72, bank(uv, 0.55, 2.2, 0.025, 1.7, 4.0));
        float midD  = smoothstep(0.36, 0.70, bank(uv, 0.80, 3.0, 0.050, 6.3, 5.0)) * (0.7 + 0.6 * fine);
        float nearD = smoothstep(0.38, 0.68, bank(uv, 1.10, 3.8, 0.085, 11.9, 6.0)) * (0.55 + 0.9 * fine);

        float low = 1.0 - smoothstep(0.0, 0.85, st.y);
        float yb = (st.y - 0.38) / 0.30;
        float midBand = exp(-yb * yb);
        float side = smoothstep(0.5, 1.0, abs(st.x - 0.5) * 2.0);

        float aFar  = farD * 0.30 * (0.5 + 0.5 * low) * mix(0.4, 1.0, hole);
        float aMid  = midD * 0.40 * midBand * hole;
        float aNear = nearD * clamp(low * 0.9 + side * 0.35 + 0.15, 0.0, 1.0) * 0.6 * hole;

        vec4 acc = vec4(0.0);
        acc = over(acc, vec3(0.42, 0.48, 0.49), aFar);
        acc = over(acc, vec3(0.62, 0.68, 0.67), aMid);
        acc = over(acc, vec3(0.80, 0.84, 0.82), aNear);
        acc += (h(gl_FragCoord.xy + fract(t)) - 0.5) * 0.004 * acc.a; // чтобы в тёмных градиентах не было ступенек
        acc *= k; // общая плотность тумана (меньше при прокрутке вниз)
        gl_FragColor = acc;
      }`;
  const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const uR = gl.getUniformLocation(prog, 'r');
  const uT = gl.getUniformLocation(prog, 't');
  const uM = gl.getUniformLocation(prog, 'm');
  const uK = gl.getUniformLocation(prog, 'k');

  const scale = 0.5; // туман мягкий, разрешение можно снижать ради слабых телефонов
  const resize = () => {
    canvas.width = Math.floor(innerWidth * scale);
    canvas.height = Math.floor(innerHeight * scale);
    gl.viewport(0, 0, canvas.width, canvas.height);
  };
  resize();
  addEventListener('resize', resize);

  // светлое пятно следует за курсором или пальцем; без ввода медленно плывёт само
  let target = { x: innerWidth / 2, y: innerHeight * 0.55 };
  const cur = { ...target };
  let touched = false;
  const move = (x: number, y: number) => { target = { x, y }; touched = true; };
  addEventListener('pointermove', (e) => move(e.clientX, e.clientY));
  addEventListener('touchmove', (e) => move(e.touches[0].clientX, e.touches[0].clientY), { passive: true });

  const FOG_SPEED = 0.9; // общая скорость тумана: больше быстрее, меньше медленнее
  const frame = (ms: number) => {
    const t = (ms / 1000) * (reduce ? FOG_SPEED * 0.18 : FOG_SPEED);
    if (!touched) target = { x: innerWidth * (0.5 + 0.18 * Math.sin(t * 0.15)), y: innerHeight * (0.55 + 0.1 * Math.cos(t * 0.11)) };
    cur.x += (target.x - cur.x) * 0.06;
    cur.y += (target.y - cur.y) * 0.06;
    fogCur += (fogTarget - fogCur) * 0.03; // при смене места туман плавно густеет или редеет
    gl.uniform2f(uR, canvas.width, canvas.height);
    gl.uniform1f(uT, t);
    gl.uniform1f(uK, fogCur * (1.0 - 0.5 * calm));
    gl.uniform2f(uM, cur.x * scale, (innerHeight - cur.y) * scale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/* ----------------------------- смена страниц ---------------------------- */

/** Срабатывает при первой загрузке и после каждого перехода: читаем место новой страницы. */
function onPageLoad() {
  const el = document.getElementById('atmosphere');
  const name = (el?.dataset.scene ?? 'quiet') as SceneName;
  scene = scenes[name] ?? scenes.quiet;
  fogTarget = scene.fog;
  onScroll();
  setArt(scene.art);
  updateUI();
  if (enabled && ctx) applyScene();
}

/** Astro при переходе сбрасывает атрибуты <html>, поэтому нужные классы переносим вручную. */
function onBeforeSwap(e: Event) {
  const next = (e as any).newDocument?.documentElement as HTMLElement | undefined;
  if (!next) return;
  ['entered', 'no-gl'].forEach((c) => { if (root.classList.contains(c)) next.classList.add(c); });
}

function onClick(e: MouseEvent) {
  const target = e.target as Element | null;
  // колокол: звенит по клику на любой ссылке или кнопке с data-bell
  const el = target?.closest<HTMLElement>('[data-bell]');
  if (el && enabled && ctx && ctx.state === 'running') bell(Number(el.dataset.bell));
  // кнопка звука: общая для всех страниц
  if (target?.closest('#mute')) setSound(!enabled);
}

/* --------------------------------- старт -------------------------------- */

function init() {
  if (started) return; // скрипт один на все страницы сессии
  started = true;

  addEventListener('scroll', onScroll, { passive: true });
  startFog();
  document.addEventListener('click', onClick, true);
  document.addEventListener('astro:before-swap', onBeforeSwap);
  document.addEventListener('astro:page-load', onPageLoad);

  enabled = getPref();
  onPageLoad();
  fogCur = fogTarget;
  if (enabled) { setSound(true); armUnlock(); }

  // звук не прерываем, когда человек ушёл на другую вкладку: музыка играет дальше.
  // Возвращаясь, просто убеждаемся, что аудио не уснуло.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && enabled && ctx) applyAudioState();
  });
  addEventListener('pageshow', (e) => {
    if ((e as PageTransitionEvent).persisted) applyAudioState();
  });
}

export const atmosphere = { init, setSound, bell, paper, isOn: () => enabled };

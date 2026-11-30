// Общий движок атмосферы: туман, арт за туманом, звук места и колокол по клику.
// Одна копия на страницу: Atmosphere.astro вызывает init(), а страницы могут звать setSound() и bell().
import { scenes, type Scene, type SceneName } from '../data/scenes';

const BELL_VOLUME = 0.01; // громкость колокола при клике, 0..1
const LEAVE_MS = 450; // сколько звучит колокол и гаснет звук перед переходом
const SOUND_KEY = 'fog-sound'; // 'on' или 'off': выбор посетителя в этой вкладке

const root = document.documentElement;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

let scene: Scene = scenes.quiet;
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let musicEl: HTMLAudioElement | null = null;
let noiseBrown: AudioBuffer | null = null;
let noiseWhite: AudioBuffer | null = null;
let enabled = false; // посетитель хочет звук
let calm = 0; // 0 вверху страницы, 1 когда прокрутили вниз: туман реже, арт темнее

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

function buildWind(c: AudioContext, dest: AudioNode, level: number) {
  const src = c.createBufferSource();
  src.buffer = noiseBrown;
  src.loop = true;
  const low = c.createBiquadFilter();
  low.type = 'bandpass'; low.frequency.value = 380; low.Q.value = 0.6;
  const high = c.createBiquadFilter();
  high.type = 'bandpass'; high.frequency.value = 900; high.Q.value = 2.5;
  const gLow = c.createGain(); gLow.gain.value = 0.35 * level;
  const gHigh = c.createGain(); gHigh.gain.value = 0.04 * level;
  src.connect(low).connect(gLow).connect(dest);
  src.connect(high).connect(gHigh).connect(dest);
  // порывы: медленные колебания высоты и силы
  lfo(c, 0.06, 140, low.frequency);
  lfo(c, 0.09, 0.12 * level, gLow.gain);
  lfo(c, 0.047, 250, high.frequency);
  lfo(c, 0.07, 0.02 * level, gHigh.gain);
  src.start();
}

function crackle(c: AudioContext, dest: AudioNode, level: number) {
  if (!enabled || c.state !== 'running' || !noiseWhite) return;
  const s = c.createBufferSource();
  s.buffer = noiseWhite;
  const hp = c.createBiquadFilter();
  hp.type = 'highpass'; hp.frequency.value = 1800 + Math.random() * 2500;
  const g = c.createGain();
  const t = c.currentTime;
  const peak = (0.04 + Math.random() * 0.12) * level;
  const dur = 0.01 + Math.random() * 0.05;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(hp).connect(g).connect(dest);
  s.start(t, Math.random() * 1.5, dur + 0.02);
}

function buildCandle(c: AudioContext, dest: AudioNode, level: number) {
  // тихий гул пламени
  const hush = c.createBufferSource();
  hush.buffer = noiseBrown;
  hush.loop = true;
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 260;
  const gh = c.createGain(); gh.gain.value = 0.05 * level;
  hush.connect(lp).connect(gh).connect(dest);
  hush.start(0, 3.3);
  lfo(c, 0.31, 0.02 * level, gh.gain);
  // редкое случайное потрескивание
  const tick = () => {
    crackle(c, dest, level);
    window.setTimeout(tick, 90 + Math.random() * Math.random() * 1400);
  };
  window.setTimeout(tick, 400);
}

function buildMusic(c: AudioContext, dest: AudioNode) {
  if (!scene.music) return;
  musicEl = new Audio(scene.music.src);
  musicEl.loop = true;
  musicEl.preload = 'auto';
  const g = c.createGain();
  g.gain.value = scene.music.volume;
  c.createMediaElementSource(musicEl).connect(g).connect(dest);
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
  if (scene.wind > 0) buildWind(ctx, master, scene.wind);
  if (scene.candle > 0) buildCandle(ctx, master, scene.candle);
  buildMusic(ctx, master);
}

function rampMaster(to: number, seconds: number) {
  if (!ctx || !master) return;
  const now = ctx.currentTime;
  master.gain.cancelScheduledValues(now);
  master.gain.setValueAtTime(master.gain.value, now);
  master.gain.linearRampToValueAtTime(to, now + seconds);
}

function applyAudioState() {
  if (!ctx) return;
  if (enabled) {
    ctx.resume().catch(() => {});
    musicEl?.play().catch(() => {}); // если браузер не пускает без клика, сыграет после первого касания
    rampMaster(1, 1.5);
  } else {
    rampMaster(0, 0.4);
    window.setTimeout(() => { if (!enabled) musicEl?.pause(); }, 450);
  }
}

function setSound(on: boolean) {
  enabled = on;
  setPref(on);
  if (on) ensureGraph();
  applyAudioState();
  updateUI();
}

/** Колокол: звучит только по клику. Идёт мимо общей громкости, чтобы не гаснуть при переходе. */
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

/** Уходим на другую страницу: звенит колокол, звук и экран гаснут, потом переход. */
function leave(href: string) {
  root.classList.add('leaving');
  rampMaster(0, LEAVE_MS / 1000);
  window.setTimeout(() => { location.href = href; }, reduce ? 250 : LEAVE_MS);
}

function bindBells() {
  document.querySelectorAll<HTMLElement>('[data-bell]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (!enabled || !ctx || ctx.state !== 'running') return; // без звука просто переходим
      bell(Number(el.dataset.bell));
      const a = el.closest('a') as HTMLAnchorElement | null;
      const modified = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e as MouseEvent).button !== 0;
      if (a && a.href && a.target !== '_blank' && !modified && new URL(a.href).origin === location.origin) {
        e.preventDefault();
        leave(a.href);
      }
    });
  });
}

function bindMute() {
  document.getElementById('mute')?.addEventListener('click', () => setSound(!enabled));
}

/** Если страница открылась без клика, браузер молчит: включим звук при первом касании. */
function armUnlock() {
  const unlock = () => {
    if (!enabled) return;
    ctx?.resume().catch(() => {});
    musicEl?.play().catch(() => {});
  };
  (['pointerdown', 'keydown', 'touchend'] as const).forEach((ev) =>
    window.addEventListener(ev, unlock, { once: true, passive: true })
  );
}

/* ------------------------------ арт и туман ----------------------------- */

function loadArt(src: string | null) {
  const el = document.getElementById('backdrop');
  if (!el || !src) return;
  const img = new Image();
  img.onload = () => { el.style.backgroundImage = `url(${src})`; el.classList.add('has-art'); };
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
    gl.uniform2f(uR, canvas.width, canvas.height);
    gl.uniform1f(uT, t);
    gl.uniform1f(uK, scene.fog * (1.0 - 0.5 * calm));
    gl.uniform2f(uM, cur.x * scale, (innerHeight - cur.y) * scale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/* --------------------------------- старт -------------------------------- */

function init() {
  const el = document.getElementById('atmosphere');
  const name = (el?.dataset.scene ?? 'quiet') as SceneName;
  scene = scenes[name] ?? scenes.quiet;

  onScroll();
  addEventListener('scroll', onScroll, { passive: true });
  loadArt(scene.art);
  startFog();
  bindBells();
  bindMute();

  enabled = getPref();
  updateUI();
  if (enabled) { setSound(true); armUnlock(); }

  // фоновая вкладка молчит
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) { ctx.suspend().catch(() => {}); musicEl?.pause(); }
    else if (enabled) { ctx.resume().catch(() => {}); musicEl?.play().catch(() => {}); }
  });
  // вернулись кнопкой «назад»: убираем затемнение перехода и возвращаем звук
  addEventListener('pageshow', (e) => {
    if ((e as PageTransitionEvent).persisted) { root.classList.remove('leaving'); applyAudioState(); }
  });
}

export const atmosphere = { init, setSound, bell, isOn: () => enabled };

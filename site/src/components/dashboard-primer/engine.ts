import {FULLSCREEN_VERT, fullscreenTriangle, link, uniforms} from './gl';
import {clamp, easeInOutSine, lerp} from './motion';
import {prefersReducedMotion, watchVisible} from './useNear';
import {PRIMER_FRAG, RIM, ROWS, SCENE_FRAG} from './shader';

const ASPECT = 5.2; // bar width / height
/** An honest installer: quick at first, a pause, a sprint, a crawl… then 99%. (seconds, painted fraction) */
const PLAN: [number, number][] = [
  [0, 0],
  [1.8, 0.05],
  [7.4, 0.36],
  [9.2, 0.36],
  [14.6, 0.82],
  [17.8, 0.91],
  [19.6, 0.99],
];
const STALL = 7; // s at 99%
const FLASH = 0.75;
const RAIN = 2.8;
const HURRY = 4; // time runs this much faster while you hold the bar
const COATS = 47;

type Phase = 'paint' | 'stall' | 'flash' | 'rain';
const PHASE_ID: Record<Phase, number> = {paint: 0, stall: 1, flash: 2, rain: 3};

export class PrimerEngine {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private bar: HTMLElement;
  private cap: HTMLElement;
  private gl: WebGL2RenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private sceneProg: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private us: Record<string, WebGLUniformLocation | null> = {};
  private T: {fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number} | null = null;

  private W = 0;
  private H = 0;
  private dpr = 1;
  private box = {x: 0, y: 0, w: 0, h: 0};
  private A = 5.5;

  private phase: Phase = 'paint';
  private pt = 0; // seconds into the phase
  private coat = 1;
  private progress = 0;
  private target = 0;
  private scaf = 0.35;
  private scafV = 0;
  private runner = 2;
  private runGoal = 0; // 0 → scaffold, 1 → van
  private runDir = 1;
  private hurry = false;
  private caption = '';
  private time = 0;

  private raf = 0;
  private last = 0;
  private visible = true;
  private alive = true;
  private reduced = prefersReducedMotion();
  private cleanups: (() => void)[] = [];

  constructor(root: HTMLElement) {
    this.root = root;
    this.canvas = root.querySelector('.pm-gl')!;
    this.bar = root.querySelector('.pm-bar')!;
    this.cap = root.querySelector('.pm-cap')!;
    this.initGL();
    // Progress is controlled by actual market-loading milestones.
    this.fit();
    const ro = new ResizeObserver(() => this.fit());
    ro.observe(root);
    this.cleanups.push(() => ro.disconnect());
    this.cleanups.push(
      watchVisible(root, (v) => {
        this.visible = v;
        if (v) this.start();
      }),
    );
    this.writeState();
    this.start();
  }

  setProgress(progress: number) { this.target = Math.min(1, Math.max(0, progress)); }

  destroy() {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    this.cleanups.forEach((f) => f());
    if (this.gl) { if (this.T) { this.gl.deleteFramebuffer(this.T.fb); this.gl.deleteTexture(this.T.tex); } if(this.prog)this.gl.deleteProgram(this.prog); if(this.sceneProg)this.gl.deleteProgram(this.sceneProg); if(this.vao)this.gl.deleteVertexArray(this.vao); }
  }

  // ── Events: hold the bar to hurry them up ───────────────────────────────────
  private bind() {
    const bar = this.bar;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      bar.addEventListener(type, fn as EventListener);
      this.cleanups.push(() => bar.removeEventListener(type, fn as EventListener));
    };
    const set = (v: boolean) => {
      this.hurry = v;
      bar.classList.toggle('is-hurrying', v);
      bar.setAttribute('aria-pressed', String(v));
    };
    on('pointerdown', (e) => {
      if (e.button !== 0) return;
      bar.setPointerCapture(e.pointerId);
      set(true);
    });
    on('pointerup', () => set(false));
    on('pointercancel', () => set(false));
    on('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (!e.repeat) set(!this.hurry);
      }
    });
    on('blur', () => set(false));
  }

  // ── Fit ─────────────────────────────────────────────────────────────────────
  private fit() {
    const r = this.root.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.W = r.width;
    this.H = r.height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.min(this.W * (this.W < 760 ? 0.94 : 0.84), 1180);
    const h = w / ASPECT;
    const cy = this.H * 0.47;
    this.box = {x: (this.W - w) / 2, y: cy - h / 2, w, h};
    this.A = (w - 2 * RIM * h) / (h * (1 - 2 * RIM));
    Object.assign(this.bar.style, {left: `${this.box.x}px`, top: `${this.box.y}px`, width: `${w}px`, height: `${h}px`, borderRadius: `${h / 2}px`});
    this.cap.style.top = `${this.box.y + h + Math.max(22, h * 0.22)}px`;
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
    this.makeTarget();
    this.start();
  }

  private makeTarget() {
    const gl = this.gl;
    if (!gl) return;
    const w = Math.ceil(this.A * ROWS) + 1;
    if (this.T && this.T.w === w) return;
    if (this.T) {
      gl.deleteFramebuffer(this.T.fb);
      gl.deleteTexture(this.T.tex);
    }
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.T = {fb, tex, w, h: ROWS};
  }

  // ── Frame ───────────────────────────────────────────────────────────────────
  private start() {
    if (!this.raf && this.alive && this.visible && this.gl) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    }
  }

  private frame = (now: number) => {
    this.raf = 0;
    if (!this.alive || !this.visible) return;
    const dt = Math.min(1 / 30, (now - this.last) / 1000);
    this.last = now;
    this.update(dt * (this.hurry ? HURRY : 1));
    this.render();
    this.raf = requestAnimationFrame(this.frame);
  };

  private plan(t: number) {
    for (let i = 0; i < PLAN.length - 1; i++) {
      const [t0, p0] = PLAN[i];
      const [t1, p1] = PLAN[i + 1];
      if (t < t1) return lerp(p0, p1, easeInOutSine(clamp((t - t0) / (t1 - t0))));
    }
    return PLAN[PLAN.length - 1][1];
  }

  private update(dt: number) {
    this.time += dt * (this.reduced ? 0.5 : 1);
    this.pt += dt;
    // The host reports real loading milestones; never run a fabricated timer to completion.
    this.progress += (this.target - this.progress) * Math.min(1, dt * 6);

    // Scaffold: rolled along behind the wet edge; wheeled over to the van while it rains.
    const front = this.progress * (this.A + 0.1) - 0.05;
    const goal = this.phase === 'rain' ? this.A - 1.15 : clamp(front - 0.1, 0.35, this.A - 1.15);
    const k = this.phase === 'paint' && this.pt > 1.6 ? 40 : 7;
    this.scafV += (k * (goal - this.scaf) - 2 * Math.sqrt(k) * 0.95 * this.scafV) * dt;
    this.scaf += this.scafV * dt;

    // Runner: buckets from the van to the scaffold and back; stands about at 99%; runs for the van in the rain.
    const van = this.A - 0.95;
    const sc = this.scaf + 0.32;
    if (this.phase === 'rain') this.runGoal = 1;
    const target = this.runGoal === 1 ? van : Math.min(sc, van - 0.1);
    const speed = this.phase === 'rain' ? 1.3 : 0.45;
    if (this.phase !== 'stall') {
      const d = target - this.runner;
      if (Math.abs(d) < 0.02) {
        if (this.phase !== 'rain') this.runGoal = 1 - this.runGoal;
      } else {
        this.runDir = Math.sign(d);
        this.runner += this.runDir * Math.min(Math.abs(d), speed * dt);
      }
    }
    this.writeState();
  }

  private go(p: Phase) {
    this.phase = p;
    this.pt = 0;
  }

  private writeState() {
    const pct = Math.round(this.target * 100);
    const text = 'Loading your markets…';
    if (text !== this.caption) { this.caption = text; this.cap.textContent = text; }
    this.bar.setAttribute('aria-valuenow', String(pct));
    this.bar.setAttribute('aria-valuetext', text);
  }

  private render() {
    const gl = this.gl;
    const T = this.T;
    if (!gl || !this.prog || !this.sceneProg || !T) return;
    const d = this.dpr;
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fb);
    gl.viewport(0, 0, T.w, T.h);
    gl.useProgram(this.sceneProg);
    const us = this.us;
    gl.uniform1f(us.uA, this.A);
    gl.uniform1f(us.uTime, this.time);
    gl.uniform1f(us.uProg, this.progress);
    gl.uniform1f(us.uScaf, this.scaf);
    gl.uniform1f(us.uRunner, this.runner);
    gl.uniform1f(us.uRunDir, this.runDir);
    gl.uniform1i(us.uPhase, PHASE_ID[this.phase]);
    gl.uniform1f(us.uWash, this.phase === 'rain' ? clamp(this.pt / (RAIN * 0.85)) : -1);
    gl.uniform1i(us.uPct, Math.round(this.target * 100));
    gl.uniform1i(us.uCoat, this.coat);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    const u = this.u;
    gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
    gl.uniform4f(u.uBox, this.box.x * d, this.box.y * d, this.box.w * d, this.box.h * d);
    const f = this.phase === 'flash' ? (this.pt < 0.08 ? this.pt / 0.08 : 1 - (this.pt - 0.08) / (FLASH - 0.08)) : 0;
    gl.uniform1f(u.uFlash, this.reduced ? f * 0.4 : clamp(f));
    gl.uniform2f(u.uTexN, T.w, T.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, T.tex);
    gl.uniform1i(u.uScene, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ── GL ──────────────────────────────────────────────────────────────────────
  private initGL() {
    const gl = this.canvas.getContext('webgl2', {premultipliedAlpha: true, alpha: true, antialias: false});
    if (!gl) {
      this.root.classList.add('pm--flat');
      return;
    }
    const prog = link(gl, FULLSCREEN_VERT, PRIMER_FRAG, ['aPos'], 'primer');
    const sceneProg = link(gl, FULLSCREEN_VERT, SCENE_FRAG, ['aPos'], 'primer-cells');
    if (!prog || !sceneProg) {
      this.root.classList.add('pm--flat');
      return;
    }
    this.gl = gl;
    this.prog = prog;
    this.sceneProg = sceneProg;
    this.vao = fullscreenTriangle(gl);
    this.u = uniforms(gl, prog, ['uRes', 'uBox', 'uFlash', 'uScene', 'uTexN']);
    this.us = uniforms(gl, sceneProg, ['uA', 'uTime', 'uProg', 'uScaf', 'uRunner', 'uRunDir', 'uPhase', 'uWash', 'uPct', 'uCoat']);
    this.T = null;
    const lost = (e: Event) => {
      e.preventDefault();
      this.prog = null;
    };
    const restored = () => {
      this.initGL();
      this.makeTarget();
      this.start();
    };
    this.canvas.addEventListener('webglcontextlost', lost);
    this.canvas.addEventListener('webglcontextrestored', restored);
    this.cleanups.push(() => {
      this.canvas.removeEventListener('webglcontextlost', lost);
      this.canvas.removeEventListener('webglcontextrestored', restored);
    });
  }
}

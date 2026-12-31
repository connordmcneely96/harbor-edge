// The harbor at the top of the Bridge (runway 297 / 649O). It is a picture of real state, not decoration:
//   water level, the colour of the sky and the paint on the boats = how much of the Harbor MVP is built (night at 0%, sunrise
//   at 100%) · the beacon is lit = something needs you · a boat = a build under way.
// Every fact it shows is also written in words beside it. One WebGL drawing, no library. It settles to stillness after a
// short while, stops when it is off screen, and draws a single still picture when motion is turned down.

/** What the scene shows. Unknown stays unknown: no water mark is claimed without a count. */
export function sceneState(bridge, progress) {
  const mvp = (progress?.groups ?? []).find((g) => g.key === "harbor");
  const tide = mvp?.total ? (mvp.done + mvp.built) / mvp.total : null;
  return { tide, lit: needsYou(bridge).total > 0 && !bridge?.paused, boats: Math.min(3, (bridge?.building ?? []).filter((x) => !x.failed && !x.blocked).length) };
}

/** The tide part of the Bridge (runway 32): up to two short lines and the flags. Unreadable or not known shows nothing, never a low tide or 0. A flag with no https proof is dropped here too. */
export function tideView(t) {
  const none = { voyage: null, flag: null, calm: false, flags: [] };
  try {
    if (!t || typeof t !== "object") return none;
    const https = (u) => { try { const x = new URL(String(u)); return x.protocol === "https:" && !x.username && !x.password ? x.href : null; } catch { return null; } };
    const flags = (Array.isArray(t.flags) ? t.flags : []).map((f) => ({ title: String(f?.title ?? "").slice(0, 80), proof: https(f?.proof), at: Number(f?.at) || 0 })).filter((f) => f.title && f.proof);
    const newest = [...flags].sort((a, b) => b.at - a.at)[0] ?? null;
    const voyage = typeof t.lines?.voyage === "string" && t.lines.voyage ? t.lines.voyage.slice(0, 140) : null;
    const calm = t.tide?.state === "calm" && !newest;
    return { voyage, flag: newest, calm, flags };
  } catch { return none; }
}

/** Everything that waits on a person, counted once each. */
export function needsYou(d) {
  const decide = (d?.queue?.cards || 0) + (d?.queue?.specs || 0), failed = d?.builds?.failed || 0, stopped = d?.builds?.blocked || 0;
  return { decide, failed, stopped, total: decide + failed + stopped };
}

/** The headline, the line under it, and the one thing to do. */
export function heroWords(d) {
  if (!d) return { head: "Harbor", sub: "Reading the harbor…", go: null };
  if (!d.queue) return { head: "Can’t see the queue", sub: "Harbor couldn’t read what is waiting.", go: null };
  const n = needsYou(d), s = (k) => (k === 1 ? "" : "s");
  const sub = [
    n.failed && `${n.failed} build${s(n.failed)} failed`,
    n.stopped && `${n.stopped} build${s(n.stopped)} stopped`,
    d.queue?.specs && `${d.queue.specs} spec${s(d.queue.specs)} to approve`,
    d.queue?.cards && `${d.queue.cards} card${s(d.queue.cards)} to decide`,
  ].filter(Boolean).join(", ");
  if (n.total) return { head: `${n.total} need${n.total === 1 ? "s" : ""} you`, sub: `${sub[0].toUpperCase()}${sub.slice(1)}.${d.paused ? " Harbor is paused." : ""}`, go: n.decide ? { label: "Decide now", to: "decide" } : { label: "See the builds", to: "#/builds" } };
  if (d.paused) return { head: "Paused", sub: "Nothing new starts until someone resumes Harbor.", go: null };
  const at = (d.building ?? []).length;
  return { head: "All clear", sub: at ? `Nothing needs you. ${at} build${s(at)} under way.` : "Nothing needs you right now.", go: null };
}

const VERT = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
const FRAG = `precision highp float;
uniform vec2 S;uniform float T,W,L,B,R,G,P;uniform vec3 H;
float h1(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
float bx(vec2 p,vec2 c,vec2 b,float r){vec2 d=abs(p-c)-b+r;return length(max(d,0.))+min(max(d.x,d.y),0.)-r;}
float on(float d){return clamp(.5-d*R,0.,1.);}
const float K=2.7,X=22.,Y=34.;
vec3 boat(vec3 c,vec2 p,float x,float s){
  vec2 q=(p-vec2(x,W+sin(T*.9+x)*1.2))/s;
  float hull=max(max(abs(q.x-.5)-15.-q.y*.55,q.y-8.),-q.y-3.),cab=bx(q,vec2(-3.,11.),vec2(5.,4.),1.),mast=bx(q,vec2(5.,16.),vec2(.7,10.),.3);
  c=mix(c,vec3(.075,.13,.17),on(min(cab,mast)*s));c=mix(c,mix(vec3(.075,.13,.17),vec3(.86,.38,.22),P),on(hull*s));c=mix(c,vec3(.93,.95,.92),P*on(max(hull,abs(q.y-6.2)-.9)*s));
  c=mix(c,vec3(1.,.83,.45),on(bx(q,vec2(-3.,11.5),vec2(2.8,1.3),.3)*s));
  float l=length(q-vec2(5.,27.));return c+vec3(1.,.5,.3)*(on((l-1.3)*s)+.35*exp(-l*l*.02));
}
vec3 sky(vec2 p){
  float u=clamp((p.y-W)/(S.y-W),0.,1.);
  vec3 c=mix(H,vec3(.040,.092,.130),smoothstep(0.,.62,u));c=mix(c,vec3(.031,.078,.114),smoothstep(.5,1.,u));
  vec2 g=floor(p/3.);float st=step(.9965,h1(g))*smoothstep(.25,.8,u)*G;
  c+=vec3(.75,.85,.9)*st*(.35+.3*sin(T*.8+h1(g+3.)*40.))*smoothstep(1.4,.2,length(p-g*3.-1.5));
  float r1=W+16.+22.*ns(vec2(p.x*.011+4.,1.))+5.*ns(vec2(p.x*.05,9.)),r2=W+4.+15.*ns(vec2(p.x*.017+31.,5.));
  c=mix(c,mix(H,vec3(.05,.105,.145),.72),on(p.y-r1));c=mix(c,vec3(.040,.085,.117),on(p.y-r2));
  vec2 k=vec2(floor(p.x/7.),0.);float lx=(k.x+.5)*7.,ly=W+3.+6.*h1(k+7.);
  c+=vec3(1.,.72,.4)*step(.72,h1(k+1.))*step(S.x*.42,p.x)*.55*smoothstep(1.5,.3,length(p-vec2(lx,ly)));
  vec2 m=(p-vec2(X,Y))/K;float ly2=11.5;vec2 lamp=vec2(X+17.*K,Y+22.*K);
  vec2 e=p-vec2(X+34.*K,Y+22.*K);float sw=sin(T*.35)*.045;e.y-=e.x*(.10+sw);
  float w=11.+max(e.x,0.)*.17,bm=smoothstep(w,w*.25,abs(e.y))*step(0.,e.x);
  c+=vec3(1.,.80,.36)*bm*L*(.34*exp(-e.x/260.)+.10);
  float d=length(p-lamp);c+=vec3(1.,.74,.32)*(.06+.30*L)*exp(-d*d/2600.);
  float piers=min(bx(m,vec2(5.5,22.),vec2(5.5,30.),2.6),bx(m,vec2(28.5,22.),vec2(5.5,30.),2.6))*K;
  vec3 pc=mix(vec3(.20,.50,.45),vec3(.43,.83,.74),clamp((m.y-2.)/42.,0.,1.));pc+=vec3(1.,.72,.3)*L*.28*exp(-abs(m.y-22.)/9.)*(1.-smoothstep(0.,11.,abs(m.x-17.)-6.));
  c=mix(c,pc,on(piers));
  float lb=bx(m,vec2(17.,22.),vec2(6.4,5.),.4)*K;c=mix(c,mix(vec3(.45,.37,.18),vec3(1.,.83,.38),L),on(lb));
  return c;
}
void main(){
  vec2 p=gl_FragCoord.xy/R;vec3 c;
  if(p.y>=W){c=sky(p);if(B>0.)c=boat(c,p,S.x*.62,1.);if(B>1.)c=boat(c,p,S.x*.86,.78);if(B>2.)c=boat(c,p,S.x*.46,.62);}
  else{
    float z=(W-p.y),f=1./(z*.055+.35);
    float a=ns(vec2(p.x*.045*f+T*.16,z*.42*f+T*.5)),b=ns(vec2(p.x*.11*f-T*.22,z*.9*f+T*.8));
    float w=(a+b*.5-.75);vec2 q=vec2(p.x+w*(3.+z*.34),W+z*1.05+w*(2.+z*.30));
    c=sky(q);if(B>0.)c=boat(c,q,S.x*.62,1.);if(B>1.)c=boat(c,q,S.x*.86,.78);if(B>2.)c=boat(c,q,S.x*.46,.62);
    c=mix(c*vec3(.66,.80,.86),vec3(.028,.075,.105),clamp(z/84.,0.,.7));
    c+=H*.55*smoothstep(.36,.62,w)*exp(-z/38.);c+=vec3(.10,.17,.19)*smoothstep(1.6,0.,z);
  }
  c+=(h1(gl_FragCoord.xy)-.5)/200.;
  c=mix(c,vec3(.031,.078,.114),smoothstep(26.,0.,p.y));gl_FragColor=vec4(c,1.);
}`;

/** The light on the horizon follows the clock: dawn, day, dusk, night. The sky above stays dark enough to read on. */
export function horizon(hour) {
  const stops = [[0, [0.075, 0.165, 0.215]], [5, [0.1, 0.17, 0.23]], [6.5, [0.55, 0.32, 0.28]], [8.5, [0.29, 0.42, 0.47]], [13, [0.22, 0.42, 0.48]], [16.5, [0.4, 0.38, 0.35]], [18, [0.6, 0.3, 0.2]], [19.5, [0.24, 0.19, 0.3]], [21.5, [0.075, 0.165, 0.215]], [24, [0.075, 0.165, 0.215]]];
  const i = stops.findIndex(([h]) => h > hour), [h0, a] = stops[i - 1], [h1, b] = stops[i], t = (hour - h0) / (h1 - h0);
  return a.map((v, k) => v + (b[k] - v) * t);
}
/** The colour the MVP has earned: deep night, teal, violet, coral, gold sunrise. */
export function dawn(built) {
  const p = Math.min(1, Math.max(0, Number.isFinite(built) ? built : 0));
  const stops = [[0, [0.07, 0.15, 0.25]], [0.25, [0.08, 0.32, 0.36]], [0.5, [0.4, 0.24, 0.46]], [0.75, [0.76, 0.35, 0.27]], [1, [0.92, 0.66, 0.3]]];
  const i = Math.max(1, stops.findIndex(([at]) => at >= p)), [p0, a] = stops[i - 1], [p1, b] = stops[i], t = (p - p0) / (p1 - p0);
  return a.map((v, k) => v + (b[k] - v) * t);
}
/** What is drawn: progress picks the colour, the clock only how bright it is. Not known: the clock alone, so nothing is claimed. */
export function skyColour(built, hour) {
  if (built == null || !Number.isFinite(built)) return horizon(hour);
  const light = 0.88 - 0.12 * Math.cos((hour / 24) * 2 * Math.PI);
  return dawn(built).map((v) => v * light);
}
/** Waterline height in px: from low on the piers to just under the lamp. */
export const waterline = (tide) => 40 + 48 * Math.min(1, Math.max(0, tide ?? 0));

const LIVE_MS = 20_000; // then it eases to a stop, to spare the battery
export function createScene(canvas, { still = false } = {}) {
  const gl = canvas.getContext("webgl", { antialias: false, depth: false, powerPreference: "low-power" });
  if (!gl) return null; // the CSS sky behind it stays
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(prog, s); }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(prog, "a"); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries(["S", "T", "W", "L", "B", "R", "G", "H", "P"].map((n) => [n, gl.getUniformLocation(prog, n)]));
  let want = { tide: 0, lit: 0, boats: 0, known: false }, now = { tide: 0, lit: 0 }, first = true, clock = 0, last = 0, woke = performance.now(), seen = true, raf = 0, lost = false;
  const size = () => { const r = Math.min(devicePixelRatio || 1, 1.5), w = canvas.clientWidth, h = canvas.clientHeight; const W = Math.round(w * r), H = Math.round(h * r); if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; } gl.viewport(0, 0, W, H); return [w, h, r]; };
  function draw() {
    const [w, h, r] = size(); if (!w || lost) return;
    const d = new Date(), hour = d.getHours() + d.getMinutes() / 60;
    gl.uniform2f(u.S, w, h); gl.uniform1f(u.R, r); gl.uniform1f(u.T, clock + 40); gl.uniform1f(u.W, waterline(now.tide)); gl.uniform1f(u.L, now.lit); gl.uniform1f(u.B, want.boats);
    gl.uniform1f(u.G, (hour < 6 || hour > 18.5 ? 1 : 0) * (want.known ? 1 - now.tide * 0.8 : 1)); gl.uniform1f(u.P, want.known ? now.tide : 0);
    gl.uniform3fv(u.H, skyColour(want.known ? now.tide : null, hour));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function frame(t) {
    raf = 0;
    if (!seen || document.hidden) return;
    const dt = Math.min(0.1, (t - last) / 1000);
    if (dt >= 0.03) { // about 30 pictures a second
      last = t;
      const pace = Math.min(1, Math.max(0, (woke + LIVE_MS - t) / 3000));
      clock += dt * pace;
      const k = 1 - Math.exp(-dt * 2.2); now.tide += (want.tide - now.tide) * k; now.lit += (want.lit - now.lit) * k;
      draw();
      if (!pace) return;
    }
    raf = requestAnimationFrame(frame);
  }
  const run = () => { if (still) return draw(); if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  const wake = () => { woke = performance.now(); run(); };
  new IntersectionObserver(([e]) => { const was = seen; seen = e.isIntersecting; if (seen && !was) wake(); }).observe(canvas);
  new ResizeObserver(() => { if (still || !raf) draw(); }).observe(canvas);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
  canvas.addEventListener("webglcontextlost", () => { lost = true; canvas.hidden = true; });
  return {
    set(s) { const next = { tide: s.tide ?? 0, lit: s.lit ? 1 : 0, boats: s.boats, known: s.tide != null }; if (first || still) now = { tide: next.tide, lit: next.lit }; const same = !first && JSON.stringify(next) === JSON.stringify(want); want = next; first = false; if (!same) wake(); },
    wake,
  };
}

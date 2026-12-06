// Test de bout en bout : index.html (iPhone) -> broker MQTT -> glasses.html (lunettes).
// Les VRAIES pages et le VRAI mqtt.min.js tournent dans des contextes vm (DOM minimal simulé).
// Le broker est un mini broker MQTT 3.1.1 sur WebSocket local (remplace wss://broker.hivemq.com:8884/mqtt).
// Usage : node tests/flow.test.js
const fs = require("fs"), vm = require("vm"), http = require("http"), crypto = require("crypto"), path = require("path");
const R = path.join(__dirname, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (c, m) => { console.log((c ? "  OK   " : "  FAIL ") + m); if (!c) fail++; };

// ---------- mini broker MQTT sur WebSocket ----------
function startBroker() {
  const subs = new Set(), socks = new Set(), published = [];
  const match = (f, t) => f === t || (f.endsWith("/#") && t.startsWith(f.slice(0, -1))) || f === "#";
  const server = http.createServer();
  const wsSend = (s, buf) => { const l = buf.length; s.write(Buffer.concat([l < 126 ? Buffer.from([0x82, l]) : Buffer.from([0x82, 126, l >> 8, l & 255]), buf])); };
  const deliver = (topic, payload) => {
    published.push({ topic, payload: payload.toString() });
    for (const s of subs) if ([...s.filters].some((f) => match(f, topic))) {
      const tb = Buffer.from(topic), body = Buffer.concat([Buffer.from([tb.length >> 8, tb.length & 255]), tb, payload]);
      wsSend(s.sock, Buffer.concat([Buffer.from([0x30, body.length > 127 ? (body.length & 127) | 128 : body.length]), body.length > 127 ? Buffer.from([body.length >> 7]) : Buffer.alloc(0), body]));
    }
  };
  server.on("upgrade", (req, sock) => {
    const acc = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + acc + "\r\nSec-WebSocket-Protocol: mqtt\r\n\r\n");
    const me = { sock, filters: new Set() }; subs.add(me); socks.add(sock);
    sock.on("close", () => { subs.delete(me); socks.delete(sock); }); sock.on("error", () => {});
    let wb = Buffer.alloc(0), mb = Buffer.alloc(0);
    sock.on("data", (d) => {
      wb = Buffer.concat([wb, d]);
      for (;;) {
        if (wb.length < 2) break;
        let op = wb[0] & 15, len = wb[1] & 127, off = 2;
        if (len === 126) { if (wb.length < 4) break; len = wb.readUInt16BE(2); off = 4; } else if (len === 127) { if (wb.length < 10) break; len = Number(wb.readBigUInt64BE(2)); off = 10; }
        const masked = wb[1] & 128; if (wb.length < off + (masked ? 4 : 0) + len) break;
        const mask = masked ? wb.subarray(off, off + 4) : null; off += masked ? 4 : 0;
        const pl = Buffer.from(wb.subarray(off, off + len)); if (mask) for (let i = 0; i < pl.length; i++) pl[i] ^= mask[i & 3];
        wb = wb.subarray(off + len);
        if (op === 8) { sock.end(); return; } if (op === 2) mb = Buffer.concat([mb, pl]);
      }
      for (;;) {
        if (mb.length < 2) break;
        let rl = 0, m = 1, i = 1, b; do { if (i >= mb.length) return; b = mb[i++]; rl += (b & 127) * m; m *= 128; } while (b & 128);
        if (mb.length < i + rl) break;
        const t = mb[0] >> 4, fl = mb[0] & 15, p = mb.subarray(i, i + rl); mb = mb.subarray(i + rl);
        if (t === 1) wsSend(sock, Buffer.from([0x20, 2, 0, 0]));
        else if (t === 8) { let o = 2; const g = []; while (o < p.length) { const l = p.readUInt16BE(o); me.filters.add(p.toString("utf8", o + 2, o + 2 + l)); o += 2 + l + 1; g.push(0); } wsSend(sock, Buffer.concat([Buffer.from([0x90, 2 + g.length, p[0], p[1]]), Buffer.from(g)])); }
        else if (t === 3) { const l = p.readUInt16BE(0), topic = p.toString("utf8", 2, 2 + l); let o = 2 + l; const q = (fl >> 1) & 3; if (q) { wsSend(sock, Buffer.from([0x40, 2, p[o], p[o + 1]])); o += 2; } deliver(topic, p.subarray(o)); }
        else if (t === 12) wsSend(sock, Buffer.from([0xd0, 0]));
        else if (t === 14) sock.end();
      }
    });
  });
  return new Promise((res) => server.listen(0, "127.0.0.1", () => res({
    url: "ws://127.0.0.1:" + server.address().port + "/mqtt", published, inject: (t, s) => deliver(t, Buffer.from(s)),
    dropAll: () => socks.forEach((s) => s.destroy()), close: () => { socks.forEach((s) => s.destroy()); server.close(); },
  })));
}

// ---------- environnement navigateur minimal ----------
function mkEl() {
  const e = { textContent: "", value: "", checked: false, style: {}, clientHeight: 548, _st: 0, onclick: null };
  Object.defineProperty(e, "scrollHeight", { get: () => Math.max(e.clientHeight, e.textContent.split("\n").length * 45) });
  Object.defineProperty(e, "scrollTop", { get: () => e._st, set: (v) => (e._st = Math.max(0, Math.min(v, e.scrollHeight - e.clientHeight))) });
  return e;
}
class FakeGemini {
  constructor(url) { this.url = url; this.sent = []; this.readyState = 1; FakeGemini.last = this; }
  send(s) { this.sent.push(s); } close() { this.readyState = 3; }
}
function loadPage(file, { search = "", store = {}, broker }) {
  const els = {}, listeners = {}, ls = Object.assign({}, store);
  const localStorage = new Proxy(ls, { get: (o, k) => (k === "getItem" ? (x) => (x in o ? o[x] : null) : k === "setItem" ? (x, v) => (o[x] = String(v)) : o[k]), set: (o, k, v) => ((o[k] = String(v)), true) });
  const ctx = {
    document: { getElementById: (i) => els[i] || (els[i] = mkEl()) }, localStorage, history: { replaceState() {} },
    location: { search, hash: "", pathname: "/" + file, href: "https://stephaney-syscon.github.io/traduction-lunettes/" + file + search },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } }, crypto: crypto.webcrypto,
    WebSocket: function (u) { return /generativelanguage/.test(u) ? new FakeGemini(u) : new WebSocket(u, ...[].slice.call(arguments, 1)); },
    AudioContext: class { constructor() { this.audioWorklet = { addModule: async () => {} }; this.currentTime = 0; } createMediaStreamSource() { return { connect() {} }; } close() {} },
    AudioWorkletNode: class { constructor() { this.port = {}; } },
    URL, URLSearchParams, Blob, atob, btoa, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, console, Date, TextEncoder, TextDecoder, Uint8Array, Buffer, AbortController, AbortSignal, Event, EventTarget,
    performance,
    Worker: class { postMessage() {} addEventListener() {} removeEventListener() {} terminate() {} }, // timers keepalive mqtt.js : inutiles ici
    process: { nextTick: (f, ...a) => queueMicrotask(() => f(...a)), env: {}, versions: {}, platform: "linux" },
    addEventListener: (t, f) => (listeners[t] = listeners[t] || []).push(f),
  };
  ctx.window = ctx.self = ctx.global = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(R, "mqtt.min.js"), "utf8"), ctx);
  let html = fs.readFileSync(path.join(R, file), "utf8").replace(/wss:\/\/broker\.hivemq\.com:8884\/mqtt/g, broker.url);
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) vm.runInContext(m[1], ctx, { filename: file });
  return { els, ls, ctx, key: (k) => (listeners.keydown || []).forEach((f) => f({ key: k })), T: () => els.t };
}

(async () => {
  const broker = await startBroker();

  console.log("\n[statique] ressources externes / meta");
  for (const f of ["index.html", "glasses.html", "live.html"]) {
    const h = fs.readFileSync(path.join(R, f), "utf8");
    const ext = [...h.matchAll(/(?:src|href)=["'](https?:)?\/\/[^"']+/g)].map((m) => m[0]);
    ok(ext.length === 0, f + " : aucun <script src>/<link href> externe " + (ext.length ? JSON.stringify(ext) : ""));
  }
  const g = fs.readFileSync(path.join(R, "glasses.html"), "utf8");
  ok(/mrbd-web-app-capable["']\s+content=["']yes/.test(g), "glasses.html : meta mrbd-web-app-capable");
  ok(/width=600,\s*height=600/.test(g) && /width:\s*600px/.test(g) && /height:\s*600px/.test(g), "glasses.html : 600x600");

  console.log("\n[iPhone] index.html");
  const ph = loadPage("index.html", { broker });
  const tp = ph.ls.gt;
  ok(/^[0-9a-f]{32}$/.test(tp || ""), "jeton aléatoire 32 hex créé : " + tp);
  const gl = ph.els.gl.textContent;
  ok(gl === "Lunettes : https://stephaney-syscon.github.io/traduction-lunettes/glasses.html?t=" + tp, "lien affiché : " + gl);
  ok(loadPage("index.html", { broker, store: { gt: tp } }).ls.gt === tp, "jeton conservé au rechargement");

  console.log("\n[lunettes] glasses.html");
  const gk = loadPage("glasses.html", { search: "?t=" + tp, broker });
  const bad = loadPage("glasses.html", { search: "?t=" + "0".repeat(32), broker });
  const none = loadPage("glasses.html", { broker });
  await sleep(500);
  ok(gk.els.s.textContent.includes("En attente"), "connecté, statut : " + gk.els.s.textContent);
  ok(none.els.s.textContent === "Lien invalide", "sans ?t= : « Lien invalide »");

  ph.els.k.value = "FAKEKEY";
  await ph.els.b.onclick();
  const gem = FakeGemini.last;
  ok(gem && gem.url.endsWith("key=FAKEKEY"), "WebSocket Gemini ouvert avec la clé saisie");
  gem.onopen(); const setup = JSON.parse(gem.sent[0]).setup;
  ok(setup.model && setup.outputAudioTranscription && setup.inputAudioTranscription, "setup Gemini envoyé (transcriptions in/out)");
  ok(ph.ls.gk === "FAKEKEY", "clé mémorisée dans localStorage.gk");
  const srv = (o) => gem.onmessage({ data: JSON.stringify({ serverContent: o }) });
  await gem.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
  await srv({ outputTranscription: { text: "Bonjour " } }); await srv({ outputTranscription: { text: "le monde" } });
  await srv({ turnComplete: true }); await sleep(300);
  const pubs = broker.published.filter((p) => p.topic === "traduc/" + tp).map((p) => JSON.parse(p.payload));
  ok(JSON.stringify(pubs) === '[{"o":"Bonjour "},{"o":"le monde"},{"n":1}]', "messages publiés {o}/{n} sur traduc/<jeton> : " + JSON.stringify(pubs));
  ok(gk.els.t.textContent === "Bonjour le monde\n", "lunettes affichent : " + JSON.stringify(gk.els.t.textContent));
  ok(!(bad.els.t && bad.els.t.textContent) && !(none.els.t && none.els.t.textContent), "lunettes avec mauvais jeton / sans jeton : rien reçu");
  const h1 = JSON.parse(gk.ls.gh || "[]");
  ok(h1.length === 1 && h1[0].t === "Bonjour le monde" && /^Traduction du /.test(h1[0].n), "historique localStorage.gh : " + JSON.stringify(h1[0]));

  console.log("\n[robustesse]");
  let threw = false; try { broker.inject("traduc/" + tp, "pas du json"); await sleep(200); } catch (e) { threw = true; }
  await srv({ outputTranscription: { text: "après garbage" } }); await sleep(300);
  ok(!threw && gk.els.t.textContent.includes("après garbage"), "message non-JSON ignoré, flux continue");
  broker.dropAll(); await sleep(2500);
  await srv({ outputTranscription: { text: " [après coupure]" } }); await sleep(400);
  ok(gk.els.t.textContent.includes("[après coupure]"), "reconnexion MQTT auto + réabonnement (côté lunettes ET iPhone)");

  console.log("\n[touches] glasses.html");
  const fresh = loadPage("glasses.html", { search: "?t=" + tp, broker }); await sleep(500);
  for (let i = 0; i < 60; i++) broker.inject("traduc/" + tp, JSON.stringify({ o: "ligne " + i, n: 0 }) ), broker.inject("traduc/" + tp, '{"n":1}');
  await sleep(500);
  const T = fresh.T(); const bottom = T.scrollTop;
  ok(bottom > 0, "défilement auto en bas (scrollTop=" + bottom + ")");
  fresh.key("ArrowUp"); const afterUp = T.scrollTop;
  ok(afterUp < bottom, "↑ remonte (" + afterUp + ")");
  broker.inject("traduc/" + tp, '{"o":"nouveau"}'); await sleep(300);
  ok(T.scrollTop <= afterUp + 1, "un nouveau message ne ramène PAS de force en bas quand on a remonté (scrollTop=" + T.scrollTop + ")");
  fresh.key("ArrowLeft"); ok(/historique|Historique|▶/.test(T.textContent + fresh.els.s.textContent), "← ouvre l'historique");
  fresh.key("Enter"); ok(/^Traduction du/.test(T.textContent), "Entrée ouvre la fiche");
  const nb = JSON.parse(fresh.ls.gh).length;
  fresh.key("ArrowRight"); fresh.key("ArrowRight");
  ok(JSON.parse(fresh.ls.gh || "[]").length === nb - 1, "→ → supprime la fiche");
  fresh.key("ArrowLeft"); broker.inject("traduc/" + tp, '{"o":"suite"}'); await sleep(300);
  ok(!JSON.parse(fresh.ls.gh || "[]").some((e) => e.t.includes("ligne 0")), "séance supprimée non ressuscitée par un nouveau message");
  const wild = loadPage("glasses.html", { search: "?t=%23", broker }); await sleep(400);
  broker.inject("traduc/" + tp, '{"o":"secret"}'); await sleep(300);
  ok(!(wild.els.t && wild.els.t.textContent.includes("secret")), "jeton joker « # » refusé (sinon lit tous les flux du broker)");

  broker.close();
  console.log(fail ? "\n" + fail + " ECHEC(S)" : "\nTOUT PASSE"); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });

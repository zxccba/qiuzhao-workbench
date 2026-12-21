/**
 * 秋招工作台 · 线上演示版服务端（V0.20.0）
 *
 * 为什么需要它：
 *   纯静态页面藏不住 API Key —— HTML/JS 是明文下发的，F12 → Network 里
 *   Authorization 头 5 秒就能抄走。所以 Key 只放在这里（服务端），
 *   浏览器只调同源的 /api/ai，永远拿不到 Key 本身。
 *
 * 四件事：
 *   1) 托管静态页面（白名单：index.html + /assets/ + /data/，其余一律 404）
 *   2) POST /api/ai —— 收 {system,user}，转发 DeepSeek，返回 {ok,content}
 *   3) POST /api/event —— 只收事件名，用来算漏斗（V0.22 新增）
 *   4) GET  /api/stats —— 聚合数字，需要 stats.key 才给看
 *
 * Key 读取顺序：环境变量 DEEPSEEK_API_KEY → 同目录 .deepseek-key 文件
 */
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3000);

/* ===== Key =====
   先读同目录 .deepseek-key（显式配置，优先级最高），再退回环境变量。
   反过来会有坑：部署沙箱里若碰巧注入了同名环境变量，会把文件里的 Key 顶掉。 */
function loadKey() {
  /* 用非点开头的文件名：有的上传器会把 .xxx 这类隐藏文件过滤掉，
     点开头的版本只作为本地备份兼容 */
  for (const f of ["ai.key", ".deepseek-key"]) {
    try {
      const k = fs.readFileSync(path.join(ROOT, f), "utf8").trim();
      if (k) return k;
    } catch (_) {}
  }
  return String(process.env.DEEPSEEK_API_KEY || "").trim();
}
let API_KEY = loadKey();

/* ===== 供应商配置：任何 OpenAI 兼容接口都能用 =====
   默认 DeepSeek；想换别家就在同目录放 .ai-config.json，例如
   硅基流动 {"baseUrl":"https://api.siliconflow.cn/v1","model":"Qwen/Qwen2.5-7B-Instruct"}
   智谱     {"baseUrl":"https://open.bigmodel.cn/api/paas/v4","model":"glm-4-flash"}
   阿里百炼 {"baseUrl":"https://dashscope.aliyuncs.com/compatible-mode/v1","model":"qwen-plus"} */
function loadCfg() {
  let c = {};
  for (const f of ["ai.config.json", ".ai-config.json"]) {
    try { c = JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); break; } catch (_) {}
  }
  return {
    baseUrl: c.baseUrl || "https://api.deepseek.com",
    path: c.path || "/chat/completions",
    model: c.model || "deepseek-chat",
    jsonMode: c.jsonMode !== false
  };
}
const CFG = loadCfg();

/* ===== 限流：公开链接谁都能点，不加限流一个人按一下午就能把额度刷穿 =====
   V0.21 改动：单 IP 8 次在移动网络下会误伤 —— 运营商 CGNAT 让成百上千人
   共用一个出口 IP，8 次很快被邻居用光。改成「IP + 设备号」双维度：
   同一台设备一天 20 次；换 IP 不换设备也照样计数。 */
const PER_DEVICE_PER_DAY = 20; // 单设备每天
const PER_IP_PER_DAY = 60;     // 单 IP 每天兜底（共享出口不至于被一个人拖死）
const GLOBAL_PER_DAY = 150;    // 全站每天（防换 IP + 换设备号刷）
const hits = new Map();
let globalHit = { d: "", n: 0 };

/* 「今天」按北京时间算。服务器在 UTC 时区，直接 toISOString 取日期的话，
   北京时间 0–8 点这段还停留在「昨天」，额度不重置 —— 用户会觉得说好的 0 点没兑现。 */
const today = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

/* 取客户端 IP：XFF 的第一个值是客户端自己写的，随手就能伪造；
   网关要么覆盖整个头，要么把真实来源追加在末尾 —— 所以取最后一跳。 */
function clientIp(req) {
  const real = String(req.headers["x-real-ip"] || "").trim();
  if (real) return real.replace(/^::ffff:/, "");
  const xff = String(req.headers["x-forwarded-for"] || "")
    .split(",").map(s => s.trim()).filter(Boolean);
  const raw = xff.length ? xff[xff.length - 1] : String(req.socket.remoteAddress || "");
  return raw.replace(/^::ffff:/, "") || "unknown";
}

/* 设备号由前端生成并持久化，用来把「同一个出口 IP 下的不同人」分开 */
function clientDev(req) {
  return String(req.headers["x-device-id"] || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "nodev";
}

function takeQuota(ip, dev) {
  const d = today();
  if (globalHit.d !== d) globalHit = { d, n: 0 };
  if (globalHit.n >= GLOBAL_PER_DAY) return "GLOBAL";

  const cur = key => {
    const h = hits.get(key);
    return (h && h.d === d) ? h.n : 0;
  };
  const ipKey = "ip:" + ip, devKey = "dev:" + dev;
  /* 先查后加：两个维度都够才扣，避免「IP 已扣一次、结果设备额度不够」的白扣 */
  if (cur(ipKey) >= PER_IP_PER_DAY) return "IP";
  if (cur(devKey) >= PER_DEVICE_PER_DAY) return "IP";

  const add = key => {
    let h = hits.get(key);
    if (!h || h.d !== d) { h = { d, n: 0 }; hits.set(key, h); }
    h.n += 1;
  };
  add(ipKey);
  add(devKey);
  globalHit.n += 1;

  /* 别用 hits.clear()：那会把所有人的计数一起抹掉，正好给刷量的人开一扇窗。
     按日期淘汰过期条目即可。 */
  if (hits.size > 20000) {
    for (const [k, v] of hits) if (v.d !== d) hits.delete(k);
  }
  return "";
}

/* ===== 静态文件 ===== */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

/* 只放行这三类。server.js / package.json / ai.key / .env 不在白名单里，
   即使有人直接敲路径也拿不到 —— 这条比"藏起来"可靠。
   注意：先按原样放行、再归一化是错的 —— "/assets/../ai.key" 能绕过前缀检查，
   所以必须在归一化之后再校验一次相对路径。 */
function resolveStatic(rawUrl) {
  let p;
  try { p = decodeURIComponent(String(rawUrl).split("?")[0].split("#")[0]); }
  catch (_) { return null; }
  if (p === "/" || p === "") p = "/index.html";
  if (p !== "/index.html" && !/^\/(assets|data)\//.test(p)) return null;
  if (p.includes("\0")) return null;

  const abs = path.normalize(path.join(ROOT, p));
  const rel = path.relative(ROOT, abs).split(path.sep).join("/");
  if (rel !== "index.html" && !/^(assets|data)\//.test(rel)) return null;
  return abs;
}

function send(res, code, body, type, extra) {
  res.writeHead(code, Object.assign({
    "Content-Type": type || "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff"
  }, extra || {}));
  res.end(body);
}

/* 文本类资源启用 gzip：app.js 135KB → 约 35KB，手机弱网下差别很明显。
   压缩结果按 mtime 缓存，文件没改就不重复压。 */
const COMPRESSIBLE = /\.(html|js|css|json|svg|txt)$/i;
const gzCache = new Map();

function serveStatic(req, res, pathname) {
  const abs = resolveStatic(pathname);
  if (!abs) return send(res, 404, "Not Found");
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, "Not Found");
    const ext = path.extname(abs).toLowerCase();
    const cache = abs.endsWith("index.html") ? "no-store"
      : ext === ".json" ? "no-cache"
      : "public, max-age=604800";
    const head = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": cache,
      "X-Content-Type-Options": "nosniff",
      "Vary": "Accept-Encoding"
    };
    const acceptGz = /\bgzip\b/.test(String(req.headers["accept-encoding"] || ""));

    if (!acceptGz || !COMPRESSIBLE.test(abs)) {
      res.writeHead(200, Object.assign({ "Content-Length": st.size }, head));
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(abs).pipe(res);
    }

    const hit = gzCache.get(abs);
    if (hit && hit.mtime === st.mtimeMs) {
      res.writeHead(200, Object.assign({ "Content-Length": hit.buf.length, "Content-Encoding": "gzip" }, head));
      if (req.method === "HEAD") return res.end();
      return res.end(hit.buf);
    }

    fs.readFile(abs, (e2, buf) => {
      if (e2) return send(res, 404, "Not Found");
      zlib.gzip(buf, (e3, gz) => {
        /* 压缩失败就退回明文，不能因为省流量把页面搞挂 */
        if (e3) {
          res.writeHead(200, Object.assign({ "Content-Length": buf.length }, head));
          if (req.method === "HEAD") return res.end();
          return res.end(buf);
        }
        gzCache.set(abs, { mtime: st.mtimeMs, buf: gz });
        res.writeHead(200, Object.assign({ "Content-Length": gz.length, "Content-Encoding": "gzip" }, head));
        if (req.method === "HEAD") return res.end();
        res.end(gz);
      });
    });
  });
}

/* ===== LLM 转发（OpenAI 兼容协议） ===== */
function callLLM(key, messages) {
  const u = new URL(CFG.baseUrl);
  const basePath = u.pathname.replace(/\/+$/, "");
  const body = {
    model: CFG.model,
    messages,
    temperature: 0.4,
    max_tokens: 2200
  };
  if (CFG.jsonMode) body.response_format = { type: "json_object" };

  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = https.request({
      hostname: u.hostname,
      port: u.port || 443,
      path: basePath + CFG.path,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
        Authorization: "Bearer " + key
      },
      /* 45 秒足够 DeepSeek 出 2000 token；原来写 90 秒，平台网关通常更早断开，
         用户在页面上看到的是一直观转圈。宁可自己先超时并给出明确提示。 */
      timeout: 45000
    }, r => {
      let buf = "";
      r.setEncoding("utf8");
      r.on("data", c => { buf += c; if (buf.length > 400000) req.destroy(); });
      r.on("end", () => {
        if (r.statusCode !== 200) {
          const e = new Error("UPSTREAM_" + r.statusCode);
          e.status = r.statusCode;
          return reject(e);
        }
        try {
          const d = JSON.parse(buf);
          resolve(d.choices?.[0]?.message?.content || "");
        } catch (_) { reject(new Error("UPSTREAM_BAD_JSON")); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("UPSTREAM_TIMEOUT")));
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let n = 0, chunks = [];
    req.on("data", c => {
      n += c.length;
      if (n > limit) { reject(new Error("TOO_LARGE")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handleAI(req, res) {
  if (req.method !== "POST") return send(res, 405, JSON.stringify({ ok: false, error: "METHOD" }), "application/json");

  const ip = clientIp(req);
  const dev = clientDev(req);

  let body;
  try {
    const raw = await readBody(req, 64 * 1024);
    body = JSON.parse(raw);
  } catch (e) {
    return send(res, e.message === "TOO_LARGE" ? 413 : 400,
      JSON.stringify({ ok: false, error: e.message === "TOO_LARGE" ? "TOO_LARGE" : "BAD_REQUEST" }),
      "application/json");
  }

  const sys = String(body.system || "").slice(0, 4000);
  const user = String(body.user || "").slice(0, 12000);
  if (!user) return send(res, 400, JSON.stringify({ ok: false, error: "EMPTY" }), "application/json");

  if (!API_KEY) {
    return send(res, 503, JSON.stringify({ ok: false, error: "NO_KEY" }), "application/json");
  }

  const why = takeQuota(ip, dev);
  if (why) {
    return send(res, 429, JSON.stringify({ ok: false, error: why === "IP" ? "IP_QUOTA" : "GLOBAL_QUOTA" }), "application/json");
  }

  try {
    const content = await callLLM(API_KEY, [
      { role: "system", content: sys },
      { role: "user", content: user }
    ]);
    send(res, 200, JSON.stringify({ ok: true, content }), "application/json");
  } catch (e) {
    const st = e.status;
    let code = "UPSTREAM";
    if (st === 401 || st === 403) code = "KEY_INVALID";
    else if (st === 402) code = "KEY_NO_BALANCE";
    else if (st === 429) code = "UPSTREAM_BUSY";
    else if (/TIMEOUT/.test(e.message)) code = "UPSTREAM_TIMEOUT";
    console.error("[ai]", code, e.message);
    /* 只回错误码，不回上游原文 —— 避免把 key 相关信息带出去 */
    send(res, 502, JSON.stringify({ ok: false, error: code }), "application/json");
  }
}

/* ===== 埋点：先知道有没有人用，再谈优化 =====
   设计原则只有一条：只收「发生了什么」，绝不收「内容是什么」。
   简历里的姓名、手机号、经历正文，一个字节都不上传。这样即使接口被人
   拿脚本刷，能泄露的也只是他自己编的那点数字，不涉及任何用户隐私。

   为什么存在文件里而不是数据库：现在一天最多几十个事件，为它接一套
   数据库是过度设计。等真到每天上千条了再换，换的时候只要改 bump() 和
   restoreAgg() 两个函数。 */
const EVENTS = ["open", "profile", "split", "split_ok", "export"];
const EV_DIR = path.join(ROOT, "events");
const agg = new Map();     /* "2026-11-27|open" -> 次数 */
const devAgg = new Map();  /* "2026-11-27" -> Set(设备号)，用来算「有多少人」 */
const evHit = new Map();   /* IP -> { m: 当前分钟, n: 次数 }，防脚本刷 */

try { fs.mkdirSync(EV_DIR, { recursive: true }); } catch (_) {}

function bump(day, dev, name) {
  const k = day + "|" + name;
  agg.set(k, (agg.get(k) || 0) + 1);
  let s = devAgg.get(day);
  if (!s) { s = new Set(); devAgg.set(day, s); }
  if (dev && dev !== "nodev") s.add(dev);
}

/* 容器重启后统计不从零开始：把最近 7 天的文件读回内存。
   日期以文件名为准（文件名就是北京时间的日期），不信记录里的 UTC 时间戳。 */
function restoreAgg() {
  let names = [];
  try {
    names = fs.readdirSync(EV_DIR)
      .filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .sort().slice(-7);
  } catch (_) { return; }
  for (const f of names) {
    const day = f.replace(".jsonl", "");
    let txt = "";
    try { txt = fs.readFileSync(path.join(EV_DIR, f), "utf8"); } catch (_) { continue; }
    for (const line of txt.split("\n")) {
      if (!line) continue;
      let o;
      try { o = JSON.parse(line); } catch (_) { continue; }
      if (EVENTS.includes(o.e)) bump(day, o.d, o.e);
    }
  }
}
restoreAgg();

function eventRateOk(ip) {
  const m = new Date().toISOString().slice(0, 16);
  let h = evHit.get(ip);
  if (!h || h.m !== m) { h = { m, n: 0 }; evHit.set(ip, h); }
  if (h.n >= 60) return false;
  h.n += 1;
  if (evHit.size > 5000) for (const [k, v] of evHit) if (v.m !== m) evHit.delete(k);
  return true;
}

async function handleEvent(req, res) {
  if (req.method !== "POST") return send(res, 405, "", "text/plain");
  if (!eventRateOk(clientIp(req))) return send(res, 429, "", "text/plain");

  let body;
  try { body = JSON.parse(await readBody(req, 512)); }
  catch (_) { return send(res, 400, "", "text/plain"); }

  const name = String(body.e || "");
  /* 白名单之外一律丢弃：这个接口是公开的，不能变成一个任意写入点 */
  if (!EVENTS.includes(name)) return send(res, 400, "", "text/plain");

  const day = today();
  bump(day, clientDev(req), name);

  const ver = String(body.v || "").replace(/[^0-9.]/g, "").slice(0, 12);
  const line = JSON.stringify({ t: new Date().toISOString(), e: name, d: clientDev(req), v: ver }) + "\n";
  /* 落盘失败也不影响用户：埋点是观测手段，不能因为它把主流程拖垮 */
  fs.appendFile(path.join(EV_DIR, day + ".jsonl"), line, () => {});

  res.writeHead(204, { "Cache-Control": "no-store" });
  res.end();
}

/* 统计接口默认关闭：没配 stats.key 就直接 404，避免把这个页面裸奔在公网。
   配了 key 才返回数字，且只返回聚合值，不返回任何设备号。 */
function statsKey() {
  for (const f of ["stats.key", ".stats-key"]) {
    try {
      const k = fs.readFileSync(path.join(ROOT, f), "utf8").trim();
      if (k) return k;
    } catch (_) {}
  }
  return String(process.env.STATS_KEY || "").trim();
}
const STATS_KEY = statsKey();

function handleStats(req, res, rawUrl) {
  if (!STATS_KEY) return send(res, 404, "Not Found");
  let key = "";
  try { key = new URL(rawUrl, "http://x").searchParams.get("key") || ""; } catch (_) {}
  if (key !== STATS_KEY) {
    return send(res, 403, JSON.stringify({ ok: false, error: "FORBIDDEN" }), "application/json");
  }

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() + 8 * 3600 * 1000 - i * 86400000).toISOString().slice(0, 10);
    const row = { day: d };
    for (const n of EVENTS) row[n] = agg.get(d + "|" + n) || 0;
    row.devices = (devAgg.get(d) || new Set()).size;
    days.push(row);
  }

  const t = days[days.length - 1];
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
  send(res, 200, JSON.stringify({
    ok: true,
    today: t,
    funnel: {
      "打开→拆解": pct(t.split, t.open) + "%",
      "拆解成功率": pct(t.split_ok, t.split) + "%",
      "拆解→导出": pct(t.export, t.split_ok) + "%"
    },
    days
  }, null, 1), "application/json");
}

/* ===== 启动 ===== */
const server = http.createServer((req, res) => {
  const pathname = String(req.url || "/").split("?")[0];

  if (pathname === "/api/health") {
    return send(res, 200, JSON.stringify({ ok: true, ai: !!API_KEY, model: CFG.model, day: today() }), "application/json");
  }
  if (pathname === "/api/ai") return handleAI(req, res);
  if (pathname === "/api/event") return handleEvent(req, res);
  if (pathname === "/api/stats") return handleStats(req, res, req.url);

  if (req.method !== "GET" && req.method !== "HEAD") {
    return send(res, 405, "Method Not Allowed");
  }
  serveStatic(req, res, pathname);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("listening on " + PORT + " | ai=" + (API_KEY ? "ready" : "no key") + " | model=" + CFG.model + " @ " + CFG.baseUrl);
});

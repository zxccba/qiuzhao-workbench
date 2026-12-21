/* 秋招功能墙 v0.1 数据全部来自 data/*.json，不写死 */

/* ===== 版本自检（V0.20.3）=====
   页脚静态写着 HTML 的版本号。旧标签页 / CDN 缓存错配时两边会对不上，
   表现就是「改了代码但页面还是旧的」「设置里挂着一句上辈子的学校名」。
   这里比对一次，不一致就带 cache-bust 重载；sessionStorage 记一笔防死循环。 */
const BUILD = "0.22.0";
(function buildGuard() {
  const tag = document.querySelector("#buildTag");
  if (!tag) return;
  const htmlVer = tag.textContent.trim().replace(/^v/, "");
  if (!htmlVer || htmlVer === BUILD) return;
  try {
    if (sessionStorage.getItem("qs_build_reload") === BUILD) return;
    sessionStorage.setItem("qs_build_reload", BUILD);
  } catch (_) { return; }
  const u = new URL(location.href);
  u.searchParams.set("_b", BUILD);
  location.replace(u.toString());
})();

/* ===== 分享凭证透传（V0.20.3）=====
   线上跑在分享域名上，网关要求每个请求都带 sharecode：不带就直接 403「链接不完整」。
   浏览器原本靠首页下发的 __wb_rsc Cookie 放行，但微信内置浏览器和 iOS Safari
   的跨站 Cookie 策略经常把它丢掉 —— 首页还能进（URL 里带着参），/api/ai 却被墙挡死。
   手机端「页面能开、AI 用不了」就是这么来的。
   所以这里自己把 sharecode 记一份，之后每个发往 /api/* 的请求都显式带上。 */
const KEY_SC = "qs_sharecode";
function readShareCode() {
  let sc = "";
  try {
    const u = new URL(location.href);
    sc = u.searchParams.get("sharecode") || u.searchParams.get("shareCode") || "";
    if (!sc) {
      /* 少数分享链接把参数塞在 hash 里：…/#/?sharecode=xxx */
      const h = String(location.hash || "").replace(/^#\/?/, "");
      const q = new URLSearchParams(h.includes("?") ? h.slice(h.indexOf("?") + 1) : h);
      sc = q.get("sharecode") || q.get("shareCode") || "";
    }
  } catch (_) {}
  sc = String(sc || "").trim();
  if (sc) { try { localStorage.setItem(KEY_SC, sc); } catch (_) {} return sc; }
  /* 本次没带参（比如站内跳转/刷新），就复用上次记住的 */
  try { return String(localStorage.getItem(KEY_SC) || "").trim(); } catch (_) { return ""; }
}
const SHARE_CODE = readShareCode();
/* 给同源 API 地址挂上 sharecode；没有凭证时原样返回，交给网关自己判断 */
function apiUrl(path) {
  if (!SHARE_CODE) return path;
  return path + (path.includes("?") ? "&" : "?") + "sharecode=" + encodeURIComponent(SHARE_CODE);
}

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* 字段规范化：历史数据里 metrics/tags 可能被写成对象，一处畸形会让整页渲染崩掉 */
const toArr = v => Array.isArray(v) ? v
  : (v && typeof v === "object") ? Object.entries(v).map(([k, x]) => `${k} ${x}`)
  : (v == null || v === "") ? [] : [v];

const DB = {}; // 全部数据

/* 缓存版本号：数据口径变更时 +1，旧缓存自动作废（防止删除的模块从旧缓存复活）。
   V0.20.2 从 v80 提到 v81：v80 缓存里可能存着脱敏前的档案快照。 */
const DATA_VER = "v81";

async function loadData() {
  const files = {
    profile: "data/profiles/demo.json",
    experience: "data/experience_bank.json",
    answers: "data/answer_bank.json",
    stories: "data/interview_stories.json",
    jdnotes: "data/jd_company_notes.json",
    resumes: "data/resume_versions.json",
    presets: "data/resume_presets.json",
    greetings: "data/greetings.json",
    applications: "data/applications.json"
  };
  /* 缓存版本号见文件顶部 DATA_VER */
  const ckey = (url) => "qs_data_cache:" + DATA_VER + ":" + url;
  /* 单文件抓取：最多重试3次（托管偶发502时自愈），成功后写 localStorage 兜底缓存 */
  const fetchOne = async (url) => {
    let lastErr;
    for (let i = 0; i < 3; i++) {
      try {
        /* apiUrl 会挂上 sharecode：数据文件同样受分享域名门禁保护，
           手机端 Cookie 一丢，这里也会 403 —— 缓存 key 仍用原始 url，不受影响 */
        const r = await fetch(apiUrl(url), { cache: "no-store" });
        if (!r.ok) throw new Error(`(${r.status})`);
        const json = await r.json();
        try { localStorage.setItem(ckey(url), JSON.stringify(json)); } catch (_) {}
        return json;
      } catch (e) { lastErr = e; await new Promise(res => setTimeout(res, 600 * (i + 1))); }
    }
    /* 重试耗尽：降级用上次成功缓存（仅同版本） */
    try {
      const cached = localStorage.getItem(ckey(url));
      if (cached) { toast("网络抖动，" + url.split("/").pop() + " 使用本地缓存"); return JSON.parse(cached); }
    } catch (_) {}
    throw new Error(`${url} 加载失败 ${lastErr?.message || ""}`);
  };
  const jobs = Object.entries(files).map(async ([k, url]) => { DB[k] = await fetchOne(url); });
  const results = await Promise.allSettled(jobs);
  const failed = results.filter(r => r.status === "rejected");
  if (failed.length === Object.keys(files).length)
    throw new Error("全部数据加载失败（托管服务暂时不可用），请稍后刷新重试");
  if (failed.length)
    console.warn("部分数据加载失败（已用缓存兜底）:", failed.map(f => f.reason?.message));
}

/* 「用自己的数据」模式：把上一位作者的个人内容从内存里摘掉，
   只留公共资产（岗位预设、打招呼模板、状态枚举）。
   不这么做，别人点了「从空库开始」，面试故事里还是别人的故事、设置里还是别人的名字。 */
function pruneToPublic() {
  if (seedEnabled()) return;
  DB.profile = {};
  DB.experience = { experiences: [] };
  DB.applications = { ...(DB.applications || {}), applications: [] };
  DB.resumes = { ...(DB.resumes || {}), versions: [] };
  DB.stories = { stories: [] };
  DB.jdnotes = { notes: [] };
  DB.answers = { answers: [] };
  /* 59 条打招呼语全是写给具体公司的第一人称话术，别人拿去用不了，清掉 */
  DB.greetings = { templates: [] };
  /* 岗位预设算公共资产（70 个岗位的意向 / 技能模板可以照着用），
     但 pick 存的是上一位作者的经历模块 id，清空让使用者自己勾 */
  DB.presets = { ...(DB.presets || {}),
    presets: (DB.presets?.presets || []).map(p => ({ ...p, pick: [] })) };
}

function toast(msg) {
  let t = $(".toast");
  if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 1600);
}

function copyText(text, tip = "已复制") {
  navigator.clipboard.writeText(text)
    .then(() => toast(tip))
    .catch(() => toast("复制失败，请手动选择文本"));
}

/* ===== V0.4：本机存储 + DeepSeek AI 引擎 ===== */
const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
};
const KEY_API = "qs_api_key", KEY_MODULES = "qs_modules", KEY_QUESTIONS = "qs_questions", KEY_PROFILE = "qs_profile";
/* 经历库（2026-10-28 新建）：用户的「记忆层」，唯一可编辑真源。
   此前经历分裂在 data/experience_bank.json（只读展示）和 qs_modules（本机可编辑）两处，
   导致改了一边另一边不生效。现在统一到 qs_exp_lib，json 只作首次种子。 */
const KEY_EXPLIB = "qs_exp_lib", KEY_PRESET_RECENT = "qs_preset_recent";
/* 最后访问的业务页（首页「继续上次」用） */
const KEY_LAST_VIEW = "qs_last_view";
const KEY_RESUME_MADE = "qs_resume_made";
const hasKey = () => !!localStorage.getItem(KEY_API);

/* ===== 身份残留自愈（V0.20.3）=====
   这个站以前用过另一个版本，那版把作者的真实姓名 / 学校写进过 qs_profile。
   换版本只换代码，localStorage 不跟着清 —— 结果设置面板里会一直挂着
   一句真实学校名，而页面其它地方已经是虚构人设。对简历链接来说这是事故。

   判断依据不是内容黑名单（把真名写进公开 JS 等于没清），而是「谁写的」：
   新版保存设置时会带 v:2 标记，没有这个标记的就是上一版留下的，在样板模式下清掉。
   访客自己在「用自己的数据」里填的资料不受影响。 */
const PROFILE_VER = 2;
function purgeStaleIdentity() {
  let hit = false;
  const o = LS.get(KEY_PROFILE, null);
  const mode = localStorage.getItem(KEY_MODE);
  if (o && typeof o === "object" && Object.keys(o).length && o.v !== PROFILE_VER && mode !== "self") {
    LS.set(KEY_PROFILE, {});
    hit = true;
  }
  /* 数据文件缓存同理：旧版本缓存里存的是脱敏前的档案快照。
     只保留当前 DATA_VER 的，其余全丢 —— 反正下次联网会重新拉。 */
  try {
    Object.keys(localStorage).forEach(k => {
      if (k.startsWith("qs_data_cache:") && !k.includes(":" + DATA_VER + ":")) {
        localStorage.removeItem(k);
        hit = true;
      }
    });
  } catch (_) {}
  return hit;
}
/* 空壳档案的说明文字不能当姓名显示 —— 它会原样印到简历页眉上 */
const isShellName = s => /^示例档案|^已移除|^未命名/.test(String(s || "").trim());

function getProfile() {
  const p = activeProfile();
  const b = p.basic_info || {};
  const o = LS.get(KEY_PROFILE, {});
  const pick = (...xs) => xs.map(x => String(x ?? "").trim()).find(x => x && !isShellName(x)) || "";
  return {
    name: pick(o.name, o.alias, p.name, b["姓名"], b.name),
    phone: pick(o.phone, p.phone, b["电话"], b.phone),
    email: pick(o.email, p.email, b["邮箱"], b.email),
    school: pick(o.school, p.school, [b["学校"], b["专业"]].filter(Boolean).join(" · ")),
    /* 页眉唯一一处学历信息：只写「届别 + 学历 + 学校」（专业不写），不写入学/毕业年月
       （2023.09–2027.06 横跨 5 个年份，会被读成五年制）。优先级：本机手改 > 档案 edu_line > 默认 */
    edu: pick(o.edu, p.edu_line, ["27届", b["学历"], b["学校"]].filter(Boolean).join(" · ")),
    intent: pick(o.intent, p.intent, b.intent)
  };
}
/* ===== AI 通道（V0.20.0）：三级降级 =====
   ① 用户自备 DeepSeek Key —— 用他自己的额度，最快也最省
   ② 本站服务端代理 /api/ai —— Key 只存在服务器上，浏览器永远拿不到
   ③ 本地规则拆解 —— 两条都不通时的兜底，保证「贴进去一定有东西出来」

   为什么不在前端写死 Key：HTML/JS 是明文下发的，F12 → Network 里
   Authorization 头 5 秒就能抄走。混淆 / Base64 / 拆成几段拼接，只是把 5 秒变成 30 秒。
   唯一安全的做法就是 ②：浏览器只知道「有个接口」，不知道 Key 长什么样。 */
let serverBroken = false;
/* 服务端通道的「坏」不该是终身的：手机从 WiFi 切到 4G、地铁进隧道，
   一次 fetch 失败就把整场会话锁死在本地规则上，太亏了。
   记一个恢复时间，过了冷却期再试一次。 */
let serverRetryAt = 0;
const SERVER_COOLDOWN = 60000;

function markServerBroken() {
  serverBroken = true;
  serverRetryAt = Date.now() + SERVER_COOLDOWN;
}
function serverUsable() {
  if (!serverBroken) return true;
  if (Date.now() >= serverRetryAt) { serverBroken = false; return true; }
  return false;
}

/* 模型经常把 JSON 包在 ```json 里，或前后絮叨两句 —— 只取最外层那对花括号 */
function extractJson(s) {
  const t = String(s || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const i = t.indexOf("{"), j = t.lastIndexOf("}");
  return i >= 0 && j > i ? t.slice(i, j + 1) : t;
}

/* 每日次数上限：走服务端代理，公开链接谁都能点，浏览器先自己记一笔，
   真正的闸门在服务端（单 IP 每天 8 次 / 全站每天 150 次） */
const KEY_AI_USED = "qs_ai_used", AI_DAILY_CAP = 20; /* 跟服务端「单设备」上限保持一致，别让用户看到"还剩 7 次"却已经被拒 */
function aiQuota() {
  const t = LS.get(KEY_AI_USED, null);
  const today = new Date().toISOString().slice(0, 10);
  return (t && t.d === today) ? t : { d: today, n: 0 };
}
const aiLeft = () => Math.max(0, AI_DAILY_CAP - aiQuota().n);
function aiUsed() { const q = aiQuota(); q.n += 1; try { LS.set(KEY_AI_USED, q); } catch (_) {} }

/* 错误码翻译成用户能看懂的话（只描述事实，别让人去找他点不到的入口） */
function aiErrText(e) {
  const m = String(e?.message || e || "");
  if (m === "QUOTA" || m === "IP_QUOTA") return `今天 ${AI_DAILY_CAP} 次 AI 用完，明天再来`;
  if (m === "GLOBAL_QUOTA") return "今天的公共额度用完了，明天再来";
  if (m === "NO_KEY") return "AI 服务还没配好";
  if (m === "KEY_INVALID") return "AI 服务凭证失效";
  if (m === "KEY_NO_BALANCE") return "AI 服务余额不足";
  if (m === "UPSTREAM_TIMEOUT") return "AI 响应超时";
  if (m === "NO_CHANNEL") return "AI 通道没连上";
  /* 这些码以前会原样甩到屏幕上（UPSTREAM_BUSY 之类），用户看不懂 */
  if (m === "UPSTREAM_BUSY") return "AI 服务正忙，过一会儿再试";
  if (m === "UPSTREAM_BAD_JSON" || m === "UPSTREAM") return "AI 返回的内容不完整，再试一次";
  if (m === "TOO_LARGE") return "内容太长了，分两段拆试试";
  if (m === "BAD_REQUEST" || m === "EMPTY") return "没读到内容，刷新页面再试";
  if (/^HTTP 5\d\d$/.test(m)) return "服务暂时不可用，稍后再试";
  if (/^HTTP 4\d\d$/.test(m)) return "请求被拒绝，刷新页面再试";
  /* 分享域名的门禁：链接不是完整分享链接，或者凭证过期了 */
  if (m === "GATE_403") return "分享链接已失效，请让发链接的人重新发一次";
  if (/^API 4(01|03)/.test(m)) return "key 失效或没权限";
  if (/^API 402/.test(m)) return "key 余额不足";
  if (/^gateway_|^model_|^internal_|stream_interrupted/i.test(m)) return "AI 服务暂时不可用";
  if (/network|Failed to fetch|timeout|abort/i.test(m)) return "网络断了";
  return m.replace(/[。.]$/, "").slice(0, 40) || "未知错误";
}

/* ② 服务端代理：同源请求，浏览器看不到 Key */
/* 设备号：服务端按「IP + 设备」双维度限流。移动网络一个出口 IP 后面
   往往是成百上千人，只按 IP 算会把邻居的额度也吃光。 */
const KEY_DEV = "qs_dev";
function devId() {
  let v = "";
  try { v = localStorage.getItem(KEY_DEV) || ""; } catch (_) {}
  if (!v) {
    v = "d" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    try { localStorage.setItem(KEY_DEV, v); } catch (_) {}
  }
  return v;
}

/* 埋点：只报「发生了什么」，不报「内容是什么」。
   姓名、手机、经历正文一个字节都不上传，所以这个接口被人抓包也只看到
   几个事件名。服务端只认 5 个白名单事件，这里多传的字段会被丢弃。

   一次会话同一事件只报一次：我们要看的是「有多少人走到了这一步」，
   不是「点了多少下」。去重之后，服务端记的次数≈人数。 */
const TRACKED = new Set();
function track(name) {
  try {
    if (TRACKED.has(name)) return;
    TRACKED.add(name);
    fetch(apiUrl("/api/event"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Device-Id": devId() },
      body: JSON.stringify({ e: name, v: BUILD }),
      keepalive: true
    }).catch(() => {});
  } catch (_) { /* 统计挂了不能影响用户干活 */ }
}

async function serverChat(userContent, systemPrompt) {
  if (!serverUsable()) throw new Error("NO_CHANNEL");

  /* 前端也要有超时：服务端 45 秒才放弃，中间这段时间用户只能看着转圈 */
  const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 50000) : 0;

  let r;
  try {
    r = await fetch(apiUrl("/api/ai"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Device-Id": devId() },
      body: JSON.stringify({ system: systemPrompt, user: userContent }),
      signal: ctl ? ctl.signal : undefined
    });
  } catch (e) {
    /* abort 说明是我们自己掐的，按超时告诉用户，别说成「网络断了」 */
    markServerBroken();
    throw new Error(e && e.name === "AbortError" ? "UPSTREAM_TIMEOUT" : "NO_CHANNEL");
  } finally {
    if (timer) clearTimeout(timer);
  }

  let d = null;
  try { d = await r.json(); } catch (_) { /* 非 JSON（比如网关的 403/502 页面） */ }
  /* 网关拦在门口：返回的是 HTML 拦截页，不是我们的 JSON */
  if (r.status === 403 && (!d || d.ok !== true)) throw new Error("GATE_403");
  if (!r.ok || !d || d.ok !== true) {
    const code = (d && d.error) || ("HTTP " + r.status);
    /* 只有「服务端确实没配好」才判死；额度用完是正常状态，不该锁通道 */
    if (code === "NO_KEY") markServerBroken();
    throw new Error(code);
  }
  return JSON.parse(extractJson(d.content));
}

/* ① 自带 Key：直连 DeepSeek */
async function keyChat(key, userContent, systemPrompt) {
  const r = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
    body: JSON.stringify({
      model: "deepseek-chat",
      messages: [{ role: "system", content: systemPrompt }, { role: "user", content: userContent }],
      response_format: { type: "json_object" },
      temperature: 0.4
    })
  });
  if (!r.ok) throw new Error("API " + r.status);
  const d = await r.json();
  return JSON.parse(d.choices[0].message.content);
}

async function aiChat(userContent, systemPrompt) {
  const key = localStorage.getItem(KEY_API);
  /* ① 有 key 就先用 key：自己的额度、更快、不给服务端添负担 */
  if (key) {
    try { return await keyChat(key, userContent, systemPrompt); }
    catch (_) {
      /* key 通道任何失败都轮到服务端兜底 —— key 失效、余额不足，
         或者只是手机当下访问不了 api.deepseek.com（弱网/被拦）。
         以前这里只在 401/402/403 才降级，网络错误会直接把用户卡死。 */
    }
  }
  /* ② 服务端代理 */
  if (aiLeft() <= 0) throw new Error("QUOTA");
  const out = await serverChat(userContent, systemPrompt);
  aiUsed();
  return out;
}

/* ===== 无 Key 的本地粗拆（2026-11-27） =====
   原来没填 DeepSeek Key 时，点「开始拆解」只弹一句 toast 就把人拦住。
   而陌生人 99% 没有 key —— 在最有期待感的那一步被拦，等于直接流失。
   所以没 key 时走这套纯规则拆解：按空行分段、按句号切句、抽数字、去口水词。
   结果不如 AI 细，但保证「贴进去就有东西出来」，配了 key 再走 AI。 */
function localSplit(raw) {
  const tidy = s => s
    .replace(/^(我|我们|然后|后来|当时|主要是|主要|负责|平时|其中|另外)[，,、]?\s*/g, "")
    .replace(/然后|就是|那个|一下|的话|其实|基本上/g, "")
    .replace(/\s+/g, " ").replace(/[，,、]$/, "").trim();

  const numRe = /(?:每天|日均|每周|累计|共|超)?\s*\d[\d,.]*\s*(?:多|余)?\s*(?:%|％|万|千|个|条|张|次|人|单|小时|分钟|天|周|月|倍|元|w)?/g;
  /* 很多人是口语写的：「做了三场活动」「五千多个新用户」，阿拉伯数字抓不到 */
  const cnNumRe = /百分之[一二三四五六七八九十百点]+|[一二三四五六七八九十百千万几多]{1,5}\s*(?:%|％|个|条|张|次|人|份|篇|场|单|小时|分钟|天|周|月|元|倍|家|台|款|门|期|集|页|赞|字|票|户)/g;
  /* 时间不是业绩：2026 / 6月 / 9月 这类抽出来只会污染 metrics */
  const isTime = s => /^(20\d{2}|[1-9]|1[0-2])\s*[年月]?$/.test(s) || /^20\d{2}\s*年$/.test(s);
  /* 无意义的口语量词：一个 / 几个 / 多个 / 多张 */
  const isJunk = s => /^[一几多两]\s*[个条次人份篇场张天月元倍单页家台款门票户]?$/.test(s);
  const allNums = s => [...(s.match(numRe) || []), ...(s.match(cnNumRe) || [])]
    .map(x => x.trim()).filter(x => x.length >= 2 && !isTime(x) && !isJunk(x));
  const hasRealNum = s => allNums(s).length > 0;
  /* 去掉句首时间前缀与句末标点，让句子更像简历条目 */
  const toBullet = s => s
    .replace(/^20\d{2}\s*年\s*\d{0,2}\s*月?(?:\s*(?:到|至|–|—|-|~)\s*(?:20\d{2}\s*年\s*)?\d{0,2}\s*月?)?[，,、]?\s*/, "")
    .replace(/[。；]$/, "")
    .trim();
  /* 标题优先拼「公司 · 岗位」，拼不出来再退回截断 */
  const titleOf = s => {
    const head = toBullet(s).split(/[，,。；]/)[0];
    const m = head.match(/在\s*(.{2,14}?)\s*(?:做|担任|负责)\s*(.{2,14}?)\s*(?:实习|工作|岗位)?$/);
    if (m) return `${m[1]} · ${m[2]}`;
    return head.length > 16 ? head.slice(0, 16) + "…" : head;
  };

  /* 一个空行段 = 一条经历；只有一段就整体拆一条 */
  const blocks = raw.split(/\n\s*\n/).map(b => b.trim()).filter(b => b.length >= 12);
  const use = blocks.length > 1 ? blocks : [raw.trim()];

  const modules = use.map(block => {
    /* 先在标点后插换行再切，避免用 lookbehind（老 Safari 会直接语法报错） */
    let sents = block.replace(/([。；！？!?;])/g, "$1\n").split("\n")
      .map(s => s.trim()).filter(s => s.length >= 6);
    if (!sents.length) sents = [block];
    /* 没标点的长句：按「负责 / 然后 / 后来」软切一刀，否则整段塞进 S 读不了 */
    if (sents.length === 1 && sents[0].length > 40) {
      sents = sents[0].replace(/(主要负责|负责|然后|后来|同时|另外)/g, "\n$1")
        .split("\n").map(s => s.trim()).filter(Boolean);
    }
    const tidied = sents.map(tidy).filter(s => s.length >= 4);
    const sit = tidied[0] || block;
    const rest = tidied.slice(1);

    const nums = [...new Set(allNums(block))].slice(0, 8);

    /* 结果：rest 里第一句带「真数字」的；单句成段时留空，别把同一句塞两处 */
    const resIdx = rest.findIndex(hasRealNum);
    const res = resIdx >= 0 ? rest[resIdx] : "";
    const acts = rest.filter((_, i) => i !== resIdx);
    const task = (rest.find(s => /负责|需要|目标|要求|要解决/.test(s)) || "").slice(0, 60);

    /* 简历条目：优先结果句，再行动句；去时间前缀、压到 40 字内 */
    const picks = [res, ...acts].filter(Boolean).map(toBullet).filter(Boolean);
    const bullets = (picks.length ? picks : [toBullet(sit)]).slice(0, 3)
      .map(s => (s.length > 40 ? s.slice(0, 38) + "…" : s));

    return {
      type: (/实习|在职|入职|公司|集团|科技|互娱/.test(block) || /在.{2,12}(做|担任|负责)/.test(block)) ? "实习" : "项目",
      title: titleOf(sit),
      period: (block.match(/20\d{2}\s*[年.\-\/]\s*\d{0,2}\s*月?[^。；，,]{0,12}(?:至|到|–|—|-|~)\s*(?:20\d{2}\s*[年.\-\/]\s*)?\d{0,2}\s*月?/) || [""])[0].replace(/\s+/g, ""),
      star: {
        situation: sit,
        task,
        /* 动作句只取「除结果句以外」的句子；单句成段时留空，别把同一句塞两处 */
        action: acts.join("；").slice(0, 400),
        result: res
      },
      metrics: nums,
      bullets,
      tags: [],
      evidence: [],
      note: "本地粗拆，建议手动补公司名与时间"
    };
  });
  return { modules };
}

/* ===== 经历库：读写 / 规范化 / 种子 ===== */
const uid = () => "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* 统一形状：兼容 data/experience_bank.json 的老字段（story_star / 适配方向 等） */
function normExp(e) {
  const s = e.star || e.story_star || {};
  return {
    id: e.id || uid(),
    type: e.type || "项目",
    title: e.title || "未命名经历",
    period: e.period || "",
    star: { situation: s.situation || "", task: s.task || "", action: s.action || "", result: s.result || "" },
    bullets: toArr(e.bullets),
    metrics: toArr(e.metrics),
    tags: toArr(e.tags),
    evidence: toArr(e.evidence),
    note: e["适配方向"] || e.note || ""
  };
}
/* 种子开关（产品化关键）：
   - 默认 true：第一次打开用 data/experience_bank.json 做种子（自用版）
   - 设置里点过「清空并重新开始」或产品版把 index.html 的 QS_SEED 设为 false 时，
     不灌任何数据，打开就是空库 + 新人引导 */
const KEY_SEED_OFF = "qs_seed_off";
/* 产品版入口分流（2026-10-30 加）：
   空 = 还没选过路过落地页；demo = 逛样板间；self = 用自己的数据 */
const KEY_MODE = "qs_mode";
const seedEnabled = () => {
  if (localStorage.getItem(KEY_SEED_OFF)) return false;
  const m = localStorage.getItem(KEY_MODE);
  if (m === "self") return false;
  if (m === "demo") return true;
  return window.QS_SEED !== false;
};
/* 当前生效的档案：样板模式用 data 里的；「用自己的」一律空
   —— 否则别人点了「从空库开始」，设置里还预填着上一个作者的名字 */
const activeProfile = () => seedEnabled() ? (DB.profile || {}) : {};

/* 读经历库：没初始化过才灌种子；用户清空到 0 条就是这个空库，不会再塞回来 */
function loadExpLib() {
  const local = LS.get(KEY_EXPLIB, null);
  if (Array.isArray(local)) return local;
  const on = seedEnabled();
  const seed = on ? (DB.experience?.experiences || []).map(normExp) : [];
  /* 一次性迁移：老版「简历工作台 → 经历投喂」拆出来的模块存在 qs_modules，别丢 */
  const legacy = on ? LS.get(KEY_MODULES, []) : [];
  const merged = [...seed, ...legacy.map(normExp)];
  LS.set(KEY_EXPLIB, merged);
  return merged;
}
function saveExpLib(list) {
  LS.set(KEY_EXPLIB, list);
}
/* 简历生成 / JD 匹配都从这里取料 */
function getAllModules() {
  return loadExpLib().map(m => ({
    id: m.id, type: m.type, title: m.title, period: m.period,
    bullets: m.bullets.length ? m.bullets : [m.star.action, m.star.result].filter(Boolean),
    metrics: toArr(m.metrics), tags: toArr(m.tags), star: m.star, src: "lib"
  }));
}

/* ===== 路由 ===== */
const routes = { landing: viewLanding, home: viewHome, exp: viewExp, library: viewLibrary, resume: viewResume, bench: viewBench, tracker: viewTracker, autofill: viewAutofill, greet: viewGreet };

function nav(name) {
  location.hash = "#/" + name;
}
window.addEventListener("hashchange", render);

/* 不属于四步流程的页面：不注入流程条 */
const PLAIN_VIEWS = ["landing", "home", "autofill", "greet"];

function render() {
  /* 有去重，所以每次切页调它也只报一次 */
  track("open");
  /* 没 hash 时：选过模式 → 直接进驾驶舱；没选过 → 落地页（产品版首次访问） */
  const raw = location.hash.replace("#/", "").split("?")[0];
  const name = raw || (localStorage.getItem(KEY_MODE) ? "home" : "landing");
  const fn = routes[name] || viewHome;
  /* 落地页是产品门面：藏掉顶栏导航和页脚，别让人一进来就看到还没数据的四步。
     class 挂 html 上，和 index.html head 里的预判脚本共用同一套规则 */
  document.documentElement.classList.toggle("on-landing", name === "landing");
  if (!PLAIN_VIEWS.includes(name)) LS.set(KEY_LAST_VIEW, name);
  /* 落地页不刷顶栏状态：markTopNav 会走 homeStats()，那会提前把种子数据灌进 localStorage，
     访客还没选路就先吃了一肚子样板数据 */
  if (name !== "landing") markTopNav(name);
  const view = $("#view");
  view.innerHTML = "";
  fn(view);
  renderDemoBar(name);
  window.scrollTo(0, 0);
}

/* 样板间提示条（2026-11-27 加）：
   .demo-bar 样式早就写好了，但一直没接线 —— 后果是访客在样板间里改数据，
   以为在建自己的档案；切到「空库」那一刻全没了，会以为这工具吞了他的字。
   现在样板模式每页顶部挂一条，并给一个「建我自己的」出口。 */
function renderDemoBar(name) {
  document.querySelectorAll(".demo-bar").forEach(n => n.remove());
  if (name === "landing") return;
  if (localStorage.getItem(KEY_MODE) !== "demo") return;
  const bar = document.createElement("div");
  bar.className = "demo-bar";
  bar.innerHTML = `<b>样板间</b>你看到的是虚构示例（林亦 / 明州大学），改动只存在这台浏览器，切到自己的档案会清空。` +
    `<a href="#" id="demoToMine" style="color:var(--olive);font-weight:800;text-decoration:underline;margin-left:6px">建我自己的 →</a>`;
  $("#view").insertAdjacentElement("beforebegin", bar);
  bar.querySelector("#demoToMine").addEventListener("click", e => {
    e.preventDefault();
    if (confirm("切换到「我自己用」会清掉样板间的临时改动，开始建自己的档案。继续？")) enterMode("self");
  });
}

/* 顶部导航本身就是那四步：当前页高亮，做过的步骤序号变 ✓，不再额外插一条流程条 */
function markTopNav(name) {
  const done = flowDone();
  $$("#topnav button").forEach(b => {
    const key = b.dataset.nav;
    /* JD 匹配是从「做简历」进去的子页，导航上高亮做简历 */
    b.classList.toggle("active", key === name || (name === "bench" && key === "resume"));
    const num = b.querySelector("b");
    if (!b.dataset.n) b.dataset.n = num.textContent.trim();
    b.classList.toggle("done", !!done[key]);
    num.textContent = done[key] ? "✓" : b.dataset.n;
  });
}

function bindNav(root) {
  $$("[data-nav]", root).forEach(b => b.addEventListener("click", () => nav(b.dataset.nav)));
}

/* ===== 首屏落地页（产品版门面，2026-10-30） =====
   陌生人打开唯一域名，先看到这一屏：这是什么 + 两条路。
   点下去才决定加不加载示例数据 —— 一份代码两种形态，不用维护两个域名。 */
function enterMode(mode) {
  localStorage.setItem(KEY_MODE, mode);
  /* 切模式必须清干净上一模式的残留，
     否则「逛完样板 → 开始用自己的」会带着样板数据，看着像别人的东西 */
  ["qs_exp_lib", "qs_modules", "qs_track_v2", "qs_track_fold",
   "qs_resume_made", "qs_preset_recent"].forEach(k => localStorage.removeItem(k));
  if (mode === "self") localStorage.setItem(KEY_SEED_OFF, "1");
  else localStorage.removeItem(KEY_SEED_OFF);
  /* 整页重载而不是 render()：数据层已按上一种模式裁剪过（pruneToPublic），
     只有重新加载才能按新模式重算，比手工还原 DB 稳 */
  location.hash = "#/home";
  location.reload();
}

function viewLanding(root) {
  root.innerHTML = `
    <div class="landing">
      <div class="landing-kicker"><i></i>2027 届秋招 · 一个人从零搭的工具，现在开放给你用</div>

      <h1>投了近 <em>60 家</em>，<br>到后来记不清谁是谁。</h1>

      <p class="landing-lead">
        所以我给自己搭了这个。岗位、经历、简历版本、投到第几轮，收进同一条流水线。
        四步走完，你手上有一份针对具体岗位的简历，和一张不会乱的投递表。
      </p>

      <div class="landing-ways">
        <button class="way way-main" id="landDemo">
          <span class="way-tag">先看看</span>
          <b>逛样板间</b>
          <span class="way-desc">内置 ${DB.experience?.experiences?.length || 9} 段示例经历、${DB.applications?.applications?.length || 10} 条投递记录。随便点，不怕弄脏。</span>
          <span class="way-go">直接看 →</span>
        </button>
        <button class="way" id="landSelf">
          <span class="way-tag">我自己用</span>
          <b>从空库开始</b>
          <span class="way-desc">三步建好档案，约 3 分钟。数据只存在你这台设备的浏览器里。</span>
          <span class="way-go">开始建档案 →</span>
        </button>
      </div>

      <div class="landing-steps">
        <span><b>01</b>攒经历</span>
        <span><b>02</b>做简历</span>
        <span><b>03</b>投出去</span>
        <span><b>04</b>备面试</span>
      </div>

      <p class="landing-note">
        这是我秋招期间自己做的一个作品：单页应用，无框架、无后端，数据存在你自己的浏览器里。
        左边进去可以随便点，改动不会留下。<b>样板间里的人和经历是虚构示例</b>（林亦 / 明州大学），
        真实投递记录不在线上。
      </p>

      <div class="landing-foot">
        <span>数据只存在你自己的浏览器里，不上传任何服务器</span>
        <span>陈度 · 2027 届</span>
      </div>
    </div>`;
  $("#landDemo", root).addEventListener("click", () => enterMode("demo"));
  $("#landSelf", root).addEventListener("click", () => enterMode("self"));
}

/* ===== 首页：驾驶舱（V0.14 架构改造） ===== */
/* 四步的顺序与编号，index.html 里 topnav 的按钮顺序要和这里一致 */
const FLOW_STEPS = [
  { id: "exp",     n: 1, label: "我的经历" },
  { id: "resume",  n: 2, label: "做简历"   },
  { id: "tracker", n: 3, label: "投出去"   },
  { id: "library", n: 4, label: "面试准备" }
];
const VIEW_LABEL = { exp: "我的经历", resume: "做简历", tracker: "投出去", library: "面试准备", bench: "JD 匹配" };

/* 四步各自的「做没做过」，顶部导航和首页共用一套判断 */
function flowDone() {
  const { exps, apps, madeResume, interviewing } = homeStats();
  return {
    exp: exps.length > 0,
    resume: madeResume,
    tracker: apps.length > 0,
    library: interviewing.length > 0
  };
}

function homeStats() {
  const exps = loadExpLib();
  const apps = loadTrackLib();
  /* 简历份数不用 data/resume_versions.json（那是自用版的存档，别人拿到也有），
     改用本机标记「有没有生成过预览」，这样清空数据后不会残留假数字 */
  const madeResume = !!localStorage.getItem(KEY_RESUME_MADE)
    || (seedEnabled() && (DB.resumes?.versions || []).length > 0);
  const interviewing = apps.filter(a => a.status === "面试中");
  const offered = apps.filter(a => a.offer === "已发 Offer" || a.status === "Offer");
  return { exps, apps, madeResume, interviewing, offered };
}

function viewHome(root) {
  const { exps, apps, madeResume, interviewing, offered } = homeStats();

  /* 全新用户：一条数据都没有 → 走三步引导，别一上来就甩 7 个入口 */
  if (!exps.length && !apps.length) { renderOnboard(root); return; }

  const p = getProfile();
  const roles = (activeProfile().target_roles || []).slice(0, 2).join(" / ");
  const done = flowDone();
  /* 当前步 = 第一个没做完的。跳着做（先投递后补简历）时会把人拉回缺的那步 */
  const firstUndone = FLOW_STEPS.findIndex(s => !done[s.id]);
  const allDone = firstUndone === -1;
  const curIdx = allDone ? FLOW_STEPS.length - 1 : firstUndone;
  const cur = FLOW_STEPS[curIdx];

  /* 下一步建议：按当前缺口给一句话 + 一个主按钮，别让人自己判断该点哪 */
  const NEXT = {
    exp: {
      title: "先去攒料：把经历拆成能进简历的样子",
      desc: "实习、项目、副业都算。贴一段流水账进去，AI 帮你拆成带 STAR、带数字的成品 —— 这是后面所有步骤的原料。",
      btn: "去攒经历", to: "exp"
    },
    resume: {
      title: "料够了，该出第一份简历了",
      desc: `经历库已有 ${exps.length} 段。选一个目标岗位，自动勾好该突出的经历、换好求职意向和技能重点，直接出 A4 预览。`,
      btn: "去做简历", to: "resume"
    },
    tracker: {
      title: "简历有了，投出去并记下来",
      desc: "每投一家加一行，状态跟着改。投到十几家之后，这张表会告诉你哪家在拖、哪家该跟进。",
      btn: "去记投递", to: "tracker"
    },
    library: {
      title: interviewing.length ? `已经投了 ${apps.length} 家，${interviewing.length} 家在面` : `已经投了 ${apps.length} 家，等回复的同时先把面试备着`,
      desc: "面试前来这里过一遍岗位分析、面试故事和 AI 高频题。每面完一家回来补一条，下次就有料可讲。",
      btn: "去备面试", to: "library"
    }
  };
  const nx = NEXT[cur.id];
  const last = LS.get(KEY_LAST_VIEW, "");
  const lastTip = (last && VIEW_LABEL[last] && last !== cur.id)
    ? `<button class="btn small ghost" data-nav="${esc(last)}">继续上次：${esc(VIEW_LABEL[last])}</button>` : "";

  root.innerHTML = `
    <div class="dock">
      <div class="dock-top">
        <span class="dock-badge">${allDone ? "4 步都走完了" : `第 ${cur.n} 步 / 共 4 步`}</span>
        ${p.name ? `<span class="dock-who">${esc(p.name)}${roles ? ` · ${esc(roles)}` : ""}</span>` : ""}
      </div>
      <h1 class="dock-title">${esc(nx.title)}</h1>
      <p class="dock-desc">${esc(nx.desc)}</p>
      <div class="dock-acts">
        <button class="btn big" data-nav="${nx.to}">${esc(nx.btn)} →</button>
        ${lastTip}
      </div>
    </div>

    <div class="kpi-strip">
      <button class="kpi-cell" data-nav="exp"><b>${exps.length}</b><span>段经历</span></button>
      <button class="kpi-cell" data-nav="tracker"><b>${apps.length}</b><span>家投递</span></button>
      <button class="kpi-cell ${interviewing.length ? "hot" : ""}" data-nav="tracker"><b>${interviewing.length}</b><span>家在面</span></button>
      ${offered.length ? `<button class="kpi-cell ok" data-nav="tracker"><b>${offered.length}</b><span>个 Offer</span></button>` : ""}
    </div>

    <details class="allzones">
      <summary>全部功能与小工具</summary>
      <div class="az-grid">
        <button class="az-item" data-nav="exp"><b>我的经历</b><span>经历拆解 · AI 入库 · 导入导出</span></button>
        <button class="az-item" data-nav="resume"><b>做简历</b><span>岗位定向生成 · A4 预览 · 导出 PDF</span></button>
        <button class="az-item" data-nav="bench"><b>JD 匹配分析</b><span>粘 JD 看该突出哪几段，做简历时用得上</span></button>
        <button class="az-item" data-nav="tracker"><b>投出去</b><span>投递表格 · 状态流转 · 导出 CSV</span></button>
        <button class="az-item" data-nav="library"><b>面试准备</b><span>面试故事 · 岗位分析 · AI 高频题</span></button>
        <button class="az-item" data-nav="autofill"><b>网申填写助手</b><span>开放题答案库，复制粘贴</span></button>
        <button class="az-item" data-nav="greet"><b>打招呼语</b><span>按公司岗位生成开场白</span></button>
      </div>
    </details>`;
  bindNav(root);
}

/* 全新用户引导：三步走通第一份简历 */
function renderOnboard(root) {
  root.innerHTML = `
    <div class="ob">
      <span class="tag">开始</span>
      <h1>三步，出一份能投的简历</h1>
      <p class="ob-lead">不用先读说明书。按顺序走完，你手上就有一份针对具体岗位的简历了。</p>
      <div class="ob-steps">
        <div class="ob-card">
          <span class="ob-n">1</span>
          <h3>填基本信息</h3>
          <p>姓名、学校、求职意向，会印在简历页眉。30 秒的事。</p>
          <button class="btn small" id="obProfile">去填 →</button>
        </div>
        <div class="ob-card">
          <span class="ob-n">2</span>
          <h3>贴一段经历</h3>
          <p>实习 / 项目 / 副业都行。贴流水账，AI 拆成能进简历的样子。</p>
          <button class="btn small" data-nav="exp">去贴 →</button>
        </div>
        <div class="ob-card">
          <span class="ob-n">3</span>
          <h3>生成第一份简历</h3>
          <p>选目标岗位，自动勾好该突出的经历，出 A4 预览，能导 PDF。</p>
          <button class="btn small ghost" data-nav="resume">先看看长什么样 →</button>
        </div>
      </div>
      <p class="hint ob-foot">数据只存在你自己这台电脑的浏览器里，不上传。想重来随时去设置里点「重新开始」。</p>
    </div>`;
  bindNav(root);
  $("#obProfile", root)?.addEventListener("click", () => openSettings());
}

/* ===== 经历库（整个工作台的记忆层，2026-10-28 新建） ===== */

/* 拆解框里的样板文本（用户需求：留一段能仿写、也能直接拆的样板）
   陌生人最大的问题不是不会点，是「我该写什么」。给一段完整、真实、带量化的
   学生经历，他照着替换几个词就能用；懒得写的人直接点拆解，也能立刻看到效果。
   这段刻意选了「学生助理 + 自己用工具解决重复劳动」——跨专业都套得进去。 */
const AI_SAMPLE = "2026年3月到6月，在学院就业指导中心做学生助理，主要帮老师整理招聘信息。"
  + "原来每天要从十几个公众号手动复制到 Excel，一次得花两小时。"
  + "我用 AI 写了个小脚本自动抓取去重，压到 15 分钟，三个月整理了 1200 多条岗位信息。"
  + "后来还做了一份《土木对口岗位清单》，老师直接拿去发给下一届了。";

function viewExp(root) {
  /* 类型：常用 5 个 + 数据里实际出现过的（历史数据有 AI作品 / 副业项目 / 自媒体 / 其他） */
  const BASE_TYPES = ["实习", "项目", "作品", "社区", "教育"];
  const TYPE_CLS = {
    "实习": "intern", "项目": "proj", "作品": "work", "AI作品": "work",
    "社区": "comm", "教育": "edu", "副业项目": "side", "自媒体": "media", "其他": "other"
  };
  const tcls = t => "t-" + (TYPE_CLS[t] || "proj");
  const TYPES = [...new Set([...BASE_TYPES,
    ...loadExpLib().map(x => x.type).filter(t => t && !BASE_TYPES.includes(t))])];
  let kw = "", filter = "全部";

  const presetCount = id => (DB.presets?.presets || []).filter(p => (p.pick || []).includes(id)).length;

  const statBar = list => `
    <span><b>${list.length}</b> 条</span>
    <span><b>${list.filter(x => x.type === "实习").length}</b> 段实习</span>
    <span><b>${list.filter(x => x.type !== "实习").length}</b> 段项目</span>
    <span><b>${list.reduce((n, x) => n + toArr(x.metrics).length, 0)}</b> 个量化数字</span>`;

  const expCard = m => {
    const used = presetCount(m.id);
    return `
    <details class="exp-card" data-id="${esc(m.id)}">
      <summary class="exp-sum">
        <span class="exp-type ${tcls(m.type)}">${esc(m.type)}</span>
        <b class="exp-title">${esc(m.title)}</b>
        ${m.period ? `<span class="exp-period">${esc(m.period)}</span>` : ""}
        <span class="spacer"></span>
        <span class="chip ${used ? "" : "ghost"}">${used ? used + " 个预设在用" : "还没被引用"}</span>
        <span class="exp-chev">▾</span>
      </summary>
      <div class="exp-body">
        <div class="exp-grid">
          <label class="fld">类型<select data-f="type">${TYPES.map(t => `<option ${m.type === t ? "selected" : ""}>${t}</option>`).join("")}</select></label>
          <label class="fld" style="grid-column:span 2">标题<input data-f="title" value="${esc(m.title)}" placeholder="公司 · 岗位 / 项目名"></label>
          <label class="fld">时间<input data-f="period" value="${esc(m.period)}" placeholder="2026.06–2026.09"></label>
          <label class="fld" style="grid-column:span 2">适配方向（给自己看的备注，不进简历）<input data-f="note" value="${esc(m.note)}" placeholder="如：AI运营 / 内容方向主推"></label>
        </div>
        <p class="exp-sub">STAR 四格 —— 面试展开就靠这个，简历上不直接印</p>
        <div class="exp-grid2">
          <label class="fld">情境 S<textarea data-f="situation" placeholder="当时什么背景 / 卡在哪">${esc(m.star.situation)}</textarea></label>
          <label class="fld">任务 T<textarea data-f="task" placeholder="你要解决什么">${esc(m.star.task)}</textarea></label>
          <label class="fld">行动 A<textarea data-f="action" placeholder="你具体做了什么">${esc(m.star.action)}</textarea></label>
          <label class="fld">结果 R<textarea data-f="result" placeholder="结果是什么，尽量带数字">${esc(m.star.result)}</textarea></label>
        </div>
        <p class="exp-sub">简历上真正印出去的部分 👇</p>
        <label class="fld">简历表述（一行一条，就是简历上的 bullet）<textarea data-f="bullets" style="min-height:78px" placeholder="每行一条">${esc(m.bullets.join("\n"))}</textarea></label>
        <div class="exp-grid2">
          <label class="fld">量化数字（顿号或换行分隔）<textarea data-f="metrics" placeholder="如：提效 70%、复购 27%">${esc(m.metrics.join("、"))}</textarea></label>
          <label class="fld">标签（顿号分隔，匹配 JD 用）<textarea data-f="tags" placeholder="如：AI应用、提示词工程">${esc(m.tags.join("、"))}</textarea></label>
        </div>
        <label class="fld">证据链（一行一条，面试被追问时能拿出来的东西）<textarea data-f="evidence" placeholder="文件路径 / 链接 / 截图位置">${esc(m.evidence.join("\n"))}</textarea></label>
        <div class="row" style="margin-top:10px">
          <button class="btn small ghost" data-save>✅ 存一下</button>
          <button class="btn small ghost" data-del>🗑 删除这条</button>
          <span class="spacer"></span>
          <span class="exp-saved">改完自动存本机</span>
        </div>
      </div>
    </details>`;
  };

  function draw() {
    const all = loadExpLib();
    $("#expStat", root).innerHTML = statBar(all);
    $("#expKw", root).value = kw;
    $$("#expFilter button", root).forEach(b => b.classList.toggle("active", b.dataset.t === filter));
    const list = all.filter(m => {
      if (filter !== "全部" && m.type !== filter) return false;
      if (!kw) return true;
      const hay = [m.title, m.type, m.period, m.note, ...m.bullets, ...m.tags, ...m.metrics, ...Object.values(m.star)].join(" ").toLowerCase();
      return hay.includes(kw.toLowerCase());
    });
    $("#expList", root).innerHTML = list.length
      ? list.map(expCard).join("")
      : `<div class="empty">${all.length ? "没有符合筛选条件的经历，换个词试试" : "经历库还是空的 —— 点上面「+ 新增一条」或把一段原料丢进「AI 拆解」"}</div>`;
    bindCards();
  }

  function bindCards() {
    $$(".exp-card", root).forEach(card => {
      const id = card.dataset.id;
      const readOne = () => loadExpLib().find(x => x.id === id);
      /* 多行内容自动撑高：折起来时量不到高度，所以展开时再算一次 */
      const grow = () => $$("textarea", card).forEach(t => {
        t.style.height = "auto";
        t.style.height = Math.max(42, t.scrollHeight + 2) + "px";
      });
      if (card.open) grow();
      card.addEventListener("toggle", () => { if (card.open) grow(); });
      $$("textarea", card).forEach(t => t.addEventListener("input", () => {
        t.style.height = "auto";
        t.style.height = Math.max(42, t.scrollHeight + 2) + "px";
      }));
      /* 折叠态也要能看出是哪条：标题/类型/时间改了同步刷 summary */
      const syncSum = () => {
        const m = readOne(); if (!m) return;
        $(".exp-title", card).textContent = m.title;
        $(".exp-period", card).textContent = m.period;
        $(".exp-type", card).textContent = m.type;
        $(".exp-type", card).className = "exp-type " + tcls(m.type);
      };
      $$("[data-f]", card).forEach(el => el.addEventListener("change", () => {
        const all = loadExpLib();
        const m = all.find(x => x.id === id); if (!m) return;
        const f = el.dataset.f, v = el.value.trim();
        if (f === "type") m.type = v;
        else if (f === "title") m.title = v;
        else if (f === "period") m.period = v;
        else if (f === "note") m.note = v;
        else if (["situation", "task", "action", "result"].includes(f)) m.star[f] = v;
        else if (f === "bullets") m.bullets = v.split("\n").map(s => s.trim()).filter(Boolean);
        else if (f === "metrics") m.metrics = v.split(/[、\n]/).map(s => s.trim()).filter(Boolean);
        else if (f === "tags") m.tags = v.split(/[、,\n]/).map(s => s.trim()).filter(Boolean);
        else if (f === "evidence") m.evidence = v.split("\n").map(s => s.trim()).filter(Boolean);
        saveExpLib(all);
        syncSum();
        $(".exp-saved", card).textContent = "✅ 已存 " + new Date().toLocaleTimeString().slice(0, 5);
        $("#expStat", root).innerHTML = statBar(all);
      }));
      $("[data-save]", card)?.addEventListener("click", () => {
        toast("已存在本机 ✅ 要换设备就点「导出 JSON」带走");
      });
      $("[data-del]", card)?.addEventListener("click", () => {
        const m = readOne();
        if (!m) return;
        if (!confirm(`删除「${m.title}」？删除后这条就不再参与简历选料了。`)) return;
        saveExpLib(loadExpLib().filter(x => x.id !== id));
        toast("已删除");
        draw();
      });
    });
  }

  root.innerHTML = `
    <div class="view-head">
      <span class="tag">STEP 1 · 攒料</span>
      <h1>🧠 我的经历</h1>
      <p>整个工作台的记忆层 —— 经历被拆成「能直接进简历」的模样，简历生成和 JD 匹配都从这里取材。改哪条存哪条，存在本机浏览器。</p>
    </div>
    <div class="stat-row" id="expStat"></div>
    <div class="card">
      <div class="row">
        <button class="btn" id="expAdd">+ 新增一条</button>
        <button class="btn ai" id="expAi">🤖 AI 拆解一段原料</button>
        <button class="btn ghost small" id="expImport">恢复备份</button>
        <button class="btn ghost small" id="expExport">备份全部</button>
        <span class="spacer"></span>
        <span id="expInfo" style="font-size:12px;color:var(--ink-3)"></span>
      </div>
      <div id="aiPanel" hidden style="margin-top:12px;border-top:1.5px dashed var(--line);padding-top:12px">
        <p class="hint" style="margin:0 0 8px">把一段原始经历贴进来（工整与否都行，哪怕是流水账），拆成带 STAR、带简历表述、带量化数字的模块。<b>直接就能用</b>——AI 通道已经接好，不用自己填密钥；想用自己额度更快，也可以在右上角 ⚙️ 填 DeepSeek key。原文没有的数据不会瞎编。多个空行分段 = 一次拆多条。</p>
        <textarea id="aiRaw" spellcheck="false"></textarea>
        <p class="hint" id="aiSampleTip" style="margin:6px 0 0;font-size:11.5px">👆 框里是一段<b>示例</b>：直接点「开始拆解」就能看效果；也可以照着它的写法，改成你自己的经历。</p>
        <div class="row" style="margin-top:10px">
          <button class="btn ai" id="aiGo">✨ 开始拆解</button>
          <button class="btn ghost small" id="aiClear">清空，写我自己的</button>
          <span class="spacer"></span>
          <span id="aiInfo" style="font-size:12px;color:var(--ink-3)"></span>
        </div>
        <p class="hint" id="aiQuota" style="margin:8px 0 0;font-size:11.5px">${hasKey() ? "🔑 正在用你自己的 DeepSeek key（不占平台额度）" : `🎁 今日还剩 ${aiLeft()} 次免费 AI 拆解（每天 0 点重置）`}</p>
        <p class="hint" style="margin:4px 0 0;font-size:11.5px;color:var(--ink-3)">拆解时这段文字会发给 AI 模型处理一次；拆出来的结果只存在你这台浏览器，不会回传。</p>
      </div>
      <p class="hint" style="margin-top:10px">💡 数据只存在这台浏览器里。换电脑、换浏览器、清缓存之前，点「备份全部」把整个工作台（经历 + 投递 + 答案库）导成一个 JSON，到新环境「恢复备份」即可。</p>
    </div>
    <div class="card" style="margin-top:12px">
      <div class="row">
        <input id="expKw" class="slot-input" placeholder="搜标题 / 标签 / 正文，如：图片、AI、美团" style="min-width:220px">
        <span class="spacer"></span>
        <div class="seg" id="expFilter">
          ${["全部", ...TYPES].map(t => `<button data-t="${t}">${t}</button>`).join("")}
        </div>
      </div>
    </div>
    <div id="expList" class="stack" style="margin-top:12px"></div>`;

  $("#expKw", root).addEventListener("input", ev => { kw = ev.target.value.trim(); draw(); });
  $$("#expFilter button", root).forEach(b => b.addEventListener("click", () => { filter = b.dataset.t; draw(); }));

  $("#expAdd", root).addEventListener("click", () => {
    const all = loadExpLib();
    const m = { id: uid(), type: "项目", title: "新的经历", period: "", note: "",
      star: { situation: "", task: "", action: "", result: "" }, bullets: [], metrics: [], tags: [], evidence: [] };
    saveExpLib([m, ...all]);
    kw = ""; filter = "全部";
    draw();
    const el = $(`.exp-card[data-id="${m.id}"]`, root);
    if (el) { el.open = true; el.scrollIntoView({ behavior: "smooth", block: "center" }); $("[data-f=title]", el)?.focus(); }
    toast("新增一条，展开改就行");
  });

  $("#expAi", root).addEventListener("click", () => {
    const p = $("#aiPanel", root), ta = $("#aiRaw", root);
    p.hidden = !p.hidden;
    if (p.hidden) return;
    /* 框里空着就铺一段样板：能照着替换成自己的，也能直接点拆解看效果 */
    if (!ta.value.trim()) ta.value = AI_SAMPLE;
    /* 手机上一聚焦就弹键盘，把刚展开的面板挡掉半屏，所以不抢焦点。
       用特性检测而不是直接调：老浏览器和测试环境里可能没有 matchMedia。 */
    const narrow = typeof matchMedia === "function" && matchMedia("(max-width: 640px)").matches;
    if (!narrow) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
    if (typeof p.scrollIntoView === "function") p.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  /* 想写自己的就一键清空，不用长按全选再删 */
  $("#aiClear", root).addEventListener("click", () => {
    const ta = $("#aiRaw", root);
    ta.value = "";
    ta.placeholder = "从「什么时候、在哪、做了什么、结果怎样」写起，流水账也行……";
    ta.focus();
  });

  $("#aiGo", root).addEventListener("click", async () => {
    const t = $("#aiRaw", root).value.trim();
    if (!t) { toast("先贴一段原料"); return; }
    track("split");
    const btn = $("#aiGo", root), info = $("#aiInfo", root);

    /* 落地：把规则拆的结果写进库（AI 通道挂掉时也走这里，不让人白贴一段） */
    const localRun = msg => {
      const mods = localSplit(t).modules.map(normExp);
      if (!mods.length) return false;
      saveExpLib([...mods, ...loadExpLib()]);
      track("split_ok");
      $("#aiRaw", root).value = "";
      kw = ""; filter = "全部";
      draw();
      mods.forEach(m => { const el = $(`.exp-card[data-id="${m.id}"]`, root); if (el) el.open = true; });
      info.textContent = msg(mods.length);
      return true;
    };

    /* AI 通道彻底不可用（key 没填、今日额度用完、SDK 加载失败）→ 直接走规则，别让人等 */
    if (!hasKey() && (aiLeft() <= 0 || !serverUsable())) {
      localRun(n => `✅ 本地拆出 ${n} 条（今天 AI 次数用完了，先用规则拆）`);
      toast("拆好了，展开补公司名和时间");
      return;
    }

    btn.disabled = true;
    info.textContent = "🤖 拆解中，10~30 秒…";
    try {
      const prof = getProfile();
      const out = await aiChat(
        `请把下面的原始经历整理拆分成独立模块。背景：求职者${prof.name}，${prof.school}，目标岗位：${prof.intent}。\n要求：\n1. type 取值：实习 / 项目 / 作品 / 社区 / 教育\n2. 每段经历一个模块，star 四格齐全；action 写具体做了什么，result 尽量量化（原文没有的数据标【待补】，绝不编造）\n3. metrics 提取原文所有量化数字，保留原口径\n4. bullets 写 2-3 条可直接放进简历的表述（一行一条，带数字，动词开头）\n5. tags 写 3-6 个能被 JD 命中的关键词\n6. evidence 写原文里提到的可验证凭据（报告/链接/文件），没有就留空数组\n7. 只根据原文整理，不虚构\n\n原始材料：\n${t.slice(0, 6000)}`,
        "你是资深简历顾问。只输出一个JSON对象：{\"modules\":[{\"type\":\"\",\"title\":\"\",\"period\":\"\",\"star\":{\"situation\":\"\",\"task\":\"\",\"action\":\"\",\"result\":\"\"},\"metrics\":[],\"bullets\":[],\"tags\":[],\"evidence\":[],\"note\":\"\"}]}"
      );
      const mods = (out.modules || []).map(normExp);
      if (!mods.length) throw new Error("没拆出模块，换个说法再试");
      saveExpLib([...mods, ...loadExpLib()]);
      track("split_ok");
      $("#aiRaw", root).value = "";
      info.textContent = `✅ 拆出 ${mods.length} 条，已入经历库`;
      kw = ""; filter = "全部";
      draw();
      mods.forEach(m => { const el = $(`.exp-card[data-id="${m.id}"]`, root); if (el) el.open = true; });
      toast(`拆出 ${mods.length} 条，展开就能改`);
      const q = $("#aiQuota", root);
      if (q && !hasKey()) q.textContent = `🎁 今日还剩 ${aiLeft()} 次免费 AI 拆解（每天 0 点重置）`;
    } catch (e) {
      /* AI 挂了不把人卡死：退回规则拆解，并说清为什么 */
      const why = aiErrText(e);
      if (!localRun(n => `⚠️ ${why}；已用本地规则拆了 ${n} 条`)) {
        info.textContent = "⚠️ " + why;
      } else {
        toast("AI 没连上，先用规则拆的 —— 展开改改也能用");
      }
    }
    btn.disabled = false;
  });

  /* 全量备份（2026-11-27 改）：原来只导 {profile_id, experiences}，
     投递表 83 条、答案库、预设全留在旧浏览器里 —— 用户以为备份了，换设备才发现少了半壁江山。
     现在导整个工作台的快照，导入端按 _kind 自动识别全量包 / 旧版经历包。 */
  $("#expExport", root).addEventListener("click", () => {
    const snap = {
      _kind: "qiuzhao-workbench-backup",
      _ver: 2,
      _at: new Date().toISOString(),
      exp_lib: loadExpLib(),
      track: LS.get(KEY_TRACK, null),
      track_fold: LS.get(KEY_TRACK_FOLD, {}),
      profile: LS.get(KEY_PROFILE, {}),
      questions: LS.get(KEY_QUESTIONS, []),
      preset_recent: LS.get(KEY_PRESET_RECENT, {})
    };
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `秋招工作台-备份-${todayISO()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    const nExp = snap.exp_lib.length, nApp = (snap.track?.apps || []).length;
    toast(`已备份：${nExp} 段经历 + ${nApp} 条投递 + 答案库`);
  });

  $("#expImport", root).addEventListener("click", () => {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = ".json";
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      try {
        const raw = JSON.parse(await f.text());

        /* ① 全量备份包：整站恢复 */
        if (raw && raw._kind === "qiuzhao-workbench-backup") {
          const exps = Array.isArray(raw.exp_lib) ? raw.exp_lib : [];
          const apps = raw.track?.apps || [];
          const qs = Array.isArray(raw.questions) ? raw.questions : [];
          const ok = confirm(
            `全量备份（${String(raw._at || "").slice(0, 10) || "日期未知"}）\n\n` +
            `经历 ${exps.length} 段 · 投递 ${apps.length} 条 · 面试题 ${qs.length} 条\n\n` +
            `「确定」= 覆盖当前全部数据并重新加载\n「取消」= 放弃`
          );
          if (!ok) return;
          LS.set(KEY_EXPLIB, exps.map(normExp));
          if (raw.track) LS.set(KEY_TRACK, raw.track);
          if (raw.track_fold) LS.set(KEY_TRACK_FOLD, raw.track_fold);
          if (raw.profile) LS.set(KEY_PROFILE, raw.profile);
          if (Array.isArray(raw.questions)) LS.set(KEY_QUESTIONS, qs);
          if (raw.preset_recent) LS.set(KEY_PRESET_RECENT, raw.preset_recent);
          /* 恢复出来的是「自己的数据」，别让样板种子再混进来 */
          localStorage.setItem(KEY_MODE, "self");
          localStorage.setItem(KEY_SEED_OFF, "1");
          toast("已恢复，正在重新加载…");
          setTimeout(() => location.reload(), 800);
          return;
        }

        /* ② 旧格式：只含经历数组 */
        const arr = Array.isArray(raw) ? raw : (raw.experiences || raw.modules || []);
        if (!arr.length) throw new Error("文件里没读到经历数组");
        const mods = arr.map(normExp);
        const merge = confirm(`导入 ${mods.length} 条。\n\n「确定」= 追加到现有 ${loadExpLib().length} 条后面\n「取消」= 直接覆盖现有经历库`);
        saveExpLib(merge ? [...mods, ...loadExpLib()] : mods);
        draw();
        toast(`已导入 ${mods.length} 条`);
      } catch (e) {
        toast("导入失败：" + e.message);
      }
    };
    inp.click();
  });

  draw();
}

/* ===== 资料库 ===== */
function viewLibrary(root) {
  root.innerHTML = `
    <div class="view-head">
      <span class="tag">STEP 4 · 面试准备</span>
      <h1>🎤 面试准备</h1>
      <p>简历、面试、岗位分析全部从这里的证据取材（当前档案：${esc(getProfile().name || "还没填")}）</p>
      <p class="hint" style="margin-top:8px">🧠 经历资产已升级成独立的 <a href="#/exp" style="color:var(--olive);font-weight:700">经历库</a> —— 在那里能直接改、能 AI 拆解、能导入导出，简历生成也从那里取材</p>
    </div>
    <div class="tabs">
      <button data-tab="story" class="active">面试故事</button>
      <button data-tab="jd">岗位 · 公司分析</button>
      <button data-tab="aiq">AI 面试题</button>
    </div>
    <div id="libBody"></div>`;
  const body = $("#libBody", root);
  const drawStory = () => {
    const list = DB.stories?.stories || [];
    body.innerHTML = list.length ? `<div class="stack">${list.map(st => `
      <div class="card">
        <h3>${esc(st.title)}</h3>
        <div class="body" style="margin-top:6px">${esc(st.core_line || st.outline || "待补充")}</div>
        ${(st.anticipated_questions || st.followups || []).length ? `<div class="evi">预判追问：<ul>${(st.anticipated_questions || st.followups).map(q => `<li>${esc(typeof q === "string" ? q : q.question)}</li>`).join("")}</ul></div>` : ""}
      </div>`).join("")}</div>` : `<div class="empty">面试故事库还没内容</div>`;
  };
  const drawJd = () => {
    const notes = DB.jdnotes?.notes || [];
    const exps = loadExpLib();
    body.innerHTML = notes.length ? `<div class="stack">${notes.map(n => {
      const linked = (n.highlight_experiences || []).map(id => exps.find(e => e.id === id)).filter(Boolean);
      return `
      <div class="card accent-top">
        <div class="row">
          <h3>${esc(n.company)} · ${esc(n.role)}</h3>
          <span class="spacer"></span>
          <span class="chip ${String(n.status || "").includes("TODO") ? "amber" : ""}">${esc(n.status || "已分析")}</span>
        </div>
        <div class="meta">${esc(n.platform || "")}${n.date ? ` · ${esc(n.date)}` : ""}</div>
        ${(n.jd_keypoints || []).length ? `<div class="evi"><b>JD 关键要求：</b><ul>${n.jd_keypoints.map(k => `<li>${esc(k)}</li>`).join("")}</ul></div>` : ""}
        ${(n.company_research || []).length ? `<div class="evi"><b>公司情报：</b><ul>${n.company_research.map(k => `<li>${esc(k)}</li>`).join("")}</ul></div>` : ""}
        ${linked.length ? `<div class="evi"><b>该突出的经历：</b><div style="margin-top:6px">${linked.map(e => `<span class="chip">${esc(e.title)}</span>`).join("")}</div></div>` : ""}
        ${n.content_strategy && !n.content_strategy.startsWith("TODO") ? `<div class="evi"><b>简历打法：</b>${esc(n.content_strategy)}</div>` : ""}
      </div>`;
    }).join("")}</div>` : `<div class="empty">还没有岗位分析。投递前把 JD 发给阿布，分析完存进这里，简历工作台就能对着打</div>`;
  };
  const drawAiq = () => {
    const qs = LS.get(KEY_QUESTIONS, []);
    body.innerHTML = `
      <div class="card">
        <h3>🤖 AI 面试题储备</h3>
        <p style="font-size:12.5px;color:var(--ink-3);margin:6px 0 10px">输入公司 + 岗位（+JD 更准），AI 预判面试题并给答题要点，积累在这里面试前刷。资料库第一条：先背熟「面试故事」tab 里的自我介绍。</p>
        <div class="row">
          <input type="text" class="slot-input" id="qCompany" placeholder="公司，如：四川信用通">
          <input type="text" class="slot-input" id="qRole" placeholder="岗位，如：AI产品助理">
        </div>
        <textarea id="qJd" placeholder="粘贴 JD（可选，能让题目更贴合）" style="min-height:60px;margin-top:8px"></textarea>
        <div class="row" style="margin-top:10px">
          <button class="btn ai" id="qGo">🤖 生成预判题</button>
          <span class="spacer"></span>
          <span id="qInfo" style="font-size:12px;color:var(--ink-3)"></span>
        </div>
      </div>
      <div class="stack" style="margin-top:12px" id="qList">
        ${qs.length ? qs.map((q, i) => `
        <div class="card">
          <div class="row"><h3>${esc(q.q)}</h3><span class="spacer"></span><span class="chip ghost">${esc(q.category || "")}</span>
          <button class="btn small ghost del" data-delq="${i}">删</button></div>
          <div class="evi"><b>答题要点：</b>${esc(q.points || "")}</div>
        </div>`).join("") : `<div class="empty">还没有储备题——生成第一批后，面试前就在这里抱佛脚</div>`}
      </div>`;
    $("#qGo", body).addEventListener("click", async () => {
      const c = $("#qCompany", body).value.trim(), r = $("#qRole", body).value.trim();
      const jd = $("#qJd", body).value.trim();
      if (!c || !r) { toast("公司名和岗位都要填"); return; }
      if (!hasKey() && (aiLeft() <= 0 || !serverUsable())) { toast("AI 通道暂时用不了：今天的免费次数用完了，或点右上角 ⚙️ 填自己的 key"); return; }
      const btn = $("#qGo", body);
      btn.disabled = true;
      $("#qInfo", body).textContent = "🤖 出题中，10~30 秒…";
      try {
        const p = getProfile();
        const out = await aiChat(
          `应聘公司：${c}；岗位：${r}。候选人背景：${p.school}，主投${p.intent}；亮点：用扣子（Coze）搭建的简历诊断智能体（五维评分卡 + 三级问题分级）、秋招投递管理工作台（纯前端 SPA，迭代 20+ 版，63 条真实投递记录）、在海艺电商实习用 AI 把图片处理耗时降低约 50%、从 0 起号做抖音知识科普内容（7 期，粉丝极少）。注意：该候选人没有开源项目、没有复购率数据、没有游戏垂类账号，不要围绕这些出题。\n${jd ? "JD全文：\n" + jd.slice(0, 3000) : ""}\n请生成 10 道这场面试最可能被问的问题，覆盖业务理解、作品深挖、行为面试、岗位技能四类，每题给出回答要点（结合候选人真实经历，不编造）。`,
          "你是资深面试官。只输出JSON：{\"questions\":[{\"q\":\"\",\"points\":\"\",\"category\":\"业务理解|作品深挖|行为面试|岗位技能\"}]}"
        );
        const list = (out.questions || []).map(q => ({ ...q, company: c, role: r }));
        LS.set(KEY_QUESTIONS, [...list, ...LS.get(KEY_QUESTIONS, [])]);
        $("#qInfo", body).textContent = `✅ ${list.length} 题已入储备`;
        drawAiq();
      } catch (e) {
        $("#qInfo", body).textContent = "⚠️ 没出成：" + aiErrText(e) + "。可以在 ⚙️ 里填自己的 key 再试";
        btn.disabled = false;
      }
    });
    $$("[data-delq]", body).forEach(b => b.addEventListener("click", () => {
      const qs = LS.get(KEY_QUESTIONS, []);
      qs.splice(+b.dataset.delq, 1);
      LS.set(KEY_QUESTIONS, qs);
      drawAiq();
    }));
  };
  const tabMap = { story: drawStory, jd: drawJd, aiq: drawAiq };
  $$(".tabs button", root).forEach(b => b.addEventListener("click", () => {
    $$(".tabs button", root).forEach(x => x.classList.remove("active"));
    b.classList.add("active");
    tabMap[b.dataset.tab]();
  }));
  drawStory();
}

/* ===== 简历生成（选料 → A4 预览可编辑 → 一键 PDF） ===== */
/* 模块时间键：取 period 里第一个 年.月，用于默认选料排序 */
const modKey = s => { const mt = String(s || "").match(/(\d{4})[.\-–年]\s*(\d{1,2})?/); return mt ? +(mt[1] + "." + String(mt[2] || 0).padStart(2, "0")) : 0; };

/* ===== V0.19：版式 / 照片 / 板块配置 =====
   配置（版式、主色、板块开关顺序、照片）和内容（经历文案）分开存：
   改配置只重排，不动内容；纸上手动改的字在重排时会丢，所以重排前给一次提示。 */
const KEY_RCFG = "qs_resume_cfg", KEY_PHOTO = "qs_photo";
const BLOCKS = [
  { id: "intern",  name: "实习经历", hint: "勾选的实习模块", kind: "main" },
  { id: "project", name: "项目经历", hint: "作品 / 副业 / 自媒体", kind: "main" },
  { id: "skills",  name: "专业技能", hint: "分栏版式自动进左栏", kind: "aux" },
  { id: "edu",     name: "教育背景", hint: "独立成块（开了就隐藏页眉学历）", kind: "aux" },
  { id: "honor",   name: "荣誉证书", hint: "一行一条，空着不显示", kind: "main" },
  { id: "summary", name: "自我评价", hint: "3 行以内最好", kind: "main" }
];
const LAYOUTS = [
  { id: "minimal", name: "经典单栏", desc: "最稳，ATS 最好读" },
  { id: "band",    name: "色带页眉", desc: "视觉强，内容/设计岗" },
  { id: "side",    name: "左右分栏", desc: "一页塞更多，技能走左栏" },
  { id: "serif",   name: "宋体正式", desc: "国企 / 事业单位 / 教师" }
];
const ACCENTS = { ink: "#111111", blue: "#1d4ed8", green: "#0f766e", purple: "#6d28d9", amber: "#b45309", rose: "#be123c" };
const DEFAULT_SKILLS = `AI 工具：DeepSeek、扣子（Coze）智能体搭建、WorkBuddy、AI 辅助编程（Python/JS）
运营技能：私域社群运营、A/B 测试、短视频运营、竞品分析`;

/* 版式缩略图：纯 div 画的 80px 小样，让人先看见长什么样，再决定选哪个。
   比文字 chip 强的地方在于：单栏 / 色带 / 分栏 / 宋体的差别，一眼就看出来了。 */
function layoutThumb(id, ac = "#111") {
  const bar = (w, h, c, extra = "") => `<i style="display:block;height:${h}px;width:${w};background:${c};border-radius:1px;${extra}"></i>`;
  const lines = (n = 2, c = "#dfe2e7") =>
    Array.from({ length: n }, (_, i) => bar(i === n - 1 ? "72%" : "100%", 2, c, "margin-bottom:2px")).join("");
  if (id === "band") return `<div style="height:100%">
      <div style="background:${ac};padding:7px 7px 8px">
        ${bar("52%", 5, "rgba(255,255,255,.92)", "margin-bottom:4px")}
        ${bar("34%", 2, "rgba(255,255,255,.55)")}
      </div>
      <div style="padding:6px 7px">${bar("24%", 2, ac, "margin-bottom:4px")}${lines(2)}
      ${bar("24%", 2, ac, "margin-top:5px;margin-bottom:4px")}${lines(2)}</div></div>`;
  if (id === "side") return `<div style="display:flex;height:100%">
      <div style="width:35%;background:#f1f2f4;padding:6px 5px">
        ${bar("16px", 22, "#d3d7de", "margin:0 auto 5px")}
        ${bar("68%", 3, "#b6bcc6", "margin:0 auto 5px")}
        ${bar("100%", 2, "#dcdfe5", "margin-bottom:2px")}
        ${bar("100%", 2, "#dcdfe5", "margin-bottom:2px")}
        ${bar("78%", 2, "#dcdfe5")}
      </div>
      <div style="flex:1;padding:6px">
        ${bar("62%", 4, "#c9cdd4", "margin-bottom:5px")}
        ${lines(3)}${bar("28%", 2, ac, "margin-top:4px;margin-bottom:3px")}${lines(2)}
      </div></div>`;
  if (id === "serif") return `<div style="height:100%;padding:7px 8px">
      ${bar("44%", 5, "#111", "margin:0 auto 3px")}
      ${bar("26%", 2, "#c9cdd4", "margin:0 auto 5px")}
      ${bar("100%", 1, "#111")}${bar("100%", 1, "#111", "margin-top:2px;margin-bottom:5px")}
      ${bar("24%", 2, "#8b9099", "margin-bottom:3px")}${lines(2)}
      ${bar("24%", 2, "#8b9099", "margin-top:5px;margin-bottom:3px")}${lines(2)}</div>`;
  return `<div style="height:100%;padding:7px 8px">
      ${bar("46%", 6, "#3a3f47", "margin-bottom:3px")}
      ${bar("30%", 2, "#c9cdd4", "margin-bottom:5px")}
      ${bar("100%", 1, ac, "margin-bottom:5px")}
      ${bar("24%", 2, ac, "margin-bottom:3px")}${lines(2)}
      ${bar("24%", 2, ac, "margin-top:5px;margin-bottom:3px")}${lines(2)}</div>`;
}

const RCFG_DEFAULT = () => ({
  layout: "minimal", color: "ink", photo: false,
  blocks: BLOCKS.map(b => ({ id: b.id, show: b.id === "intern" || b.id === "project" || b.id === "skills" })),
  head: { name: "", intent: "", proof: "", badge: "", phone: "", email: "", schoolLine: "", skills: "" },
  edu: { school: "", major: "", degree: "本科", period: "", gpa: "", courses: "" },
  honor: "", summary: ""
});
/* 增量合并：老版本存的配置里没有的字段用默认值补，避免升级后读到 undefined 白屏 */
function loadRCfg() {
  const d = RCFG_DEFAULT();
  const c = LS.get(KEY_RCFG, null);
  if (!c || typeof c !== "object") return d;
  const out = { ...d, ...c };
  if (!LAYOUTS.some(l => l.id === out.layout)) out.layout = d.layout;
  if (!ACCENTS[out.color]) out.color = d.color;
  const saved = Array.isArray(c.blocks) ? c.blocks : [];
  out.blocks = BLOCKS.map(b => {
    const hit = saved.find(x => x && x.id === b.id);
    const def = d.blocks.find(x => x.id === b.id);
    return { id: b.id, show: hit ? !!hit.show : def.show };
  });
  /* 保留用户排的顺序，配置里缺的板块按默认顺序补到末尾 */
  const rank = id => { const i = saved.findIndex(x => x && x.id === id); return i < 0 ? 999 : i; };
  out.blocks.sort((a, b) => rank(a.id) - rank(b.id));
  out.head = { ...d.head, ...(c.head || {}) };
  out.edu = { ...d.edu, ...(c.edu || {}) };
  return out;
}
function saveRCfg(cfg) { try { LS.set(KEY_RCFG, cfg); } catch (_) { toast("配置存不下，浏览器存储可能满了"); } }

const getPhoto = () => { try { return localStorage.getItem(KEY_PHOTO) || ""; } catch (_) { return ""; } };
/* 照片压缩：原图动辄 3–8MB，直接进 localStorage 会撑爆 5MB 配额（还会连累整个工作台存不进）。
   缩到 320px 宽的 JPEG 约 20–30KB，打印 25mm 宽完全够清晰。 */
function compressPhoto(file, maxW = 320) {
  return new Promise((res, rej) => {
    if (!/^image\//.test(file.type)) { rej(new Error("这不是图片文件")); return; }
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / (img.width || maxW));
        const cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.round((img.width || maxW) * scale));
        cv.height = Math.max(1, Math.round((img.height || maxW) * scale));
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        res(cv.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = () => rej(new Error("图片读不出来，换一张试试"));
      img.src = fr.result;
    };
    fr.onerror = () => rej(new Error("文件读取失败"));
    fr.readAsDataURL(file);
  });
}

function viewResume(root) {
  const mods = getAllModules();
  const p = getProfile();
  const cfg = loadRCfg();
  /* 教育背景默认值：从档案的「学校 · 专业」拆开，用户不用重打一遍 */
  const [pSchool, pMajor] = String(p.school || "").split(/\s*[·・]\s*/);
  const eduDef = {
    school: cfg.edu.school || pSchool || "",
    major: cfg.edu.major || pMajor || "",
    degree: cfg.edu.degree || "本科",
    period: cfg.edu.period || "",
    gpa: cfg.edu.gpa || "",
    courses: cfg.edu.courses || ""
  };
  /* 默认选料：最新 2 段实习 + 3 段项目类经历（一页纸主推），其余默认不勾可手动加 */
  const idx = mods.map((m, i) => ({ m, i }));
  const interns = idx.filter(x => x.m.type === "实习").sort((a, b) => modKey(b.m.period) - modKey(a.m.period));
  const projects = idx.filter(x => x.m.type !== "实习").sort((a, b) => modKey(b.m.period) - modKey(a.m.period));
  const defaultOn = new Set([...interns.slice(0, 2), ...projects.slice(0, 3)].map(x => x.i));
  /* —— 结构配比：实习固定 2 段、项目最多 3 段（按 JD 关键词命中数挑，无 JD 时按时间新） —— */
  const autoBalance = () => {
    const ms = getAllModules();
    const jd = ($("#genJd", root)?.value || "");
    const hits = KEYWORDS.filter(k => jd.includes(k));
    const score = m => {
      const hay = [m.title, ...(m.tags || []), ...(m.bullets || [])].join(" ");
      return hits.filter(k => hay.includes(k)).length;
    };
    const boxes = $$(".pickMod", root);
    const rank = isIntern => ms.map((m, i) => ({ m, i }))
      .filter(x => (x.m.type === "实习") === isIntern)
      .sort((a, b) => score(b.m) - score(a.m) || modKey(b.m.period) - modKey(a.m.period));
    /* 实习：补足到 2 段，多出的按匹配度砍掉 */
    const interns = rank(true);
    const onInt = interns.filter(x => boxes[x.i]?.checked);
    for (const c of interns) { if (onInt.length >= 2) break; if (!boxes[c.i].checked) { boxes[c.i].checked = true; onInt.push(c); } }
    if (onInt.length > 2) onInt.slice(2).forEach(x => { if (boxes[x.i]) boxes[x.i].checked = false; });
    /* 项目：最多 3 段，至少保 1 段 */
    const projs = rank(false);
    const onProj = projs.filter(x => boxes[x.i]?.checked);
    if (onProj.length > 3) onProj.slice(3).forEach(x => { if (boxes[x.i]) boxes[x.i].checked = false; });
    else if (onProj.length < 1 && projs[0]) boxes[projs[0].i].checked = true;
  };

  /* —— 岗位定向预设：一键按岗位方向生成定向简历（数据在 data/resume_presets.json，改文件即可） —— */
  const presets = DB.presets?.presets || [];
  /* 页眉「证据行」：让 HR 在 3 秒内知道「凭什么」。3 条硬事实，全部可验证 */
  const PROOF_DEFAULT = "独立交付 2 个可运行 AI 应用 · 用 AI 把图片处理耗时降低约 50% · 从 0 搭过内容生产流水线";
  let currentPreset = null;
  const applyPreset = (pid) => {
    const pr = presets.find(x => x.id === pid);
    if (!pr) { toast("没找到这个岗位预设"); return false; }
    const mods = getAllModules();
    const want = new Set(pr.pick || []);
    $$(".pickMod", root).forEach((b, i) => { b.checked = want.has(mods[i]?.id); });
    const setv = (sel, val) => { const el = $(sel, root); if (el && val != null) el.value = val; };
    setfv("#ppIntent", pr.intent);
    setfv("#ppProof", pr.proof || PROOF_DEFAULT);
    setfv("#ppBadge", pr.badge);
    setfv("#ppSkills", (pr.skills || []).join("\n"));
    autoBalance();
    /* 预设只带主色，版式沿用用户当前选择 —— 换岗位不该把人挑好的版式也换掉 */
    if (pr.tpl && ACCENTS[String(pr.tpl).replace(/^c-/, "")]) {
      cfg.color = String(pr.tpl).replace(/^c-/, "");
      saveRCfg(cfg);
    }
    currentPreset = pid;
    return true;
  };
  root.innerHTML = `
    <div class="view-head">
      <span class="tag">STEP 2 · 做简历</span>
      <h1>📝 做简历</h1>
      <p>选一个目标岗位 → 自动勾好该突出的经历 → A4 预览里点哪改哪 → 导出 PDF</p>
    </div>
    <div class="card tip-jd">
      <div class="row">
        <span>💡 不确定这份简历该突出什么？</span>
        <span class="spacer"></span>
        <button class="btn small ghost" data-nav="bench">粘贴 JD 看匹配点 →</button>
      </div>
    </div>
    ${presets.length ? `
    <div class="card" id="presetCard">
      <h3>🎯 岗位定向一键生成</h3>
      <p class="hint" style="margin:4px 0 8px">点一个岗位 = 自动勾经历、换意向、换技能重点、换配色；生成后仍可手动微调</p>
      <input id="presetKw" class="slot-input" placeholder="🔍 搜公司或岗位，如：字节 / 运营 / 广州（共 ${presets.length} 个预设）">
      <div id="presetRecent"></div>
      <div id="presetGroups"></div>
    </div>` : ""}
    <div class="card">
      <h3>1️⃣ 目标岗位 JD（可选，用于推荐选料）</h3>
      <textarea id="genJd" placeholder="把 JD 粘进来（不粘也能手动勾选）" style="min-height:70px"></textarea>
      <div class="row" style="margin-top:10px">
        <button class="btn small ghost" id="genReco">按 JD 推荐选料</button>
        <span class="spacer"></span>
        <span style="font-size:12px;color:var(--ink-3)">共 ${mods.length} 个可选模块</span>
      </div>
    </div>
    <div class="card" style="margin-top:12px">
      <h3>2️⃣ 选料（勾选进简历）</h3>
      <p class="hint" style="margin:4px 0">📌 默认只勾最新 2 段实习 + 3 段项目（一页纸刚好），想加的自己补勾</p>
      <div class="stack" style="margin-top:8px">
      ${mods.map((m, i) => `
        <label class="variant" style="align-items:flex-start">
          <input type="checkbox" class="pickMod" data-i="${i}" ${defaultOn.has(i) ? "checked" : ""} style="margin-top:4px">
          <div style="flex:1"><b>${esc(m.title || "未命名模块")}</b> <span class="chip ghost">${esc(m.type || "")}${m.src === "local" ? " · 本机" : ""}</span>
          <div style="font-size:12px;color:var(--ink-3)">${esc(toArr(m.metrics).slice(0, 3).join(" · "))}</div></div>
        </label>`).join("") || `<div class="empty">还没有可选模块——先去「简历工作台」投喂经历</div>`}
      </div>
    </div>
    <div class="card" style="margin-top:12px">
      <h3>3️⃣ 选版式（4 套）& 主色（6 色）</h3>
      <p class="hint" style="margin:4px 0 0">版式决定结构，主色决定气质 —— 两个独立换，怎么搭都行</p>
      <div class="tpl-cards" id="tplCards">
        ${LAYOUTS.map(l => `
        <button type="button" class="tpl-card${cfg.layout === l.id ? " active" : ""}" data-layout="${l.id}">
          <div class="tpl-thumb">${layoutThumb(l.id, ACCENTS[cfg.color])}</div>
          <b>${l.name}</b><span>${l.desc}</span>
        </button>`).join("")}
      </div>
      <div class="row" style="margin-top:14px;align-items:center;gap:12px">
        <b style="font-size:12.5px">主色</b>
        <div class="clr-row" id="clrRow" style="margin-top:0">
          ${Object.entries(ACCENTS).map(([k, v]) => `<button type="button" class="clr-dot${cfg.color === k ? " active" : ""}" data-color="${k}" title="${k}" style="background:${v}"></button>`).join("")}
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:12px">
      <h3>4️⃣ 照片（可加，可不加）</h3>
      <div class="photo-box" style="margin-top:10px">
        <div class="photo-prev" id="photoPrev">${getPhoto() ? `<img src="${getPhoto()}" alt="">` : "未上传"}</div>
        <div>
          <input type="file" id="photoFile" accept="image/*" hidden>
          <div class="row" style="gap:8px">
            <button class="btn small" id="photoPick">📷 上传照片</button>
            <button class="btn small ghost" id="photoDel">移除</button>
          </div>
          <label style="display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12.5px;cursor:pointer">
            <input type="checkbox" id="photoShow" ${cfg.photo ? "checked" : ""}> 简历上显示照片
          </label>
        </div>
      </div>
      <p class="hint">💡 纯色背景、正面、露肩最好。只有勾了「显示照片」才进 PDF。照片压到 320px 后只存你自己浏览器，不上传服务器。</p>
    </div>

    <div class="card" style="margin-top:12px">
      <h3>5️⃣ 板块：开关 + 排序</h3>
      <p class="hint" style="margin:4px 0 0">不要的关掉，顺序按你想法排。这里定的就是最终顺序（纸上还能再 ↑↓ 微调）</p>
      <div class="blk-list" id="blkList"></div>
      <details style="margin-top:8px">
        <summary style="cursor:pointer;font-size:12.5px;font-weight:700">📄 教育背景 / 荣誉 / 自我评价 内容（填了才显示）</summary>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px">
          <label class="fld">学校<input id="eduSchool" value="${esc(eduDef.school)}"></label>
          <label class="fld">专业<input id="eduMajor" value="${esc(eduDef.major)}"></label>
          <label class="fld">学历<input id="eduDegree" value="${esc(eduDef.degree)}" placeholder="本科 / 硕士"></label>
          <label class="fld">在校时间<input id="eduPeriod" value="${esc(eduDef.period)}" placeholder="2023.09 – 2027.06"></label>
          <label class="fld">GPA / 排名<input id="eduGpa" value="${esc(eduDef.gpa)}" placeholder="3.6/4.0（专业前 15%）"></label>
          <label class="fld">主修课程<input id="eduCourses" value="${esc(eduDef.courses)}" placeholder="结构力学、材料力学"></label>
          <label class="fld" style="grid-column:1/-1">荣誉证书（一行一条，空着不显示）<textarea id="bdHonor" style="min-height:50px">${esc(cfg.honor)}</textarea></label>
          <label class="fld" style="grid-column:1/-1">自我评价（一段，3 行以内）<textarea id="bdSummary" style="min-height:54px">${esc(cfg.summary)}</textarea></label>
        </div>
      </details>
    </div>

    <div class="card" style="margin-top:12px">
      <h3>6️⃣ 页眉信息（可改）</h3>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">
        <label class="fld">姓名<input id="ppName" value="${esc(cfg.head.name || p.name)}"></label>
        <label class="fld">求职意向<input id="ppIntent" value="${esc(cfg.head.intent || p.intent)}"></label>
        <label class="fld" style="grid-column:1/-1">页眉证据行（一行硬事实，可改可清空）<input id="ppProof" value="${esc(cfg.head.proof || PROOF_DEFAULT)}"></label>
        <label class="fld" style="grid-column:1/-1">到岗承诺（页眉徽章，一行，可改可清空）<input id="ppBadge" value="${esc(cfg.head.badge || p.badge || "27届 · 可全职实习6个月")}"></label>
        <label class="fld">电话<input id="ppPhone" value="${esc(cfg.head.phone || p.phone)}"></label>
        <label class="fld">邮箱<input id="ppEmail" value="${esc(cfg.head.email || p.email)}"></label>
        <label class="fld" style="grid-column:1/-1">页眉学历（一行 · 只写届别/学历/学校，不写专业、不写年月；开了「教育背景」板块会自动隐藏这行）<input id="ppSchool" value="${esc(cfg.head.schoolLine || p.edu)}"></label>
        <label class="fld" style="grid-column:1/-1">专业技能（每行一条，可改）<textarea id="ppSkills" style="min-height:52px">${esc(cfg.head.skills || DEFAULT_SKILLS)}</textarea></label>
      </div>
      <div class="row" style="margin-top:12px">
        <button class="btn ai" id="genGo">✨ 生成排版预览</button>
        <button class="btn" id="genPdf" disabled>🖨️ 导出 PDF</button>
        <span class="spacer"></span>
      </div>
      <p class="hint">💡 导出建议用电脑 Chrome / Edge；部分手机浏览器导出会把文字变成图片，机器简历筛选（ATS）读不了</p>
    </div>
    <div class="paper-wrap" id="paperWrap" hidden>
      <p class="hint no-print" id="pageInfo" style="text-align:center;margin:0 0 6px;font-weight:700"></p>
      <p class="hint no-print mob-only">📱 手机上按屏幕宽度自适应显示，方便你看清和修改；导出 PDF 仍是标准 A4 排版</p>
      <div class="paper t-minimal" id="paper" contenteditable="true"></div>
      <p class="hint no-print" style="text-align:center;margin-top:8px">👆 点任意文字直接改；点板块右上角 ↑↓ 调整章节顺序（比如把项目经历提到实习前面）；满意后点「导出 PDF」→ 在打印对话框选「另存为 PDF」</p>
    </div>
    <details style="margin-top:18px">
      <summary style="cursor:pointer;font-weight:700">📚 历史底稿库（知识库导入的 ${(DB.resumes?.versions || []).length} 份）</summary>
      <div class="stack" style="margin-top:10px">
        ${(DB.resumes?.versions || []).map(v => `
        <div class="card"><div class="row"><h3>${esc(v.name)}</h3><span class="spacer"></span>
        ${v.content_markdown ? `<button class="btn small ghost" data-copy="${esc(v.content_markdown)}">复制全文</button>` : ""}</div>
        <div class="meta">${esc(v.status || "")}</div></div>`).join("")}
      </div>
    </details>`;
  $$("[data-copy]", root).forEach(b => b.addEventListener("click", () => copyText(b.dataset.copy)));

  /* —— 预设列表改造（2026-10-28）：70 个预设不再铺满一屏，改成搜索 + 分组折叠 + 最近使用 —— */
  const openSecs = { general: true, company: false };
  const chipHtml = pr => `<button class="btn small ghost preset-chip${pr.id === currentPreset ? " tpl-chip-active" : ""}" data-preset="${esc(pr.id)}">${esc(pr.name)}</button>`;
  const drawPresets = (q = "") => {
    const groupsEl = $("#presetGroups", root), recentEl = $("#presetRecent", root);
    if (!groupsEl) return;
    const kw = q.trim().toLowerCase();
    if (kw) {
      const hit = presets.filter(pr => (pr.name + " " + (pr.intent || "")).toLowerCase().includes(kw));
      recentEl.innerHTML = "";
      groupsEl.innerHTML = hit.length
        ? `<p class="preset-hit">🔍 搜到 <b>${hit.length}</b> 个</p><div class="preset-grid">${hit.map(chipHtml).join("")}</div>`
        : `<div class="empty" style="margin-top:10px">没搜到「${esc(q)}」，换个词试试</div>`;
      return;
    }
    const recent = LS.get(KEY_PRESET_RECENT, []).map(id => presets.find(pr => pr.id === id)).filter(Boolean);
    recentEl.innerHTML = recent.length
      ? `<div class="preset-recent"><span class="preset-label">🕘 最近用过</span>${recent.map(chipHtml).join("")}</div>` : "";
    /* 名字里含「·」的是具体公司岗，不含的是通用方向 —— 通用方向少而常用，默认展开 */
    const isCompany = pr => /[·・]/.test(pr.name);
    const general = presets.filter(pr => !isCompany(pr));
    const company = presets.filter(isCompany);
    groupsEl.innerHTML = `
      <details class="preset-sec" data-k="general" ${openSecs.general ? "open" : ""}>
        <summary>📌 通用方向<span class="preset-cnt">${general.length}</span></summary>
        <div class="preset-grid">${general.map(chipHtml).join("")}</div>
      </details>
      <details class="preset-sec" data-k="company" ${openSecs.company ? "open" : ""}>
        <summary>🏢 具体公司 · 岗位<span class="preset-cnt">${company.length}</span></summary>
        <div class="preset-grid">${company.map(chipHtml).join("")}</div>
      </details>`;
    $$(".preset-sec", groupsEl).forEach(d => d.addEventListener("toggle", () => { openSecs[d.dataset.k] = d.open; }));
  };
  drawPresets();
  $("#presetKw", root)?.addEventListener("input", ev => drawPresets(ev.target.value));
  $("#presetCard", root)?.addEventListener("click", ev => {
    const b = ev.target.closest(".preset-chip");
    if (!b) return;
    const pid = b.dataset.preset;
    if (!applyPreset(pid)) return;
    drawColorDots(); drawLayoutCards();
    const rec = LS.get(KEY_PRESET_RECENT, []).filter(x => x !== pid);
    LS.set(KEY_PRESET_RECENT, [pid, ...rec].slice(0, 4));
    drawPresets($("#presetKw", root)?.value || "");
    $("#genGo", root).click();
  });

  $("#genReco", root).addEventListener("click", () => {
    const jd = $("#genJd", root).value.trim();
    if (!jd) { toast("先粘 JD 再推荐"); return; }
    const hits = KEYWORDS.filter(k => jd.includes(k));
    const mods = getAllModules();
    $$(".pickMod", root).forEach((b, i) => {
      const m = mods[i];
      const hay = [m.title, ...(m.tags || []), ...(m.bullets || []), m.star ? Object.values(m.star).join("") : ""].join("");
      b.checked = hits.filter(k => hay.includes(k)).length > 0 || i < 4;
    });
    toast("已按 JD 推荐勾选（命中关键词的经历优先），记得人工过一遍");
  });

  /* ===== 版式 / 照片 / 板块：改一下立刻重排，不用重新点生成 ===== */
  const fv = s => ($(s, root)?.value ?? "").trim();
  let paperBuilt = false, paperTouched = false, saveTimer = null;

  /* 页眉 + 教育 + 荣誉 + 自我评价 随改随存：
     原来页面一跳走这些就全清空了，填第二遍很劝退 */
  const saveHead = () => {
    cfg.head = {
      name: fv("#ppName"), intent: fv("#ppIntent"), proof: fv("#ppProof"), badge: fv("#ppBadge"),
      phone: fv("#ppPhone"), email: fv("#ppEmail"), schoolLine: fv("#ppSchool"), skills: fv("#ppSkills")
    };
    cfg.edu = {
      school: fv("#eduSchool"), major: fv("#eduMajor"), degree: fv("#eduDegree"),
      period: fv("#eduPeriod"), gpa: fv("#eduGpa"), courses: fv("#eduCourses")
    };
    cfg.honor = fv("#bdHonor");
    cfg.summary = fv("#bdSummary");
    saveRCfg(cfg);
  };

  const drawLayoutCards = () => {
    const box = $("#tplCards", root);
    if (!box) return;
    box.innerHTML = LAYOUTS.map(l => `
      <button type="button" class="tpl-card${cfg.layout === l.id ? " active" : ""}" data-layout="${l.id}">
        <div class="tpl-thumb">${layoutThumb(l.id, ACCENTS[cfg.color])}</div>
        <b>${l.name}</b><span>${l.desc}</span>
      </button>`).join("");
  };
  const drawColorDots = () => {
    const box = $("#clrRow", root);
    if (!box) return;
    box.innerHTML = Object.entries(ACCENTS).map(([k, c]) =>
      `<button type="button" class="clr-dot${cfg.color === k ? " active" : ""}" data-color="${k}" title="${k}" style="background:${c}"></button>`).join("");
  };
  const drawBlocks = () => {
    const box = $("#blkList", root);
    if (!box) return;
    box.innerHTML = cfg.blocks.map((b, i) => {
      const meta = BLOCKS.find(x => x.id === b.id) || { name: b.id, hint: "" };
      return `<div class="blk-row${b.show ? "" : " off"}">
        <label><input type="checkbox" data-bshow="${b.id}" ${b.show ? "checked" : ""}>
          <span><span class="blk-name">${esc(meta.name)}</span><br><span class="blk-hint">${esc(meta.hint)}</span></span></label>
        <button class="mv" data-bup="${b.id}" ${i === 0 ? "disabled" : ""} title="上移">↑</button>
        <button class="mv" data-bdown="${b.id}" ${i === cfg.blocks.length - 1 ? "disabled" : ""} title="下移">↓</button>
      </div>`;
    }).join("");
  };
  const paintPhotoPrev = () => {
    const box = $("#photoPrev", root);
    if (!box) return;
    const d = getPhoto();
    box.innerHTML = d ? `<img src="${d}" alt="">` : "未上传";
  };
  drawLayoutCards(); drawColorDots(); drawBlocks(); paintPhotoPrev();

  /* 实时页数：克隆一份去掉 min-height 的纸量自然高度，按 A4 297mm 换算 */
  const updatePages = () => {
    const paper = $("#paper", root), info = $("#pageInfo", root);
    if (!paper || !info || $("#paperWrap", root).hidden) return;
    const clone = paper.cloneNode(true);
    clone.style.cssText += ";min-height:0;position:absolute;left:-9999px;visibility:hidden";
    document.body.appendChild(clone);
    const mm = clone.scrollHeight * 25.4 / 96;
    clone.remove();
    const pages = Math.max(1, Math.ceil(mm / 297));
    if (pages <= 1) {
      info.textContent = "📄 当前约 1 页（A4）✅ 主流简历标准";
      info.style.color = "#15803d";
    } else {
      info.textContent = `📄 当前约 ${pages} 页 ⚠️ 主流简历最好 1 页：关掉几个板块，或删减每条的字`;
      info.style.color = "#b91c1c";
    }
  };

  /* —— 内容清洗：去掉编辑备注 / 状态标记，面试官不该看到它们 —— */
  const clean = s => String(s || "")
    .replace(/（[^）]*?(简称|可写|已确认|需核实|待确认|待补|待定|具体止月|具体时间|口径|简历写|弱相关|闲聊)[^）]*）/g, "")
    .replace(/[✅⚠️]/g, "")
    .replace(/（[（]?\s*）|\s+）$/g, "")
    .trim();
  /* —— 数据高亮：只包样式不改文字，ATS 照样读 —— */
  const hl = s => esc(s).replace(/(\d[\d.,]*(?:\s*(?:%|[万亿千百wWkK]|\+|倍))*)/g, m => "<strong class=\"pp-num\">" + m + "</strong>");
  /* —— 量化去重：数字要点已出现在正文 bullet 里的，不再重复一行 —— */
  const dedupMetrics = (metrics, bullets) => {
    const hay = bullets.join(" ").replace(/\s/g, "");
    return toArr(metrics).map(clean).filter(mt => {
      const tokens = mt.match(/\d[\d.,]*\s*(?:%|[万亿千百wWkK]|倍|\+)?/g);
      if (!tokens || !tokens.length) return false;
      return !tokens.every(t => hay.includes(t.replace(/\s/g, "")));
    });
  };
  /* 长句拆条：用 ①②③ 分隔的整段，拆成一行一条的可扫读短句 */
  const splitLines = s => {
    const t = String(s || "").trim();
    if (!t) return [];
    if (/[①②③④⑤⑥⑦⑧⑨⑩]/.test(t)) return t.split(/[①②③④⑤⑥⑦⑧⑨⑩]/).map(x => x.trim()).filter(x => x.length >= 4);
    return [t];
  };
  const secBtns = `<span class="sec-btns no-print"><button type="button" class="sec-up" title="上移板块">↑</button><button type="button" class="sec-down" title="下移板块">↓</button></span>`;

  const expSec = (label, list) => {
    if (!list.length) return "";
    return `<div class="pp-sec"><h2>${label}</h2>${list.map(m => {
      const raw = (m.bullets && m.bullets.length ? m.bullets : [m.star?.action, m.star?.result]).filter(Boolean).map(clean);
      const lines = raw.flatMap(splitLines);
      const mts = dedupMetrics(m.metrics, lines);
      return `<div class="pp-item">
        <div class="pp-item-h"><strong class="pp-org">${clean(m.title)}</strong>${m.period ? `<span class="pp-time">${clean(m.period)}</span>` : ""}</div>
        ${lines.length ? `<ul class="pp-lines">${lines.map(x => `<li>${hl(x)}</li>`).join("")}</ul>` : ""}
        ${mts.length ? `<div class="pp-ach">${mts.map(x => "<span>" + hl(x) + "</span>").join("")}</div>` : ""}
        </div>`;
    }).join("")}${secBtns}</div>`;
  };
  const skillsSec = () => {
    const list = fv("#ppSkills").split("\n").map(s => s.trim()).filter(Boolean);
    if (!list.length) return "";
    return `<div class="pp-sec"><h2>专业技能</h2><ul class="pp-skills">${list.map(s => `<li>${esc(s)}</li>`).join("")}</ul>${secBtns}</div>`;
  };
  const eduSec = () => {
    const school = fv("#eduSchool"), major = fv("#eduMajor"), degree = fv("#eduDegree");
    if (!school && !major) return "";
    const sub = [degree, major].filter(Boolean).join(" · ");
    const gpa = fv("#eduGpa"), period = fv("#eduPeriod"), courses = fv("#eduCourses");
    return `<div class="pp-sec"><h2>教育背景</h2><div class="pp-item">
      <div class="pp-item-h"><strong class="pp-org">${esc(school || major)}</strong>${period ? `<span class="pp-time">${esc(period)}</span>` : ""}</div>
      ${(sub || gpa) ? `<div class="pp-edu-sub">${esc(sub)}${gpa ? `${sub ? " ｜ " : ""}GPA ${esc(gpa)}` : ""}</div>` : ""}
      ${courses ? `<ul class="pp-lines"><li>主修课程：${esc(courses)}</li></ul>` : ""}
      </div>${secBtns}</div>`;
  };
  const textSec = (label, txt, asList) => {
    const raw = String(txt || "").split("\n").map(s => s.trim()).filter(Boolean);
    if (!raw.length) return "";
    return `<div class="pp-sec"><h2>${label}</h2>${asList
      ? `<ul class="pp-lines">${raw.map(s => `<li>${hl(s)}</li>`).join("")}</ul>`
      : `<p class="pp-text">${hl(raw.join(" "))}</p>`}${secBtns}</div>`;
  };

  /* 生成整张纸。版式决定结构：分栏版式把「技能 / 教育」搬进左栏，
     其余版式按用户排的顺序平铺进 .pp-body。 */
  const buildPaper = () => {
    const shown = cfg.blocks.filter(b => b.show);
    if (!shown.length) { toast("一个板块都没开，先打开一个再生成"); return false; }
    const modsNow = getAllModules();
    const picked = $$(".pickMod", root).filter(b => b.checked).map(b => modsNow[+b.dataset.i]).filter(Boolean);
    const needExp = shown.some(b => b.id === "intern" || b.id === "project");
    if (needExp && !picked.length) { toast("实习/项目板块开着，但一段经历都没勾 —— 上面勾两段，或把这两个板块关掉"); return false; }

    const groups = { intern: [], project: [] };
    picked.forEach(m => groups[m.type === "实习" ? "intern" : "project"].push(m));
    Object.values(groups).forEach(arr => arr.sort((a, b) => modKey(clean(b.period)) - modKey(clean(a.period))));

    const htmlOf = id => ({
      intern: () => expSec("实习经历", groups.intern),
      project: () => expSec("项目经历", groups.project),
      skills: skillsSec,
      edu: eduSec,
      honor: () => textSec("荣誉证书", fv("#bdHonor"), true),
      summary: () => textSec("自我评价", fv("#bdSummary"), false)
    }[id] || (() => ""))();

    const blocks = shown.map(b => ({ id: b.id, html: htmlOf(b.id) })).filter(b => b.html);
    if (!blocks.length) { toast("还没内容可排：勾几段经历，或填一下技能 / 教育"); return false; }

    const photo = cfg.photo ? getPhoto() : "";
    const eduBadge = fv("#ppSchool");
    const badge = fv("#ppBadge");
    /* 学历只出现一处：开了「教育背景」板块且填了学校，页眉那枚学历徽章自动让位 */
    const eduBlockOn = !!shown.find(b => b.id === "edu") && !!(fv("#eduSchool") || fv("#eduMajor"));
    const makeHead = inSide => `<div class="pp-head${photo && !inSide ? " has-photo" : ""}">
      ${photo && !inSide ? `<img class="pp-photo pp-photo-top" src="${photo}" alt="">` : ""}
      <h1 class="pp-name">${esc(fv("#ppName"))}</h1>
      <div class="pp-intent">${esc(fv("#ppIntent"))}</div>
      ${fv("#ppProof") ? `<div class="pp-proof">${esc(fv("#ppProof"))}</div>` : ""}
      ${((eduBadge && !eduBlockOn) || badge) ? `<div class="pp-badges">${eduBadge && !eduBlockOn ? `<span class="pp-badge pp-badge-edu">${esc(eduBadge)}</span>` : ""}${badge ? `<span class="pp-badge">${esc(badge)}</span>` : ""}</div>` : ""}
      <div class="pp-contact"><span>电话：${esc(fv("#ppPhone"))}</span><span>邮箱：${esc(fv("#ppEmail"))}</span></div>
    </div>`;

    const isSide = cfg.layout === "side";
    const auxIds = ["skills", "edu"];
    const html = isSide
      ? `<div class="pp-side">${photo ? `<img class="pp-photo" src="${photo}" alt="">` : ""}${makeHead(true)}${blocks.filter(b => auxIds.includes(b.id)).map(b => b.html).join("")}</div>
         <div class="pp-body">${blocks.filter(b => !auxIds.includes(b.id)).map(b => b.html).join("")}</div>`
      : `${makeHead(false)}<div class="pp-body">${blocks.map(b => b.html).join("")}</div>`;

    const paper = $("#paper", root);
    paper.className = ["paper", "t-minimal", cfg.layout !== "minimal" ? "t-" + cfg.layout : "", "c-" + cfg.color].filter(Boolean).join(" ");
    paper.innerHTML = html;
    paper.setAttribute("contenteditable", "true");
    $("#paperWrap", root).hidden = false;
    paperTouched = false;

    /* 板块 ↑↓：在纸上也能再微调（只交换同级 .pp-sec） */
    $$(".sec-btns button", paper).forEach(btn => btn.addEventListener("click", ev => {
      ev.preventDefault(); ev.stopPropagation();
      const el = btn.closest(".pp-sec");
      const prev = el.previousElementSibling, next = el.nextElementSibling;
      if (btn.classList.contains("sec-up") && prev?.classList.contains("pp-sec")) prev.before(el);
      if (btn.classList.contains("sec-down") && next?.classList.contains("pp-sec")) next.after(el);
      updatePages();
    }));
    /* oninput 用赋值不用 addEventListener：纸是复用的，监听器会越叠越多 */
    paper.oninput = () => { paperTouched = true; updatePages(); };
    updatePages();
    return true;
  };

  const regen = (silent = false) => {
    saveHead();
    const wasTouched = paperTouched;
    if (!buildPaper()) return false;
    try { localStorage.setItem(KEY_RESUME_MADE, "1"); } catch (_) {}
    paperBuilt = true;
    $("#genPdf", root).disabled = false;
    if (!silent) {
      try { $("#paperWrap", root).scrollIntoView({ behavior: "smooth", block: "start" }); } catch (_) {}
      toast("预览生成 ✅ 点文字可改，板块右上 ↑↓ 可调顺序");
    } else if (wasTouched) {
      toast("已重排 —— 你在纸上手动改的那几处被重置了");
    }
    return true;
  };

  $("#genGo", root).addEventListener("click", () => regen(false));

  /* 版式卡 / 主色点：点一下立刻重排，看到的就是最终样子 */
  $("#tplCards", root).addEventListener("click", ev => {
    const btn = ev.target.closest(".tpl-card");
    if (!btn) return;
    const id = btn.dataset.layout;
    if (cfg.layout === id) return;
    cfg.layout = id;
    saveRCfg(cfg);
    drawLayoutCards();
    if (paperBuilt) regen(true);
    toast("版式：" + (LAYOUTS.find(l => l.id === id)?.name || "") + (paperBuilt ? "" : " · 点「生成排版预览」看效果"));
  });
  $("#clrRow", root).addEventListener("click", ev => {
    const btn = ev.target.closest(".clr-dot");
    if (!btn) return;
    const k = btn.dataset.color;
    if (cfg.color === k) return;
    cfg.color = k;
    saveRCfg(cfg);
    drawColorDots(); drawLayoutCards();
    if (paperBuilt) regen(true);
  });

  /* 板块开关 / 排序：改完立刻重排 */
  $("#blkList", root).addEventListener("change", ev => {
    const id = ev.target.dataset?.bshow;
    if (!id) return;
    const b = cfg.blocks.find(x => x.id === id);
    if (!b) return;
    b.show = ev.target.checked;
    saveRCfg(cfg); drawBlocks();
    if (paperBuilt) regen(true);
  });
  $("#blkList", root).addEventListener("click", ev => {
    const up = ev.target.closest("[data-bup]"), dn = ev.target.closest("[data-bdown]");
    if (!up && !dn) return;
    const id = (up || dn).dataset[up ? "bup" : "bdown"];
    const i = cfg.blocks.findIndex(x => x.id === id);
    const j = up ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= cfg.blocks.length) return;
    [cfg.blocks[i], cfg.blocks[j]] = [cfg.blocks[j], cfg.blocks[i]];
    saveRCfg(cfg); drawBlocks();
    if (paperBuilt) regen(true);
  });

  /* 照片：上传 → 压缩 → 存本机；只有勾了「显示照片」才进简历 */
  $("#photoPick", root).addEventListener("click", () => $("#photoFile", root).click());
  $("#photoFile", root).addEventListener("change", async ev => {
    const f = ev.target.files?.[0];
    ev.target.value = "";
    if (!f) return;
    if (f.size > 12 * 1024 * 1024) { toast("图太大了（超过 12MB），换一张小点的"); return; }
    try {
      const d = await compressPhoto(f);
      try { localStorage.setItem(KEY_PHOTO, d); }
      catch (_) { toast("浏览器存储满了 —— 先去「投出去」导出备份，再清一清"); return; }
      cfg.photo = true;
      saveRCfg(cfg);
      $("#photoShow", root).checked = true;
      paintPhotoPrev();
      if (paperBuilt) regen(true);
      toast("照片已压缩保存 ✅ 只存在你自己浏览器");
    } catch (e) { toast(e.message || "照片处理失败"); }
  });
  $("#photoDel", root).addEventListener("click", () => {
    try { localStorage.removeItem(KEY_PHOTO); } catch (_) {}
    cfg.photo = false;
    saveRCfg(cfg);
    $("#photoShow", root).checked = false;
    paintPhotoPrev();
    if (paperBuilt) regen(true);
    toast("照片已移除");
  });
  $("#photoShow", root).addEventListener("change", ev => {
    if (ev.target.checked && !getPhoto()) { ev.target.checked = false; toast("先上传一张照片"); return; }
    cfg.photo = ev.target.checked;
    saveRCfg(cfg);
    if (paperBuilt) regen(true);
  });

  /* 页眉/教育等输入随改随存（防抖 500ms）。绑在字段本身而不是 root，
     这样换页面时监听器跟着 DOM 一起销毁，不会越积越多 */
  $$("#ppName,#ppIntent,#ppProof,#ppBadge,#ppPhone,#ppEmail,#ppSchool,#ppSkills,#eduSchool,#eduMajor,#eduDegree,#eduPeriod,#eduGpa,#eduCourses,#bdHonor,#bdSummary", root)
    .forEach(el => el.addEventListener("input", () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveHead, 500);
    }));

  $("#genPdf", root).addEventListener("click", () => {
    track("export");
    $("#paper", root).setAttribute("contenteditable", "false");
    document.body.classList.add("printing");
    window.print();
    setTimeout(() => {
      document.body.classList.remove("printing");
      $("#paper", root).setAttribute("contenteditable", "true");
    }, 500);
  });

  /* 自动化测试口：?print=1（hash 内）全选模块 → 生成预览 → 进入打印态（供 headless 打印验证文字可提取） */
  const qs = location.hash.includes("?") ? new URLSearchParams(location.hash.split("?")[1]) : new URLSearchParams(location.search);
  if (qs.get("print")) {
    if (qs.get("layout")) { cfg.layout = qs.get("layout"); saveRCfg(cfg); drawLayoutCards(); }
    if (qs.get("color")) { cfg.color = qs.get("color"); saveRCfg(cfg); drawColorDots(); drawLayoutCards(); }
    const pid = qs.get("preset");
    if (pid) applyPreset(pid);
    else if (!qs.get("default")) $$(".pickMod", root).forEach(b => b.checked = true);
    $("#genGo", root).click();
    $("#paper", root).setAttribute("contenteditable", "false");
    document.body.classList.add("printing");
    window.__printReady = true;
  }
}

/* ===== 简历工作台（JD 匹配粗筛 + 经历投喂） ===== */
const KEYWORDS = ["AI", "Agent", "RAG", "AIGC", "大模型", "运营", "内容", "用户", "数据", "活动", "新媒体", "短视频", "直播", "社群", "增长", "策划", "文案", "简历", "作品", "开源", "效率", "工具", "自动化", "提示词", "复盘", "转化", "投放", "私域", "公众号", "抖音", "视频号"];
function viewBench(root) {
  root.innerHTML = `
    <div class="view-head">
      <div class="row">
        <div>
          <span class="tag">STEP 2 · 做简历 · 辅助</span>
          <h1>🔧 JD 匹配分析</h1>
          <p>粘贴 JD，看这份简历该重点突出哪几段经历。看完回「做简历」生成</p>
        </div>
        <span class="spacer"></span>
        <button class="btn small" data-nav="resume">← 回做简历</button>
      </div>
    </div>
    <div class="card">
      <textarea id="jdInput" placeholder="把岗位 JD 全文粘进来…"></textarea>
      <div class="row" style="margin-top:10px">
        <button class="btn" id="jdGo">分析匹配</button>
        <span class="spacer"></span>
        <span style="font-size:12px;color:var(--ink-3)">输入什么存什么，不上传服务器</span>
      </div>
    </div>
    <div id="benchOut" style="margin-top:14px"></div>
    <div class="card" style="margin-top:14px">
      <div class="row">
        <h3>🌾 经历投喂</h3>
        <span class="spacer"></span>
        <span class="chip ghost">已收归「经历库」</span>
      </div>
      <p style="font-size:12.5px;color:var(--ink-3);margin:6px 0 10px">经历拆解、AI 入库、逐条修改统一收进 🧠 经历库了 —— 在那边拆完，这里和简历生成读的是同一份料，不会再出现「改了一边另一边不生效」。</p>
      <button class="btn ai" data-nav="exp">🧠 去经历库投喂经历</button>
    </div>`;
  bindNav(root);
  $("#jdGo", root).addEventListener("click", () => {
    const jd = $("#jdInput", root).value.trim();
    const out = $("#benchOut", root);
    if (!jd) { toast("先粘 JD 再分析"); return; }
    const hits = KEYWORDS.filter(k => jd.includes(k));
    const exps = getAllModules().map(e => {
      const hay = [e.title, ...(e.tags || []), ...Object.values(e.star || {})].join("");
      const matched = hits.filter(k => hay.includes(k) || hay.includes(k.toLowerCase()));
      const kwBonus = KEYWORDS.filter(k => hay.includes(k)).length;
      return { e, score: matched.length * 2 + kwBonus, matched };
    }).sort((a, b) => b.score - a.score).filter(x => x.score > 0);
    const summary = `【JD分析存档】\n公司/岗位：（填一下）\n\nJD关键词：${hits.join("、") || "无"}\n\n建议突出的经历：\n${exps.slice(0, 3).map(({ e, score, matched }) => `- ${e.title}（匹配${score}，命中：${matched.join("、") || "通用相关"}）`).join("\n") || "- 无明显匹配，需先补经历库"}`;
    out.innerHTML = `
      <div class="card">
        <h3>命中的岗位关键词</h3>
        <div style="margin-top:8px">${hits.length ? hits.map(k => `<span class="chip">${esc(k)}</span>`).join("") : `<span class="chip ghost">JD 里没扫到常用关键词，可能是小众岗位</span>`}</div>
      </div>
      <div class="card" style="margin-top:12px">
        <div class="row">
          <h3>该突出哪些经历（按匹配度排序）</h3>
          <span class="spacer"></span>
          <button class="btn small ghost" id="copyBench">复制存档 → 发给阿布进资料库</button>
        </div>
        <div style="margin-top:10px">
        ${exps.length ? exps.map(({ e, score, matched }) => `
          <div class="match-item">
            <span class="score">${score}</span>
            <div>
              <b>${esc(e.title)}</b>
              <div style="color:var(--ink-2);font-size:12.5px">命中：${matched.length ? matched.map(esc).join("、") : "通用相关"}${(e.star?.result) ? ` · 成果：${esc(e.star.result)}` : ""}</div>
            </div>
          </div>`).join("") : `<div class="empty">没扫到相关经历，这份 JD 可能需要先补经历库</div>`}
        </div>
      </div>`;
    $("#copyBench", root)?.addEventListener("click", () => copyText(summary, "已复制，发给阿布就能存进资料库"));
  });

}

/* ===== 投递进度：Excel 式分组表格 =====
   数据真源 = localStorage qs_track_v2；data/applications.json 只作首次种子，
   以及 schema 升级时按「公司+岗位+日期」回填空字段（用户改过的不动）。
   旧版的本机增量记录首次加载会自动并入，不丢。 */
const TRACK_KEY = "tracker_demo";
const KEY_TRACK = "qs_track_v2";
const KEY_TRACK_FOLD = "qs_track_fold";
const TRACK_FIELDS = ["company", "role", "status", "salary", "schedule", "city", "address", "date", "source", "offer", "resume", "next", "note"];
const TRACK_COLS = [
  { k: "company", label: "公司", w: 172 },
  { k: "role", label: "岗位", w: 148 },
  { k: "salary", label: "薪资", w: 106 },
  { k: "schedule", label: "工作时间", w: 118 },
  { k: "city", label: "地点", w: 96, sortable: false },
  { k: "date", label: "投递日", w: 92 },
  { k: "offer", label: "结果", w: 80 },
  { k: "note", label: "备注", w: 0 }
];
const TRACK_LIMIT = 10;   /* 每组默认最多显示的条数，多的折叠成一行 */
const TRACK_OFFERS = ["", "待定", "已发 Offer", "未通过", "已放弃"];
let tSort = { k: "date", dir: -1 };
let tKw = "";
const tOpen = new Set();
const tShowAll = new Set();

/* 备注瘦身：note 开头常常是「城市 · 薪资 · 工作时间 · 规模 · 行业」，
   前面几列已经展示过，这里剥掉重复部分，只留新信息 */
function noteBrief(a) {
  const norm = s => String(s || "").replace(/[\s·|｜]+/g, "");
  const shown = [a.city, a.salary, a.schedule, a.source].map(norm).filter(Boolean);
  const parts = String(a.note || "").split(/\s*[·|｜]\s*/).filter(Boolean);
  const keep = parts.filter(x => {
    const nx = norm(x);
    return !shown.some(k => nx.includes(k) || k.includes(nx));
  });
  return (keep.length ? keep : parts).join(" · ");
}

/* 地点：有详细地址就把区拼在城市后面，如 成都·武侯 */
function placeText(a) {
  if (a.city && a.address) {
    const m = a.address.match(/([\u4e00-\u9fa5]{2,3})区/);
    return m ? a.city + "·" + m[1] : a.city;
  }
  return a.city || a.address || "";
}

const trackUid = () => "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const todayISO = () => {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
};

function normApp(a) {
  const o = { id: a?.id || trackUid() };
  TRACK_FIELDS.forEach(k => { o[k] = String(a?.[k] ?? ""); });
  ["salary", "city", "schedule", "address"].forEach(k => { if (a?.[k + "_auto"]) o[k + "_auto"] = true; });
  return o;
}

function loadLocalApps() {
  try { return JSON.parse(localStorage.getItem(TRACK_KEY) || "[]"); }
  catch { return []; }
}

function loadTrackLib() {
  const schema = DB.applications?.schema || 1;
  const remote = (DB.applications?.applications || []).map(normApp);
  const cur = LS.get(KEY_TRACK, null);
  if (cur && Array.isArray(cur.apps)) {
    if ((cur.ver || 1) < schema) {
      const key = a => [a.company, a.role, a.date].join("|");
      const map = new Map(remote.map(a => [key(a), a]));
      cur.apps.forEach(a => {
        const r = map.get(key(a));
        if (!r) return;
        TRACK_FIELDS.forEach(f => { if (!a[f] && r[f]) a[f] = r[f]; });
      });
      cur.ver = schema;
      LS.set(KEY_TRACK, cur);
    }
    cur.apps.forEach(a => { if (!a.id) a.id = trackUid(); });
    return cur.apps;
  }
  /* 种子开关：产品版（QS_SEED=false）或点过「重新开始」时，不从 json 灌投递记录 */
  const on = seedEnabled();
  const seed = on ? [...remote, ...loadLocalApps().map(normApp)] : [];
  LS.set(KEY_TRACK, { ver: schema, apps: seed });
  return seed;
}

function saveTrackLib(apps) {
  LS.set(KEY_TRACK, { ver: DB.applications?.schema || 2, apps });
}

/* 下载文本：CSV 带 BOM，Excel 双击不乱码 */
function downloadFile(text, name, mime) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function exportTrackCSV(apps) {
  const head = ["公司", "岗位", "状态", "薪资", "工作时间", "城市", "公司地址", "投递日期", "渠道", "结果", "简历文件", "下一步", "备注"];
  const rows = apps.map(a => [a.company, a.role, a.status, a.salary, a.schedule, a.city, a.address, a.date, a.source, a.offer, a.resume, a.next, a.note]);
  const q = v => '"' + String(v ?? "").replace(/"/g, '""') + '"';
  const csv = "\uFEFF" + [head, ...rows].map(r => r.map(q).join(",")).join("\r\n");
  downloadFile(csv, `投递进度-${todayISO()}.csv`, "text/csv;charset=utf-8");
}

const offerCls = v => v === "已发 Offer" ? "o-ok" : v === "未通过" ? "o-fail" : v === "待定" ? "o-wait" : v === "已放弃" ? "o-drop" : "";

function viewTracker(root) {
  const flow = DB.applications?.status_flow || ["已收藏", "简历已出", "已投递", "笔试中", "面试中", "Offer", "结束-未通过", "结束-放弃"];
  const apps0 = loadTrackLib();
  const fold = LS.get(KEY_TRACK_FOLD, {});
  const idxOf = Object.fromEntries(flow.map((s, i) => [s, i]));
  const sent = apps0.filter(a => (idxOf[a.status] ?? -1) >= (idxOf["已投递"] ?? 2));
  const interviewing = apps0.filter(a => a.status === "面试中");
  const offers = apps0.filter(a => a.status === "Offer" || a.offer === "已发 Offer");
  const pct = n => sent.length ? (n / sent.length * 100).toFixed(1) + "%" : "0.0%";
  const cnt = st => apps0.filter(a => a.status === st).length;

  root.innerHTML = `
    <div class="view-head">
      <div class="row">
        <div>
          <span class="tag">TRACKER</span>
      <h1>📋 投递进度</h1>
          <p>共 ${apps0.length} 条 · 点单元格直接改，改完自动存本机</p>
        </div>
        <span class="spacer"></span>
        <button class="btn small" id="tAdd">+ 新增一行</button>
      </div>
    </div>
    <div class="kpi-row">
      <div class="kpi"><div class="k">已收藏</div><div class="v">${cnt("已收藏")}</div><div class="s">SAVED</div></div>
      <div class="kpi"><div class="k">简历已出</div><div class="v">${cnt("简历已出")}</div><div class="s">RESUME</div></div>
      <div class="kpi"><div class="k">已投递</div><div class="v">${cnt("已投递")}</div><div class="s">SUBMITTED</div></div>
      <div class="kpi ${interviewing.length ? "hot" : ""}"><div class="k">面试中</div><div class="v">${interviewing.length}</div><div class="s">转化 ${pct(interviewing.length)}</div></div>
      <div class="kpi ${offers.length ? "hot" : ""}"><div class="k">Offer</div><div class="v">${offers.length}</div><div class="s">转化 ${pct(offers.length)}</div></div>
    </div>
    <div class="xl-toolbar">
      <input type="text" class="xl-search" id="tKw" placeholder="🔍 搜公司 / 岗位 / 城市 / 备注">
      <select class="xl-sort" id="tSort">
        <option value="date:-1">最近投递</option>
        <option value="date:1">最早投递</option>
        <option value="company:1">公司 A→Z</option>
        <option value="salary:-1">薪资高→低</option>
        <option value="city:1">按城市</option>
      </select>
      <span class="spacer"></span>
      <button class="btn small ghost" id="tCsv">⬇ 导出 CSV</button>
      <button class="btn small ghost" id="tJson">备份 JSON</button>
      <button class="btn small ghost" id="tRestore">恢复备份</button>
    </div>
    <div id="trackBody"></div>
    <p class="hint" style="margin-top:10px">💡 表头点一下按这列排序；点「地点」「备注」或行尾 ▾ 展开详情（地址 / 简历 / 备注全文）。数据存在本机浏览器，换设备前点「备份 JSON」，到新环境点「恢复备份」。</p>`;

  const body = $("#trackBody", root);

  function sortApps(list) {
    const { k, dir } = tSort;
    return [...list].sort((x, y) => {
      if (k === "salary") {
        const num = v => parseFloat(String(v || "").replace(/[^\d.]/g, "")) || -1;
        return (num(x.salary) - num(y.salary)) * dir;
      }
      return String(x[k] || "").localeCompare(String(y[k] || ""), "zh") * dir;
    });
  }

  function detailRow(a) {
    return `<tr class="xl-drow"><td colspan="${TRACK_COLS.length + 1}">
      <div class="xl-dgrid">
        <label>状态<select data-id="${a.id}" data-field="status">${flow.map(s => `<option value="${esc(s)}"${s === a.status ? " selected" : ""}>${esc(s)}</option>`).join("")}</select></label>
        <label>工作时间<input data-id="${a.id}" data-field="schedule" value="${esc(a.schedule)}" placeholder="如 5天/周 · 3个月 · 双休"></label>
        <label>渠道<input data-id="${a.id}" data-field="source" value="${esc(a.source)}" placeholder="Boss直聘 / 内推 / 官网"></label>
        <label class="wide">公司地址<input data-id="${a.id}" data-field="address" value="${esc(a.address)}" placeholder="如 成都武侯区天府软件园 C 区 5 栋"></label>
        <label>简历文件<input data-id="${a.id}" data-field="resume" value="${esc(a.resume)}"></label>
        <label>下一步<input data-id="${a.id}" data-field="next" value="${esc(a.next)}" placeholder="如：9/30 面试"></label>
        <label>城市<input data-id="${a.id}" data-field="city" value="${esc(a.city)}" placeholder="北京 / 成都"></label>
        <label class="wide">备注<textarea data-id="${a.id}" data-field="note" rows="4">${esc(a.note)}</textarea></label>
      </div>
      <div class="xl-dfoot">
        <button class="btn small ghost" data-copy="${esc((a.company || "") + " · " + (a.role || ""))}">复制公司·岗位</button>
        <span class="spacer"></span>
        <button class="btn small danger" data-del="${a.id}">删除这条</button>
      </div>
    </td></tr>`;
  }

  function paint() {
    const kw = tKw.toLowerCase();
    const hit = a => !kw || [a.company, a.role, a.city, a.address, a.salary, a.schedule, a.source, a.note, a.status].join(" ").toLowerCase().includes(kw);
    const list = apps0.filter(hit);
    const groups = kw ? flow.filter(st => list.some(a => a.status === st)) : [...flow];
    list.forEach(a => { if (!groups.includes(a.status)) groups.push(a.status); });

    if (!list.length && !kw) {
      body.innerHTML = `<div class="empty">还没有投递记录 —— 每投一家，点右上角「+ 新增一行」。<br><br>还没有简历？先去 <a href="#/resume" style="color:var(--olive);font-weight:700">做一份</a>，或者在 <a href="#/exp" style="color:var(--olive);font-weight:700">我的经历</a> 里把料攒起来。</div>`;
      return;
    }
    if (!groups.length) {
      body.innerHTML = `<div class="empty">${kw ? "没搜到匹配的记录，换个词试试" : "还没有投递记录，点右上角「+ 新增一行」开始"}</div>`;
      return;
    }

    body.innerHTML = groups.map(st => {
      const rows = sortApps(list.filter(a => a.status === st));
      const isOpen = fold[st] ?? rows.length > 0;
      const gcls = st.includes("Offer") ? "ok" : (st.includes("结束") ? "off" : "");
      const head = `
        <div class="xl-ghead ${gcls}" data-fold="${esc(st)}">
          <span class="xl-caret">${isOpen ? "▾" : "▸"}</span>
          <b>${esc(st)}</b>
          <span class="xl-gcnt">${rows.length}</span>
          <span class="spacer"></span>
          <button class="xl-addbtn" data-addrow="${esc(st)}">+ 加一条</button>
        </div>`;
      if (!isOpen) return `<div class="xl-group">${head}</div>`;
      const cols = TRACK_COLS.map(c => `<col${c.w ? ` style="width:${c.w}px"` : ""}>`).join("");
      const thead = TRACK_COLS.map(c => c.sortable === false
        ? `<th class="plain">${esc(c.label)}</th>`
        : `<th data-sort="${c.k}" class="${c.w ? "" : "wide"}">${esc(c.label)}<span class="xl-ar">${tSort.k === c.k ? (tSort.dir > 0 ? "↑" : "↓") : "↕"}</span></th>`
      ).join("") + `<th class="xl-th-d"></th>`;
      const showAll = tShowAll.has(st) || kw;
      const visible = showAll ? rows : rows.slice(0, TRACK_LIMIT);
      const rest = rows.length - visible.length;
      const trs = visible.map(a => {
        const open = tOpen.has(a.id);
        const cells = TRACK_COLS.map(c => {
          if (c.k === "offer") {
            return `<td class="xl-offer ${offerCls(a.offer)}"><select data-id="${a.id}" data-field="offer">${TRACK_OFFERS.map(o => `<option value="${esc(o)}"${o === a.offer ? " selected" : ""}>${esc(o || "—")}</option>`).join("")}</select></td>`;
          }
          if (c.k === "note") {
            return `<td class="xl-note" data-k="note" data-id="${a.id}" title="${esc(a.note)}">${esc(noteBrief(a))}</td>`;
          }
          if (c.k === "city") {
            const val = placeText(a);
            const auto = a.city_auto || a.address_auto;
            return `<td data-k="city" data-id="${a.id}" class="${auto ? "xl-auto" : ""}" title="${esc(a.address || a.city || "从备注推断，点一下改掉")}">${esc(val)}</td>`;
          }
          const auto = ["salary", "schedule"].includes(c.k) && a[c.k + "_auto"];
          const tip = auto ? "从备注推断，点一下改掉" : (["company", "role"].includes(c.k) ? a[c.k] : "");
          return `<td data-k="${c.k}" data-id="${a.id}" class="${auto ? "xl-auto" : ""}"${tip ? ` title="${esc(tip)}"` : ""}>${esc(a[c.k] || "")}</td>`;
        }).join("");
        return `<tr class="${open ? "on" : ""}">${cells}<td class="xl-dt"><button data-exp="${a.id}" title="${open ? "收起" : "展开详情"}">${open ? "▴" : "▾"}</button></td></tr>`
          + (open ? detailRow(a) : "");
      }).join("");
      const more = rest > 0
        ? `<div class="xl-more" data-more="${esc(st)}">还有 ${rest} 条没显示 · 点开全部 ▾</div>`
        : (tShowAll.has(st) && rows.length > TRACK_LIMIT && !kw
            ? `<div class="xl-more" data-less="${esc(st)}">收起，只看最近 ${TRACK_LIMIT} 条 ▴</div>` : "");
      return `<div class="xl-group">${head}
        <div class="xl-wrap"><table class="xl" style="table-layout:fixed">
          <colgroup>${cols}<col style="width:36px"></colgroup>
          <thead><tr>${thead}</tr></thead>
          <tbody>${trs}</tbody>
        </table></div>${more}
      </div>`;
    }).join("");
  }

  function commit(td) {
    const id = td.dataset.id, k = td.dataset.k;
    if (k === "note" || k === "city") return;   /* 这两列显示的是精简文本，只能从详情行改 */
    const apps = loadTrackLib();
    const a = apps.find(x => x.id === id);
    if (!a) return;
    const v = td.textContent.trim();
    if (a[k] === v) return;
    if (k === "company" && !v) {
      saveTrackLib(apps.filter(x => x.id !== id));
      render();
      toast("公司名空着，这条已丢弃");
      return;
    }
    a[k] = v;
    delete a[k + "_auto"];
    saveTrackLib(apps);
    paint();
  }

  function addRow(status) {
    const apps = loadTrackLib();
    const a = normApp({ status: status || "已投递", date: todayISO() });
    apps.unshift(a);
    saveTrackLib(apps);
    tSort = { k: "date", dir: -1 };
    fold[status] = true;
    LS.set(KEY_TRACK_FOLD, fold);
    render();
    setTimeout(() => {
      const td = $(`td[data-k="company"][data-id="${a.id}"]`, root) || $("td[data-k]", root);
      if (td) {
        td.contentEditable = "true";
        td.classList.add("xl-editing");
        td.focus();
      }
    }, 40);
  }

  /* —— 事件委托：paint 只换 innerHTML，监听挂在 body 上不会失效 —— */
  body.addEventListener("click", e => {
    const t = e.target;
    const addBtn = t.closest("[data-addrow]");
    if (addBtn) { e.stopPropagation(); addRow(addBtn.dataset.addrow); return; }
    const foldBar = t.closest("[data-fold]");
    if (foldBar) {
      const st = foldBar.dataset.fold;
      fold[st] = !(fold[st] ?? apps0.some(a => a.status === st));
      LS.set(KEY_TRACK_FOLD, fold);
      paint();
      return;
    }
    const moreBtn = t.closest("[data-more]");
    if (moreBtn) { tShowAll.add(moreBtn.dataset.more); paint(); return; }
    const lessBtn = t.closest("[data-less]");
    if (lessBtn) { tShowAll.delete(lessBtn.dataset.less); paint(); return; }
    const expBtn = t.closest("[data-exp]");
    if (expBtn) {
      const id = expBtn.dataset.exp;
      tOpen.has(id) ? tOpen.delete(id) : tOpen.add(id);
      paint();
      return;
    }
    const delBtn = t.closest("[data-del]");
    if (delBtn) {
      const a = apps0.find(x => x.id === delBtn.dataset.del);
      if (!a) return;
      if (!confirm(`删除「${a.company || "未命名"}${a.role ? " · " + a.role : ""}」？删了不好找回。`)) return;
      saveTrackLib(loadTrackLib().filter(x => x.id !== a.id));
      render();
      toast("已删除");
      return;
    }
    const copyBtn = t.closest("[data-copy]");
    if (copyBtn) { copyText(copyBtn.dataset.copy); return; }
    const th = t.closest("th[data-sort]");  /* plain 表头没有 data-sort，自然跳过 */
    if (th) {
      const k = th.dataset.sort;
      tSort = { k, dir: tSort.k === k ? -tSort.dir : (k === "date" || k === "salary" ? -1 : 1) };
      $("#tSort", root).value = tSort.k + ":" + tSort.dir;
      paint();
      return;
    }
    const td = t.closest("td[data-k]");
    if (td && (td.dataset.k === "note" || td.dataset.k === "city")) {
      const id = td.dataset.id;
      tOpen.has(id) ? tOpen.delete(id) : tOpen.add(id);
      paint();
      return;
    }
    if (td && !td.isContentEditable) {
      td.contentEditable = "true";
      td.classList.add("xl-editing");
      td.focus();
      const r = document.createRange();
      r.selectNodeContents(td); r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges(); s.addRange(r);
    }
  });

  body.addEventListener("focusout", e => {
    const td = e.target.closest?.("td[data-k]");
    if (!td || !td.isContentEditable) return;
    td.contentEditable = "false";
    td.classList.remove("xl-editing");
    commit(td);
  });

  body.addEventListener("change", e => {
    const f = e.target.closest?.("[data-field]");
    if (!f) return;
    const apps = loadTrackLib();
    const a = apps.find(x => x.id === f.dataset.id);
    if (!a) return;
    if (a[f.dataset.field] === f.value) return;
    a[f.dataset.field] = f.value;
    saveTrackLib(apps);
    if (f.dataset.field === "status") { render(); return; }  // 换组 + KPI 跟着变
    if (f.dataset.field === "offer") paint();
  });

  body.addEventListener("keydown", e => {
    if (!e.target.isContentEditable) return;
    if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); e.target.blur(); }
  });

  $("#tKw", root).addEventListener("input", e => { tKw = e.target.value.trim(); paint(); });
  $("#tSort", root).addEventListener("change", e => {
    const [k, d] = e.target.value.split(":");
    tSort = { k, dir: Number(d) };
    paint();
  });
  $("#tAdd", root).addEventListener("click", () => addRow("已投递"));
  $("#tCsv", root).addEventListener("click", () => { exportTrackCSV(loadTrackLib()); toast("CSV 已导出，Excel 直接打开"); });
  $("#tJson", root).addEventListener("click", () => {
    downloadFile(JSON.stringify({ schema: DB.applications?.schema || 2, applications: loadTrackLib() }, null, 2), `投递进度备份-${todayISO()}.json`, "application/json");
    toast("已备份，换设备用「恢复备份」导回来");
  });

  /* 之前只有备份没有恢复，提示语却写着「能导回来」—— 补上这条路 */
  $("#tRestore", root).addEventListener("click", () => {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = ".json";
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      try {
        const raw = JSON.parse(await f.text());
        const arr = Array.isArray(raw) ? raw : (raw.applications || raw.apps || []);
        if (!arr.length) throw new Error("文件里没读到投递记录");
        const cur = loadTrackLib().length;
        const merge = confirm(`读到 ${arr.length} 条投递记录。\n\n「确定」= 追加到现有 ${cur} 条后面\n「取消」= 覆盖现有投递表`);
        const next = merge ? [...arr.map(normApp), ...loadTrackLib()] : arr.map(normApp);
        LS.set(KEY_TRACK, { ver: DB.applications?.schema || 2, apps: next });
        paint();
        toast(`已恢复 ${arr.length} 条投递记录`);
      } catch (e) {
        toast("恢复失败：" + e.message);
      }
    };
    inp.click();
  });

  $("#tSort", root).value = tSort.k + ":" + tSort.dir;
  paint();
}

/* ===== 插件：网申填写助手 ===== */
function viewAutofill(root) {
  const answers = DB.answers?.answers || [];
  root.innerHTML = `
    <div class="view-head">
      <span class="tag">AUTOFILL</span>
      <h1>🧩 网申填写助手</h1>
      <p>常见开放题答案库，点一下复制，粘贴进网申表</p>
    </div>
    <div class="stack">
      ${answers.map(a => `
        <div class="card answer-q">
          <h3>${esc(a.question)}</h3>
          <div class="meta">${esc(a.usage || "")}</div>
          ${Object.entries(a.variants || {}).map(([k, v]) => `
            <div class="variant">
              <div style="flex:1"><b style="font-size:12px;color:var(--accent)">${esc(k)}</b><br>${esc(v)}</div>
              ${v && !v.startsWith("TODO") ? `<button class="btn small ghost" data-copy="${esc(v)}">复制</button>` : `<span class="chip amber">待补充</span>`}
            </div>`).join("")}
        </div>`).join("")}
    </div>`;
  $$("[data-copy]", root).forEach(b => b.addEventListener("click", () => copyText(b.dataset.copy)));
}

/* ===== 插件：打招呼语 ===== */
function viewGreet(root) {
  const tpls = DB.greetings?.templates || [];
  root.innerHTML = `
    <div class="view-head">
      <span class="tag">GREETING</span>
      <h1>🧩 面试打招呼语</h1>
      <p>填公司岗位 → 模板变量自动替换 → 复制开聊</p>
    </div>
    <div class="card" style="margin-bottom:12px">
      <div class="row">
        <input type="text" class="slot-input" id="gCompany" placeholder="公司名，如：字节跳动">
        <input type="text" class="slot-input" id="gRole" placeholder="岗位名，如：AI产品运营">
      </div>
    </div>
    <div class="stack">
      ${tpls.length ? tpls.map(t => `
        <div class="card">
          <div class="row">
            <h3>${esc(t.platform)} · ${esc(t.role_type)}</h3>
            <span class="spacer"></span>
            <span class="chip amber">${esc(t.style || "")}</span>
          </div>
          <div class="variant" style="margin-top:10px">
            <div style="flex:1" data-raw="${esc(t.body)}">${esc(t.body)}</div>
            <button class="btn small ghost" data-greet="${esc(t.id)}">替换并复制</button>
          </div>
        </div>`).join("") : `<div class="empty">打招呼语库还是空的。<br>按「平台 + 岗位类型」写几条自己的开场话术存进来，投的时候填公司名就自动拼好</div>`}
    </div>`;
  const fill = s => s
    .replace(/\{公司名\}|\{company\}/g, $("#gCompany", root)?.value?.trim() || "{公司名}")
    .replace(/\{岗位名\}|\{role\}/g, $("#gRole", root)?.value?.trim() || "{岗位名}");
  $$("[data-greet]", root).forEach(b => b.addEventListener("click", () => {
    const id = b.dataset.greet;
    const tpl = tpls.find(t => t.id === id);
    if (!tpl) return;
    copyText(fill(tpl.body), "已替换并复制 ✅");
  }));
}

/* 设置弹窗：抽成函数，新人引导第 1 步的按钮也要能唤起 */
function openSettings() {
  const prof = getProfile();
  $("#setKey").value = localStorage.getItem(KEY_API) || "";
  $("#setName").value = prof.name;
  $("#setPhone").value = prof.phone;
  $("#setEmail").value = prof.email;
  $("#setSchool").value = prof.school;
  $("#setIntent").value = prof.intent;
  $("#settingsModal").hidden = false;
}

/* ===== 启动 ===== */
(async function init() {
  const view = $("#view");
  view.innerHTML = `<div class="empty">正在拉取数据…</div>`;
  try {
    await loadData();
    pruneToPublic();
    /* 旧版本遗留的真实身份要清掉，清完再渲染 —— 否则第一屏就是错的名字 */
    purgeStaleIdentity();
    bindNav(document);
    render();
  } catch (err) {
    view.innerHTML = `<div class="empty">数据加载失败：${esc(err.message)}<br><br>请通过本地服务器访问（别直接双击打开文件），或检查 data/ 目录是否完整</div>`;
  }
  /* —— 设置弹窗 —— */
  const modal = $("#settingsModal");
  $("#gearBtn").addEventListener("click", openSettings);
  $("#settingsClose").addEventListener("click", () => modal.hidden = true);
  modal.addEventListener("click", e => { if (e.target === modal) modal.hidden = true; });
  $("#settingsSave").addEventListener("click", () => {
    const k = $("#setKey").value.trim();
    k ? localStorage.setItem(KEY_API, k) : localStorage.removeItem(KEY_API);
    /* 有名字才算「填完档案」，空表点保存不算 —— 否则漏斗会把误触算进来 */
    if ($("#setName").value.trim()) track("profile");
    LS.set(KEY_PROFILE, {
      v: PROFILE_VER,
      name: $("#setName").value.trim(), phone: $("#setPhone").value.trim(),
      email: $("#setEmail").value.trim(), school: $("#setSchool").value.trim(), intent: $("#setIntent").value.trim()
    });
    modal.hidden = true;
    toast("设置已保存（只存在本机浏览器）✅");
    render();
  });
  /* 清空并重新开始：回到新人引导。设 seed_off 防止经历库又被 json 灌回来 */
  $("#settingsReset").addEventListener("click", () => {
    const ok = confirm("清空本机所有数据，回到开始页？\n\n会删掉：经历库、投递记录、档案信息、生成标记。\nAPI Key 会保留。建议先导出备份。\n\n此操作不可撤销。");
    if (!ok) return;
    ["qs_exp_lib", "qs_modules", "qs_questions", "qs_profile", "qs_track_v2",
     "qs_track_fold", "qs_last_view", "qs_preset_recent", "qs_resume_made"]
      .forEach(k => localStorage.removeItem(k));
    localStorage.setItem(KEY_SEED_OFF, "1");
    modal.hidden = true;
    toast("已清空，回到开始页");
    location.hash = "#/home";
    render();
  });
  /* 回到首屏：重新选一次模式。不删数据，只把「已选过路」这个状态抹掉 */
  $("#settingsLanding").addEventListener("click", () => {
    localStorage.removeItem(KEY_MODE);
    modal.hidden = true;
    location.hash = "#/landing";
    location.reload();
  });
  /* 想把示例数据要回来（体验完整版用） */
  $("#settingsReseed").addEventListener("click", () => {
    localStorage.removeItem(KEY_SEED_OFF);
    localStorage.removeItem("qs_exp_lib");
    localStorage.removeItem("qs_track_v2");
    localStorage.removeItem("qs_track_fold");
    modal.hidden = true;
    toast("已恢复示例经历");
    location.hash = "#/home";
    render();
  });
})();

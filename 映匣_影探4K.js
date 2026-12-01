/* =====================================================================
   影探4K — 映匣 / CatVod / TVBox type 3 单文件 JS 爬虫 v1.0.0
   作者：Bolinxxlin

   由「影探4K 融合版 Python Spider」逐模块转写为全设备通用单文件 JS：
   映匣（iPhone / iPad / Apple TV / Mac）、TVBox / FongMi / STV 等
   支持 CatVod type 3 的客户端都能用同一份文件。

   一个文件就是一条源，零外部依赖：
     ① 映匣：「文件」App 点开本 .js → 分享 → 用映匣打开，
        或 设置 › 新增订阅 › 从文件导入
     ② TVBox / FongMi / STV：sites 里写
        {"key":"yingtan4k","name":"影探4K","type":3,"api":"<本文件URL>"}
   只用运行时自带的同步 req(url, options)，不 import/export、不用 Node、
   不用 drpy2.min.js，也不依赖 CryptoJS / nativeCrypto —— AES 解密是
   文件内自带的纯 JS 实现（AES-128/192/256 · CBC · PKCS7），任何 QuickJS
   引擎都能跑。

   接口：init(ext) · home(filter) · homeVod() · category(tid,pg,filter,extend)
         · detail(ids) · search(wd,quick,pg) · play(flag,id)
   导出：globalThis.__JS_SPIDER__ 与 module.exports（两种加载方式都认）

   源站（2026-11-29 实测）：
     · CMS  http://cms.lyyytv.cn/api.php/app/  （纯 JSON，非 HTML）
        nav / index_video / video / video_detail / search 全通，UA 用 okhttp/4.12.0
        video 返回 page=1 limit=20 pagecount=25 total=488（分类分页是真实的）
        search 只做片名子串匹配、忽略 pg/limit，最多 20 条 → 本文件按「只有一页」处理
     · 播放地址三种形态：
        ① m3u8/mpd 直链            → 直接交给播放器
        ② 4K 云盘链（ym4kjx 下 mp4/mkv，站点本身 404）→ 解析接口换云盘直链
        ③ 网页线路（腾讯/爱奇艺/芒果/优酷/B站）      → 解析接口换 m3u8 临时链
     · 解析 http://fys.lyyytv.cn/api/index?appid=10001&videoUrl=<url>&parsesId=<pid>
        返回 {"code":200,"url":"https://baidu.con/<16位key><base64密文>"}
        解码：key = 密文串前 16 字符，IV 同 key，余下 base64 → AES-CBC → 明文 URL
        pid 1~4、19、20 固定 HTTP 500（不适配，一次熔断）
        pid 5~12、14、15、17、18 返回 200 但 code=0（解析失败）
        2026-11-29 实测可用：pid 13 = 网页线路，pid 16 = 4K 云盘链
        服务商换编号是常态 → 本文件不写死，内置 1~20 号 pid 池自发现 +
        成功/失败计分 + 熔断冷却（热 pid 优先），并记住上次成功的 pid。

   两处与原 Python 版不同的处理（都是为 iPhone / Apple TV 的播放体验）：
     ① 线路顺序：网页/HLS 线路排在前面，4K 云盘直链排后面，名字加「4K·」前缀。
        4K 那几条实际是 mkv 容器（站点文件名写 .mp4，实测 EBML 头），单集 6GB 上下，
        一进详情页就默认去拉它太重；默认先放能秒开的 m3u8，想看 4K 自己点。
     ② 搜索第 2 页直接回空（page=1/pagecount=1）。站点搜索忽略 pg，
        原 Python 也这么处理，否则 App 会无限下拉出同一批。

   已实测（2026-11-29，QuickJS + 真 HTTP，见 測試記錄 与 映匣_影探4K_结果.json）：
     home 41 分类 / 27 个带筛选；homeVod 246 条；分类第1/2页 20/20 条不重复、pagecount 25
     电影「欢迎来龙餐馆」7 条线路、剧集「风生水起」10 集、剧集「无声的回响」14 集
     播放：腾讯/爱奇艺/优酷线路 → m3u8 HTTP 200 + #EXTM3U（240KB 全量播放列表）
           4K·高码云/联通云线路 → 云盘直链 HTTP 206 + video/mp4（mkv 容器）
   ===================================================================== */
var YT_HOST = "http://cms.lyyytv.cn";
var YT_PARSE_API = "http://fys.lyyytv.cn/api/index?appid=10001&videoUrl=";
var YT_CMS_KEY = "wP5bvxoc3yv7FoBQENFZuAF0EUYr4LTy";   /* lvdou+ 解密用（站点公开常量，非个人密钥） */
var YT_UA = "okhttp/4.12.0";
var YT_TIMEOUT = 10000;          /* CMS 单次请求毫秒 */
var YT_PARSE_TIMEOUT = 5000;     /* 解析单源请求毫秒：坏源快速跳过 */
var YT_CMS_BUDGET = 16000;       /* CMS 整体预算毫秒 */
var YT_PARSE_BUDGET = 18000;     /* 解析整体预算毫秒 */
var YT_PID_MIN = 1;
var YT_PID_MAX = 20;
var YT_PAGE = 20;                /* 站点忽略其它 limit，固定 20 条/页 */

(function () {
"use strict";

var VERSION = "1.0.0";

/* baidu.con 前缀密文（对齐原 Python DEC_PREFIX） */
var DEC_PREFIX = "https://baidu.con/";
/* 网页线路临时 m3u8 很短命：实测 5s 内可播、60s 后「地址已失效」 */
var TTL_WEB = 5000;
/* 4K 云盘签名链：中等 TTL，用前探活 */
var TTL_K4 = 180000;
var TTL_STREAM = 10000;
var TTL_FALLBACK = 60000;
var HOME_TTL = 6 * 3600 * 1000;
var INDEX_TTL = 6 * 3600 * 1000;
var PID_COOLDOWN = 300000;       /* 熔断冷却 5 分钟 */
var PID_THRESHOLD = 2;           /* 累计失败 2 次熔断（HTTP 5xx 一次算 2） */
var CACHE_MAX = 400;

var FILTER_NAMES = [
  ["class", "类型"], ["area", "地区"], ["lang", "语言"], ["year", "年份"],
  ["letter", "字母"], ["by", "排序"], ["sort", "顺序"]
];

/* 上次实测可用的 pid：只作「先试谁」的顺序提示，失败仍会扫全池 */
var PID_HINTS = { web: [13, 7, 6, 5], "4k": [16, 9, 8, 6] };

var CFG = {
  host: YT_HOST,
  parseApi: YT_PARSE_API,
  pidMin: YT_PID_MIN,
  pidMax: YT_PID_MAX,
  timeout: YT_TIMEOUT
};

/* =====================================================================
   一、小工具
   ===================================================================== */
function S(v) { return v == null ? "" : String(v); }
function trim(v) { return S(v).replace(/^\s+|\s+$/g, ""); }
function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function isArray(v) { return Object.prototype.toString.call(v) === "[object Array]"; }
function isDict(v) { return v != null && typeof v === "object" && !isArray(v); }
function intOf(v, dft) {
  var n = parseInt(S(v).replace(/^\s+/, ""), 10);
  return isNaN(n) ? (dft || 0) : n;
}
function now() { return new Date().getTime(); }
/* 极短退避：不依赖 setTimeout，忙等 150~400ms（只在重试时用） */
function sleep(ms) {
  var end = now() + Math.max(0, intOf(ms, 0));
  while (now() < end) { /* busy wait */ }
}
function say() {
  if (typeof log !== "function") return;
  try { log.apply(null, arguments); } catch (e) { }
}
function jsonOf(text) {
  var t = trim(text);
  if (!t) return null;
  try {
    var v = JSON.parse(t);
    return isDict(v) ? v : null;
  } catch (e) { return null; }
}
function qs(params) {
  var out = [], k, v;
  for (k in params) {
    if (!hasOwn(params, k)) continue;
    v = params[k];
    if (v == null || v === "") continue;
    out.push(encodeURIComponent(k) + "=" + encodeURIComponent(S(v)));
  }
  return out.join("&");
}
function hostOf(u) {
  var m = /^https?:\/\/([^\/?#]+)/i.exec(S(u));
  return m ? m[1].split(":")[0].toLowerCase() : "";
}

/* =====================================================================
   二、AES（纯 JS：CBC + PKCS7，只做解密，够用且不挑引擎）
   ===================================================================== */
var AESD = (function () {
  var SBOX = new Array(256), ISBOX = new Array(256);

  function xtime(a) { return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff; }
  function gmul(a, b) {
    var p = 0;
    while (b) {
      if (b & 1) p ^= a;
      a = xtime(a);
      b >>= 1;
    }
    return p & 0xff;
  }
  (function buildTables() {
    var i, j, x, s, k;
    for (i = 0; i < 256; i++) {
      if (i === 0) x = 0;
      else { x = 1; for (j = 0; j < 254; j++) x = gmul(x, i); }
      s = x;
      for (k = 1; k < 5; k++) s ^= ((x << k) | (x >>> (8 - k))) & 0xff;
      SBOX[i] = (s ^ 0x63) & 0xff;
    }
    for (i = 0; i < 256; i++) ISBOX[SBOX[i]] = i;
  })();

  function subWord(w) {
    return ((SBOX[(w >>> 24) & 255] << 24) | (SBOX[(w >>> 16) & 255] << 16) |
      (SBOX[(w >>> 8) & 255] << 8) | SBOX[w & 255]) | 0;
  }
  function expand(key) {
    var Nk = key.length / 4, Nr = Nk + 6, w = [], i, t, rcon = 1;
    for (i = 0; i < Nk; i++) {
      w[i] = ((key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3]) | 0;
    }
    for (i = Nk; i < 4 * (Nr + 1); i++) {
      t = w[i - 1];
      if (i % Nk === 0) {
        t = subWord(((t << 8) | (t >>> 24)) | 0) ^ (rcon << 24);
        rcon = gmul(rcon, 2);
      } else if (Nk > 6 && i % Nk === 4) {
        t = subWord(t);
      }
      w[i] = (w[i - Nk] ^ t) | 0;
    }
    return { w: w, Nr: Nr };
  }
  function addRoundKey(s, w, round) {
    var i, word, shift;
    for (i = 0; i < 16; i++) {
      word = w[(round << 2) + (i >> 2)];
      shift = 24 - 8 * (i & 3);
      s[i] ^= (word >>> shift) & 255;
    }
  }
  /* 状态按列主序存放：s[r + 4c]（与 FIPS-197 输入顺序一致） */
  function invShiftRows(s) {
    var t = s.slice(0), c;
    for (c = 0; c < 4; c++) {
      s[4 * c] = t[4 * (c % 4)];
      s[4 * c + 1] = t[4 * ((c + 3) % 4) + 1];
      s[4 * c + 2] = t[4 * ((c + 2) % 4) + 2];
      s[4 * c + 3] = t[4 * ((c + 1) % 4) + 3];
    }
  }
  function invMixColumns(s) {
    var c, a0, a1, a2, a3;
    for (c = 0; c < 4; c++) {
      a0 = s[4 * c]; a1 = s[4 * c + 1]; a2 = s[4 * c + 2]; a3 = s[4 * c + 3];
      s[4 * c] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
      s[4 * c + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
      s[4 * c + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
      s[4 * c + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
    }
  }
  function decryptBlock(ks, input) {
    var s = input.slice(0), r, i;
    addRoundKey(s, ks.w, ks.Nr);
    for (r = ks.Nr - 1; r >= 1; r--) {
      invShiftRows(s);
      for (i = 0; i < 16; i++) s[i] = ISBOX[s[i]];
      addRoundKey(s, ks.w, r);
      invMixColumns(s);
    }
    invShiftRows(s);
    for (i = 0; i < 16; i++) s[i] = ISBOX[s[i]];
    addRoundKey(s, ks.w, 0);
    return s;
  }

  /* 明文按 PKCS7 去掉填充；返回字节数组 */
  function cbcDecrypt(bytes, keyBytes, ivBytes) {
    var ks, out = [], prev = ivBytes.slice(0), i, j, block, plain;
    if (!keyBytes.length || (keyBytes.length !== 16 && keyBytes.length !== 24 && keyBytes.length !== 32)) return [];
    if (!ivBytes.length) ivBytes = [];
    while (prev.length < 16) prev.push(0);
    prev = prev.slice(0, 16);
    ks = expand(keyBytes);
    for (i = 0; i + 15 < bytes.length; i += 16) {
      block = bytes.slice(i, i + 16);
      plain = decryptBlock(ks, block);
      for (j = 0; j < 16; j++) out.push((plain[j] ^ prev[j]) & 255);
      prev = block;
    }
    if (!out.length) return [];
    var pad = out[out.length - 1];
    if (pad > 0 && pad <= 16 && pad <= out.length) out = out.slice(0, out.length - pad);
    return out;
  }

  return { decrypt: cbcDecrypt, sbox: SBOX };
})();

var B64CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64ToBytes(text) {
  var s = S(text).replace(/[^A-Za-z0-9+\/=]/g, ""), out = [], i = 0, e1, e2, e3, e4, n1;
  function val(ch) { return ch === "=" ? -1 : B64CHARS.indexOf(ch); }
  while (i < s.length) {
    e1 = val(s.charAt(i++));
    e2 = val(s.charAt(i++));
    e3 = val(s.charAt(i++));
    e4 = val(s.charAt(i++));
    if (e1 < 0 || e2 < 0) break;
    n1 = (e1 << 2) | (e2 >> 4);
    out.push(n1 & 255);
    if (e3 >= 0) {
      out.push((((e2 & 15) << 4) | (e3 >> 2)) & 255);
      if (e4 >= 0) out.push((((e3 & 3) << 6) | e4) & 255);
    }
  }
  return out;
}
function utf8Of(bytes) {
  var out = "", i = 0, b, cp;
  while (i < bytes.length) {
    b = bytes[i++];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b >= 0xc0 && b < 0xe0) {
      cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f);
      out += String.fromCharCode(cp);
    } else if (b >= 0xe0 && b < 0xf0) {
      cp = ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      out += String.fromCharCode(cp);
    } else if (b >= 0xf0) {
      cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}
function b64DecodeText(text) { return utf8Of(b64ToBytes(text)); }
function keyBytesOf(text) {
  var s = S(text), out = [], i;
  for (i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 255);
  return out;
}
/* AES-CBC 解 base64 密文 → 明文串（拿不到明文就回空串） */
function aesOpen(b64, keyText, ivText) {
  try {
    var plain = AESD.decrypt(b64ToBytes(b64), keyBytesOf(keyText), keyBytesOf(ivText || keyText));
    if (!plain.length) return "";
    return utf8Of(plain);
  } catch (e) { return ""; }
}

/* =====================================================================
   三、加密地址（对齐 Python：lvdou+ / ldmax / baidu.con）
   ===================================================================== */
/* lvdou+：前 16 字符当 key、后 16 字符当 iv（CMS_KEY 共 32 字） */
function decryptLvdou(value) {
  var original = trim(value);
  if (original.indexOf("lvdou+") !== 0) return original;
  if (!YT_CMS_KEY) return original;
  var key = YT_CMS_KEY.slice(0, 16);
  var iv = YT_CMS_KEY.length >= 32 ? YT_CMS_KEY.slice(16, 32) : key;
  var plain = aesOpen(original.slice(6), key, iv);
  plain = trim(plain);
  if (plain.indexOf("http") === 0) return plain;
  return original;
}

function isHttpUrl(u) {
  return /^https?:\/\/[^\s\/]+\.[^\s]+/i.test(S(u));
}
var LDMAX_RE = /^https?:\/\/ldmax\.cooom\//i;
function decryptLdmax(value, depth) {
  depth = depth || 0;
  if (depth > 5) return "";
  var url = trim(value);
  var decoded = b64DecodeText(url);
  decoded = trim(decoded);
  if (decoded && /^https?:/i.test(decoded)) url = decoded;
  if (!LDMAX_RE.test(url)) return url;
  var path = url.replace(LDMAX_RE, "");
  if (path.length <= 16) return "";
  var key = path.slice(0, 16).split("").reverse().join("");
  var plain = trim(aesOpen(path.slice(16), key, key));
  if (!plain) return "";
  return LDMAX_RE.test(plain) ? decryptLdmax(plain, depth + 1) : plain;
}

/* https://baidu.con/<16位key><base64密文> → 明文 URL */
function openBaidu(candidate) {
  var rest = candidate.slice(DEC_PREFIX.length), key, plain;
  if (rest.length <= 16) return "";
  key = rest.slice(0, 16);
  plain = trim(aesOpen(rest.slice(16), key, key));
  return plain.indexOf("http") === 0 ? plain : "";
}

var MEDIA_RE = /\.(?:mp4|m3u8?|flv|avi|mkv|ts|mov|wmv|webm|m4v|mpd)$/i;
var STREAM_RE = /\.(?:m3u8?|mpd)$/i;

function pathOf(u) {
  return S(u).replace(/^https?:\/\/[^\/?#]+/i, "").split(/[?#]/)[0];
}
function isMediaUrl(u) { return isHttpUrl(u) && MEDIA_RE.test(pathOf(u)); }
function isStreamUrl(u) { return isHttpUrl(u) && STREAM_RE.test(pathOf(u)); }
function is4kHost(u) {
  return /(?:^|\.)(?:ym4kjx|hd4kjx|sd4kjx|mm4kjx|mv4kjx|vk4kjx)\.lyyytv\.cn$/i.test(hostOf(u));
}
function is4kSource(u) {
  if (!isHttpUrl(u)) return false;
  if (is4kHost(u)) return true;
  return isMediaUrl(u) && !isStreamUrl(u);
}

/* =====================================================================
   四、HTTP（运行时自带同步 req）
   ===================================================================== */
function net(url, headers, timeout) {
  var out = { code: 0, content: "", url: S(url), error: "" };
  var fn = (typeof req === "function") ? req : (typeof request === "function" ? request : null);
  if (!fn) { out.error = "当前运行环境没有 req()"; return out; }
  try {
    var answer = fn(S(url), {
      method: "GET",
      headers: headers || {},
      timeout: Math.max(2000, intOf(timeout, CFG.timeout))
    });
    if (answer && typeof answer.then === "function") {
      out.error = "req() 返回 Promise（需要同步 req）";
      return out;
    }
    if (typeof answer === "string") {
      out.code = 200;
      out.content = answer;
    } else if (answer && typeof answer === "object") {
      out.code = intOf(answer.code != null ? answer.code : answer.status, 0);
      var body = answer.content != null ? answer.content : (answer.body != null ? answer.body : "");
      if (typeof body !== "string") {
        try { body = JSON.stringify(body); } catch (e) { body = ""; }
      }
      out.content = S(body);
      if (answer.url) out.url = S(answer.url);
      if (answer.failed) out.error = S(answer.failed);
    }
    if (!out.code && !out.content && !out.error) out.error = "网络无应答";
  } catch (e) {
    out.error = S(e && e.message || e);
  }
  return out;
}

/* =====================================================================
   五、域名池（CMS / 解析接口各一组，记住能用的那个）
   ===================================================================== */
var HOSTS = { cms: [YT_HOST], parse: [YT_PARSE_API] };
var HOST_STATE = { cms: { good: "", score: {} }, parse: { good: "", score: {} } };

function hostList(kind) {
  var base = HOSTS[kind].slice(0);
  var out = [], i;
  if (HOST_STATE[kind].good && base.indexOf(HOST_STATE[kind].good) < 0) {
    out.push(HOST_STATE[kind].good);
  }
  for (i = 0; i < base.length; i++) {
    if (out.indexOf(base[i]) < 0) out.push(base[i]);
  }
  return out;
}
function hostOk(kind, url) {
  if (!url) return;
  HOST_STATE[kind].good = url;
  HOST_STATE[kind].score[url] = { ok: 1, fail: 0 };
  saveState();
}
function hostFail(kind, url) {
  var s = HOST_STATE[kind].score[url] || { ok: 0, fail: 0 };
  s.fail += 1;
  HOST_STATE[kind].score[url] = s;
  if (HOST_STATE[kind].good === url) HOST_STATE[kind].good = "";
}
function saveState() {
  try {
    storeSet("hosts", JSON.stringify({ cms: HOST_STATE.cms.good, parse: HOST_STATE.parse.good }));
  } catch (e) { }
}
function loadState() {
  var d = jsonOf(storeGet("hosts"));
  if (!d) return;
  if (S(d.cms)) HOST_STATE.cms.good = S(d.cms);
  if (S(d.parse)) HOST_STATE.parse.good = S(d.parse);
}

/* =====================================================================
   六、本地记忆（pid 健康度 / 上次成功的 pid）——拿不到 local 就只记内存
   ===================================================================== */
var MEM_STORE = {};
function storeGet(key) {
  try {
    if (typeof local !== "undefined" && local && typeof local.get === "function") {
      var v = local.get(key);
      if (v == null || v === "") { try { v = local.get("yingtan4k", key); } catch (e1) { v = null; } }
      if (v != null && S(v) !== "") return S(v);
    }
  } catch (e) { }
  return hasOwn(MEM_STORE, key) ? MEM_STORE[key] : "";
}
function storeSet(key, value) {
  MEM_STORE[key] = S(value);
  try {
    if (typeof local !== "undefined" && local && typeof local.set === "function") {
      try { local.set(key, S(value)); } catch (e1) { local.set("yingtan4k", key, S(value)); }
    }
  } catch (e) { }
}

var HEALTH = { web: {}, "4k": {} };
var HEALTH_LOADED = false;

function healthSlot(kind, pid) {
  var h = HEALTH[kind];
  if (!hasOwn(h, pid)) h[pid] = { ok: 0, fail: 0, openUntil: 0, lastOk: 0 };
  return h[pid];
}
function healthOk(kind, pid) {
  var s = healthSlot(kind, pid);
  s.ok += 1;
  s.fail = 0;
  s.openUntil = 0;
  s.lastOk = now();
}
function healthFail(kind, pid, weight) {
  var s = healthSlot(kind, pid);
  s.fail += Math.max(1, intOf(weight, 1));
  if (s.fail >= PID_THRESHOLD) s.openUntil = now() + PID_COOLDOWN;
}
function pidPool() {
  var lo = CFG.pidMin, hi = CFG.pidMax, out = [], i;
  lo = Math.max(1, Math.min(99, lo));
  hi = Math.max(1, Math.min(99, hi));
  if (hi < lo) { i = lo; lo = hi; hi = i; }
  for (i = lo; i <= hi; i++) out.push(i);
  return out;
}
function loadHealth(kind) {
  var raw = storeGet("health_" + kind), data = jsonOf(raw), k;
  if (!data) return;
  for (k in data) {
    if (!hasOwn(data, k)) continue;
    var pid = intOf(k, 0);
    if (!pid) continue;
    var s = healthSlot(kind, pid), v = data[k];
    if (!isDict(v)) continue;
    s.ok = Math.max(s.ok, intOf(v.ok, 0));
    s.fail = Math.max(s.fail, intOf(v.fail, 0));
  }
}
function saveHealth() {
  var kinds = ["web", "4k"], i, pid, out = {};
  for (i = 0; i < kinds.length; i++) {
    var h = HEALTH[kinds[i]], pack = {};
    for (pid in h) {
      if (!hasOwn(h, pid)) continue;
      pack[pid] = { ok: h[pid].ok, fail: h[pid].fail };
    }
    out[kinds[i]] = pack;
  }
  try { storeSet("health", JSON.stringify(out)); } catch (e) { }
}
function loadHealthAll() {
  if (HEALTH_LOADED) return;
  HEALTH_LOADED = true;
  var raw = storeGet("health"), data = jsonOf(raw), kinds = ["web", "4k"], i, pid, v;
  if (data) {
    for (i = 0; i < kinds.length; i++) {
      var pack = data[kinds[i]];
      if (!isDict(pack)) continue;
      for (pid in pack) {
        if (!hasOwn(pack, pid)) continue;
        v = pack[pid];
        if (!isDict(v)) continue;
        var p = intOf(pid, 0);
        if (!p) continue;
        var s = healthSlot(kinds[i], p);
        s.ok = Math.max(s.ok, intOf(v.ok, 0));
        s.fail = Math.max(s.fail, intOf(v.fail, 0));
      }
    }
  }
  loadHealth("web");
  loadHealth("4k");
  var pool = pidPool(), j;
  for (i = 0; i < kinds.length; i++) for (j = 0; j < pool.length; j++) healthSlot(kinds[i], pool[j]);
}

/* =====================================================================
   七、缓存（内存 TTL；4K 缓存用前探活）
   ===================================================================== */
var PLAY_CACHE = {};
var HOME_CACHE = { exp: 0, value: null };
var LOCAL_INDEX = { exp: 0, items: [] };

function cacheGet(key, kind) {
  var item = PLAY_CACHE[key];
  if (!item) return "";
  if (item.exp <= now() || !item.url) { delete PLAY_CACHE[key]; return ""; }
  if (kind === "4k" && item.kind === "4k" && !probeAlive(item.url)) {
    say("[影探4K] 4K 缓存直链已失效，作废缓存并重新换链");
    delete PLAY_CACHE[key];
    return "";
  }
  return item.url;
}
function cachePut(key, url, kind, ttl) {
  if (!key || !url) return;
  if (ttl == null) {
    ttl = kind === "4k" ? TTL_K4 : (kind === "stream" ? TTL_STREAM : (kind === "fallback" ? TTL_FALLBACK : TTL_WEB));
  }
  var keys = [], k;
  for (k in PLAY_CACHE) if (hasOwn(PLAY_CACHE, k)) keys.push(k);
  if (keys.length >= CACHE_MAX) {
    for (var i = 0; i < keys.length; i++) delete PLAY_CACHE[keys[i]];
  }
  PLAY_CACHE[key] = { exp: now() + ttl, url: url, kind: kind };
}
/* 探活：Range 只取 1 字节；403/404/405/410 或 200 + HTML 视为失效 */
function probeAlive(url) {
  if (!isHttpUrl(url)) return false;
  var r = net(url, {
    "User-Agent": YT_UA,
    "Accept-Encoding": "identity",
    "Range": "bytes=0-1"
  }, 3000);
  if (r.error) return true;                    /* 网络抖动不误杀好链 */
  if (!r.code) return true;
  if (r.code === 403 || r.code === 404 || r.code === 405 || r.code === 410) return false;
  var ct = "";
  if (typeof r === "object" && r.headers) ct = S(r.headers["content-type"] || r.headers["Content-Type"]).toLowerCase();
  if (r.code === 200 && ct && ct.indexOf("html") >= 0) return false;
  return true;
}

/* =====================================================================
   八、CMS 接口
   ===================================================================== */
function cms(path, params) {
  var query = qs(params || {}), bases = hostList("cms");
  var deadline = now() + YT_CMS_BUDGET, last = "", i, attempt, base, r, data;
  for (i = 0; i < bases.length; i++) {
    base = S(bases[i]).replace(/\/+$/, "");
    if (!base) continue;
    if (deadline - now() < 1500) { last = last || "预算用尽"; break; }
    for (attempt = 0; attempt < 3; attempt++) {
      if (attempt) sleep(220 * attempt);
      r = net(base + "/api.php/app/" + path + "?" + query,
        { "User-Agent": YT_UA }, Math.min(CFG.timeout, Math.max(2000, deadline - now())));
      if (r.error) { last = base + " 请求失败：" + r.error; continue; }
      if (r.code >= 500) { last = base + " HTTP " + r.code; continue; }
      data = jsonOf(r.content);
      if (!data) { last = base + " HTTP " + r.code + " 空响应"; continue; }
      hostOk("cms", base);
      if (data.code != null) {
        var code = intOf(data.code, -1);
        if (code !== 1 && code !== 200) {
          throw new Error("影探4K：CMS 请求失败（code=" + data.code + (data.msg ? " " + data.msg : "") + "）");
        }
      }
      return data;
    }
    hostFail("cms", base);
  }
  throw new Error("影探4K：CMS 域名全部不可用（" + last + "）");
}

/* =====================================================================
   九、解析接口（pid 池自发现 + 健康度 + 熔断 + 总预算）
   ===================================================================== */
function parseApiList() {
  var list = hostList("parse"), out = [], i, u;
  for (i = 0; i < list.length; i++) {
    u = trim(list[i]);
    if (!u) continue;
    if (!/^https?:\/\//i.test(u)) u = "http://" + u;
    if (u.indexOf("videoUrl=") < 0) u = u.replace(/\/+$/, "") + "/api/index?appid=10001&videoUrl=";
    out.push(u);
  }
  return out;
}

/* 解析响应 → 明文地址。兼容 {"code":200/202,"url":...}、{"data":{"url":...}}、裸密文 */
function findUrl(obj, depth) {
  if (!isDict(obj) || (depth || 0) > 4) return "";
  var keys = ["url", "playUrl", "link"], i, v;
  for (i = 0; i < keys.length; i++) {
    v = obj[keys[i]];
    if (v) return S(v);
  }
  return findUrl(obj.data, (depth || 0) + 1);
}
function resolveParse(body) {
  var text = trim(body);
  if (!text) return "";
  var candidate = text, parsed, found;
  if (text.charAt(0) === "{") {
    parsed = jsonOf(text);
    if (parsed) {
      found = findUrl(parsed, 0);
      if (found) candidate = found;
    }
  }
  candidate = trim(candidate.replace(/^["']+|["']+$/g, ""));
  if (!candidate) return "";
  if (candidate.indexOf(DEC_PREFIX) === 0) return openBaidu(candidate);
  return candidate;
}

/* 单源单请求：返回 { url, reason, responded }（responded=域名有应答） */
function parseOne(raw, pid, api) {
  var target = api + encodeURIComponent(raw) + "&parsesId=" + pid;
  var r = net(target, { "User-Agent": YT_UA, "Accept-Encoding": "identity" }, YT_PARSE_TIMEOUT);
  if (r.error) {
    /* 网络抖动（不是站点明确拒绝）再试一次，避免一次抖动就把整条线路判死 */
    sleep(200);
    r = net(target, { "User-Agent": YT_UA, "Accept-Encoding": "identity" }, YT_PARSE_TIMEOUT);
  }
  if (r.error) return { url: "", reason: S(r.error).slice(0, 60), responded: false };
  if (!r.code) return { url: "", reason: "无应答", responded: false };
  if (r.code !== 200) return { url: "", reason: "HTTP " + r.code, responded: true };
  var body = trim(r.content);
  if (!body) return { url: "", reason: "空响应", responded: true };
  var url = "";
  try { url = resolveParse(body); } catch (e) { url = ""; }
  if (url && url.indexOf("http") === 0) return { url: url, reason: "", responded: true };
  return { url: "", reason: "响应无效(" + body.slice(0, 46).replace(/\s+/g, " ") + ")", responded: true };
}

function pidOrder(kind, health, pool) {
  var hints = PID_HINTS[kind] || [], out = [], seen = {}, i, pid, rest = [];
  for (i = 0; i < hints.length; i++) {
    pid = hints[i];
    if (!hasOwn(health, pid) || seen[pid]) continue;
    if (health[pid].openUntil > now()) continue;
    seen[pid] = 1;
    out.push(pid);
  }
  for (i = 0; i < pool.length; i++) {
    pid = pool[i];
    if (seen[pid] || !hasOwn(health, pid)) continue;
    if (health[pid].openUntil > now()) continue;
    rest.push(pid);
  }
  rest.sort(function (a, b) {
    var sa = health[a], sb = health[b];
    if (sb.ok !== sa.ok) return sb.ok - sa.ok;
    if (sa.fail !== sb.fail) return sa.fail - sb.fail;
    return a - b;
  });
  return out.concat(rest);
}
function coolingPids(kind, health, pool) {
  var out = [], i, pid;
  for (i = 0; i < pool.length; i++) {
    pid = pool[i];
    if (hasOwn(health, pid) && health[pid].openUntil > now()) out.push(pid);
  }
  out.sort(function (a, b) { return health[a].openUntil - health[b].openUntil; });
  return out;
}

/* 级联解析：解析域名池 × pid 池，命中即记账并返回 {url, reasons} */
function resolveCascade(raw, kind) {
  var health = HEALTH[kind === "4k" ? "4k" : "web"];
  var pool = pidPool(), reasons = [], tried = {}, deadline = now() + YT_PARSE_BUDGET;
  var apis = parseApiList(), ai, i, api, tag, order, res, apiAlive, pid;

  for (i = 0; i < pool.length; i++) healthSlot(kind === "4k" ? "4k" : "web", pool[i]);

  function attempt(pid, api, tag) {
    var r = parseOne(raw, pid, api);
    if (r.responded) apiAlive = true;
    if (r.url) { healthOk(kind === "4k" ? "4k" : "web", pid); return r.url; }
    var weight = /^HTTP [45]/.test(r.reason) ? 2 : 1;
    healthFail(kind === "4k" ? "4k" : "web", pid, weight);
    reasons.push(tag + "pid" + pid + ":" + r.reason);
    return "";
  }

  for (ai = 0; ai < apis.length; ai++) {
    if (now() > deadline) { reasons.push("预算用尽，剩余 " + (apis.length - ai) + " 个接口域名未试"); break; }
    api = apis[ai];
    tag = apis.length > 1 ? "[" + hostOf(api) + "]" : "";
    apiAlive = false;
    tried = {};
    order = pidOrder(kind === "4k" ? "4k" : "web", HEALTH[kind === "4k" ? "4k" : "web"], pool);
    for (i = 0; i < order.length; i++) {
      if (now() > deadline) { reasons.push(tag + "预算用尽，pid 扫描中断"); break; }
      pid = order[i];
      tried[pid] = 1;
      res = attempt(pid, api, tag);
      if (res) { hostOk("parse", api); saveHealth(); return { url: res, reasons: reasons }; }
    }
    var cool = coolingPids(kind === "4k" ? "4k" : "web", HEALTH[kind === "4k" ? "4k" : "web"], pool);
    for (i = 0; i < cool.length; i++) {
      if (now() > deadline) { reasons.push(tag + "预算用尽，熔断源未复测"); break; }
      pid = cool[i];
      if (tried[pid]) continue;
      tried[pid] = 1;
      res = attempt(pid, api, tag);
      if (res) { hostOk("parse", api); saveHealth(); return { url: res, reasons: reasons }; }
    }
    saveHealth();
    if (apiAlive) { hostOk("parse", api); break; }   /* 域名活着，换域名也没用 */
    hostFail("parse", api);
  }
  return { url: "", reasons: reasons };
}

/* =====================================================================
   十、列表 / 详情 / 搜索
   ===================================================================== */
function normItem(item) {
  if (!isDict(item) || item.vod_id == null) return null;
  var vod = {
    vod_id: S(item.vod_id),
    vod_name: trim(item.vod_name),
    vod_pic: S(item.vod_pic)
  };
  if (item.vod_remarks) vod.vod_remarks = trim(item.vod_remarks);
  if (item.vod_year) vod.vod_year = S(item.vod_year);
  if (item.vod_score) vod.vod_score = S(item.vod_score);
  var typeName = trim(item.vod_class || item.type_name || "");
  if (typeName) vod.type_name = typeName;
  return vod.vod_name ? vod : null;
}
function normList(items) {
  var out = [], seen = {}, i, vod, id;
  for (i = 0; i < (items || []).length; i++) {
    vod = normItem(items[i]);
    if (!vod) continue;
    id = vod.vod_id;
    if (seen[id]) continue;
    seen[id] = 1;
    out.push(vod);
  }
  return out;
}
function pageResult(list, page, pagecount, limit, total) {
  var lst = list || [];
  return {
    page: page,
    pagecount: pagecount,
    limit: limit == null ? lst.length : limit,
    total: total == null ? lst.length : total,
    list: lst
  };
}

function home() {
  if (HOME_CACHE.value && HOME_CACHE.exp > now()) return HOME_CACHE.value;
  var data = cms("nav", { token: "" }), list = data.list || [];
  var classes = [], filters = {}, seen = {}, i, j, item, tid, name, ext, groups, values, key, label, str;
  for (i = 0; i < list.length; i++) {
    item = list[i];
    if (!isDict(item) || item.type_id == null) continue;
    tid = S(item.type_id);
    name = trim(item.type_name);
    if (!tid || seen[tid] || !name) continue;
    seen[tid] = 1;
    /* 「②」「③」这类纯符号分类名，显示成「分类53」，不污染筛选栏 */
    if (!/[A-Za-z0-9\u4e00-\u9fff]/.test(name)) name = "分类" + tid;
    classes.push({ type_id: tid, type_name: name });
    ext = isDict(item.type_extend) ? item.type_extend : {};
    groups = [];
    for (j = 0; j < FILTER_NAMES.length; j++) {
      key = FILTER_NAMES[j][0];
      label = FILTER_NAMES[j][1];
      str = trim(ext[key]);
      values = [];
      if (str) {
        var parts = str.split(","), p;
        for (p = 0; p < parts.length; p++) {
          var v = trim(parts[p]);
          if (v && values.indexOf(v) < 0) values.push(v);
        }
      }
      if (!values.length) continue;
      var options = [{ n: "全部", v: "" }], q;
      for (q = 0; q < values.length; q++) options.push({ n: values[q], v: values[q] });
      groups.push({ key: key, name: label, init: "", value: options });
    }
    if (groups.length) filters[tid] = groups;
  }
  var result = { class: classes, filters: filters };
  if (classes.length) { HOME_CACHE.value = result; HOME_CACHE.exp = now() + HOME_TTL; }
  return result;
}

function homeVod() {
  var data = cms("index_video", { token: "" }), blocks = data.list || [];
  var all = [], i, vlist, k;
  for (i = 0; i < blocks.length; i++) {
    if (!isDict(blocks[i])) continue;
    vlist = blocks[i].vlist || [];
    for (k = 0; k < vlist.length; k++) all.push(vlist[k]);
  }
  return { list: normList(all) };
}

function category(tid, pg, extend) {
  var page = Math.max(1, intOf(pg, 1)), id = trim(tid);
  if (!id) return pageResult([], page, page, 0, 0);
  extend = isDict(extend) ? extend : {};
  var params = { tid: id, pg: String(page), limit: String(YT_PAGE) }, i, key, value;
  for (i = 0; i < FILTER_NAMES.length; i++) {
    key = FILTER_NAMES[i][0];
    value = trim(extend[key]);
    if (value && value !== "all") params[key] = value;
  }
  var data = cms("video", params), list = normList(data.list || []);
  /* 分页：接口给 pagecount 就用；没给也绝不「凭空造」下一页（旧版病根） */
  var rawCount = intOf(data.pagecount, 0);
  var rawLimit = intOf(data.limit, 0);
  var limit = rawLimit > 0 ? rawLimit : YT_PAGE;
  var pagecount = rawCount > 0 ? rawCount : page;
  var total = data.total != null ? intOf(data.total, 0) : (page - 1) * limit + list.length;
  return pageResult(list, page, pagecount, limit, total);
}

/* 选集串：集名$地址#集名$地址（lvdou+ 就地解密） */
function playlist(value) {
  var text = trim(value), parts = [], entries, i, sep, name, addr;
  if (!text) return "";
  entries = text.split("#");
  for (i = 0; i < entries.length; i++) {
    sep = entries[i].indexOf("$");
    if (sep <= 0) continue;
    name = trim(entries[i].slice(0, sep)).replace(/[.。·]+$/, "");
    addr = trim(entries[i].slice(sep + 1));
    if (!addr || addr === "none") continue;
    if (!name) name = "第" + (parts.length + 1) + "集";
    parts.push(name + "$" + decryptLvdou(addr));
  }
  return parts.join("#");
}

function detail(ids) {
  var list = isArray(ids) ? ids : [ids], out = [], i, vid, data, vod, players, sources, names, k, src, index;
  for (i = 0; i < list.length; i++) {
    vid = trim(list[i]);
    if (!vid) continue;
    var resp = cms("video_detail", { id: vid, token: "" });
    data = resp.data;
    if (!isDict(data) || !data.vod_name) continue;

    var froms = [], urls = [];
    players = data.vod_url_with_player;
    if (isArray(players) && players.length) {
      for (k = 0; k < players.length; k++) {
        src = players[k];
        if (!isDict(src)) continue;
        froms.push(trim(src.name || src.code) || ("线路" + (k + 1)));
        urls.push(playlist(src.url));
      }
    } else {
      names = S(data.vod_play_from).split("$$$");
      var rawUrls = S(data.vod_play_url).split("$$$");
      for (k = 0; k < rawUrls.length; k++) {
        froms.push(trim(names[k]) || ("线路" + (k + 1)));
        urls.push(playlist(rawUrls[k]));
      }
    }

    /* 分两类：网页/HLS 线路（iPhone 默认能播）与 4K 云盘直链（mp4/mkv 大文件）。
       直链放后面并在名称前标 4K，避免一进详情页就默认去拉 6GB 的 mkv。 */
    var playLines = [], k4Lines = [];
    for (k = 0; k < froms.length; k++) {
      if (!urls[k]) continue;
      var firstAddr = trim(urls[k].split("#")[0]);
      firstAddr = firstAddr.slice(firstAddr.indexOf("$") + 1);
      var isK4 = is4kSource(decryptLvdou(firstAddr));
      var lineName = S(froms[k]).replace(/[$#]/g, " ");
      if (isK4) k4Lines.push({ name: "4K·" + (lineName || ("线路" + (k + 1))), url: urls[k] });
      else playLines.push({ name: lineName || ("线路" + (k + 1)), url: urls[k] });
    }
    var lines = playLines.concat(k4Lines);
    if (!lines.length) continue;

    vod = {
      vod_id: S(data.vod_id || vid),
      vod_name: trim(data.vod_name) || ("影探 " + vid),
      vod_pic: S(data.vod_pic),
      vod_content: trim(data.vod_content || data.vod_blurb || "").slice(0, 1200),
      vod_remarks: trim(data.vod_remarks || ""),
      vod_year: S(data.vod_year || ""),
      vod_area: trim(data.vod_area || ""),
      vod_actor: trim(data.vod_actor || ""),
      vod_director: trim(data.vod_director || ""),
      vod_score: S(data.vod_score || ""),
      type_name: trim(data.vod_class || "")
    };
    var fromArr = [], urlArr = [];
    for (index = 0; index < lines.length; index++) {
      fromArr.push(lines[index].name);
      urlArr.push(lines[index].url);
    }
    vod.vod_play_from = fromArr.join("$$$");
    vod.vod_play_url = urlArr.join("$$$");
    if (!vod.vod_remarks) {
      var eps = urlArr[0] ? urlArr[0].split("#").length : 0;
      if (eps > 1) vod.vod_remarks = "全" + eps + "集";
    }
    out.push(vod);
  }
  return { list: out };
}

/* 关键词归一化：全角转半角 → 小写 → 去空白与标点 */
var PUNCT_RE = /[\s\u3000·・:：,，、。．.！!？?（）()【】\[\]{}<>《》"'~～—_\-/|]+/g;
function normKey(value) {
  var s = trim(value), out = "", i, ch, code;
  if (!s) return "";
  for (i = 0; i < s.length; i++) {
    ch = s.charAt(i);
    code = s.charCodeAt(i);
    if (code === 0x3000) out += " ";
    else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0);
    else out += ch;
  }
  return out.toLowerCase().replace(PUNCT_RE, "");
}
function normName(item) { return normKey(item && item.vod_name); }
function dedupe(items) {
  var out = [], seen = {}, i, vid;
  for (i = 0; i < items.length; i++) {
    vid = items[i] && S(items[i].vod_id);
    if (!vid || seen[vid]) continue;
    seen[vid] = 1;
    out.push(items[i]);
  }
  return out;
}
function rankItems(items, norm) {
  function score(item) {
    var name = normName(item);
    if (name === norm) return 0;
    if (name.indexOf(norm) === 0) return 1;
    if (norm && name.indexOf(norm) >= 0) return 2;
    return 3;
  }
  try {
    return items.slice(0).sort(function (a, b) { return score(a) - score(b); });
  } catch (e) { return items; }
}
function searchItems(wd) {
  if (!wd) return [];
  var data = cms("search", { text: wd, pg: "1" }), list = data.list || [], out = [], i, item;
  for (i = 0; i < list.length; i++) {
    item = normItem(list[i]);
    if (item) out.push(item);
  }
  return out;
}
/* 本地片名索引：首页推荐 + 前 8 个分类首页（6 小时缓存，只在接口搜不到时用） */
function localIndex() {
  if (LOCAL_INDEX.exp > now() && LOCAL_INDEX.items.length) return LOCAL_INDEX.items;
  var items = [], i, classes, data;
  try {
    var hv = homeVod();
    for (i = 0; i < (hv.list || []).length; i++) items.push(hv.list[i]);
  } catch (e) { }
  try {
    classes = home().class || [];
    for (i = 0; i < classes.length && i < 8; i++) {
      try {
        data = cms("video", { tid: S(classes[i].type_id), pg: "1", limit: String(YT_PAGE) });
        var sub = normList(data.list || []), k;
        for (k = 0; k < sub.length; k++) items.push(sub[k]);
      } catch (e2) { }
    }
  } catch (e3) { }
  var cleaned = dedupe(items);
  if (cleaned.length) { LOCAL_INDEX.items = cleaned; LOCAL_INDEX.exp = now() + INDEX_TTL; }
  return cleaned;
}

function search(key, quick, pg) {
  var wd = trim(key), page = Math.max(1, intOf(pg, 1));
  if (!wd) return pageResult([], 1, 1, 0, 0);
  /* 站点搜索只返回一页（实测忽略 pg/limit），第 2 页直接给空，避免无限下拉重复 */
  if (page > 1) return pageResult([], 1, 1, 0, 0);

  var items = [], norm = normKey(wd);
  try { items = searchItems(wd); }
  catch (e) { say("[影探4K] CMS 搜索异常，转本地索引（" + S(e && e.message || e).slice(0, 60) + "）"); }

  if (!items.length && norm && norm !== wd.toLowerCase()) {
    try { items = searchItems(norm); } catch (e1) { items = []; }
  }
  if (!items.length && norm.length > 2) {
    /* 接口只匹配片名前半段时：短前缀再搜一次，再按完整词过滤 */
    var prefix = norm.slice(0, Math.max(2, Math.floor(norm.length / 2)));
    var wide = [];
    try { wide = searchItems(prefix); } catch (e2) { wide = []; }
    var keep = [], i;
    for (i = 0; i < wide.length; i++) if (normName(wide[i]).indexOf(norm) >= 0) keep.push(wide[i]);
    items = keep;
  }
  if (!items.length && norm && !quick) {
    try {
      var idx = localIndex(), out = [], j;
      for (j = 0; j < idx.length; j++) if (normName(idx[j]).indexOf(norm) >= 0) out.push(idx[j]);
      items = out;
    } catch (e3) { items = []; }
  }
  items = rankItems(dedupe(items), norm);
  return pageResult(items, 1, 1, items.length, items.length);
}

/* =====================================================================
   十一、播放地址解析
   ===================================================================== */
function play(flag, id) {
  var original = trim(id), sep, tail;
  if (original.indexOf("$") >= 0) {
    sep = original.indexOf("$");
    tail = trim(original.slice(sep + 1));
    if (sep > 0 && tail.indexOf("http") === 0) original = tail;
    else if (sep > 0 && tail.indexOf("lvdou+") === 0) original = tail;
  }
  original = decryptLvdou(original);
  if (!original) return { parse: 0, url: "", header: { "User-Agent": YT_UA } };

  if (LDMAX_RE.test(original)) {
    var opened = decryptLdmax(original);
    if (opened) original = opened;
  }

  var header = { "User-Agent": YT_UA, "Accept-Encoding": "identity" };
  var kind = is4kSource(original) ? "4k" : (isStreamUrl(original) ? "stream" : "web");

  var cached = cacheGet(original, kind);
  if (cached) return { parse: 0, url: cached, header: header };

  if (kind === "stream") {
    cachePut(original, original, "stream");
    return { parse: 0, url: original, header: header };
  }

  var got = resolveCascade(original, kind);
  if (got.url) {
    cachePut(original, got.url, kind);
    if (got.reasons.length) say("[影探4K] " + kind + " 线路解析成功，跳过 " + got.reasons.length + " 个失败源");
    return { parse: 0, url: got.url, header: header };
  }

  /* 4K/直链全败：退回原直链（原件可能刚好能直连）；网页页地址不能当视频播 */
  if (isMediaUrl(original)) {
    say("[影探4K] " + kind + " 换链全败，回退原直链：" + got.reasons.slice(-3).join("; "));
    cachePut(original, original, "fallback");
    return { parse: 0, url: original, header: header };
  }

  var summary = got.reasons.slice(0, 8).join("; ");
  if (got.reasons.length > 8) summary += " ...共" + got.reasons.length + "源";
  throw new Error("影探4K：" + kind + " 线路全部解析源不可用" + (summary ? " → " + summary : ""));
}

/* =====================================================================
   十二、init / 配置（extend 可填 JSON 或直接填 CMS 域名）
   ===================================================================== */
function applyExtend(raw) {
  var text = trim(raw), cfg = null, key, list, i;
  if (!text) return;
  if (text.charAt(0) === "{") cfg = jsonOf(text);
  else if (text.indexOf("://") >= 0 || /^(cms|fys|api|www|m)\./i.test(text)) cfg = { cms_domains: [text] };
  if (!cfg) return;
  if (trim(cfg.cms_host)) { CFG.host = trim(cfg.cms_host).replace(/\/+$/, ""); HOSTS.cms = [CFG.host]; }
  if (trim(cfg.cms_domain)) { CFG.host = trim(cfg.cms_domain).replace(/\/+$/, ""); HOSTS.cms = [CFG.host]; }
  if (trim(cfg.parse_api)) {
    CFG.parseApi = trim(cfg.parse_api);
    HOSTS.parse = [CFG.parseApi];
  }
  if (cfg.pid_min != null) CFG.pidMin = Math.max(1, Math.min(99, intOf(cfg.pid_min, YT_PID_MIN)));
  if (cfg.pid_max != null) CFG.pidMax = Math.max(1, Math.min(99, intOf(cfg.pid_max, YT_PID_MAX)));
  if (cfg.timeout) CFG.timeout = Math.max(2000, Math.min(30000, intOf(cfg.timeout, YT_TIMEOUT)));

  list = isArray(cfg.cms_domains) ? cfg.cms_domains : [];
  for (i = 0; i < list.length; i++) {
    var u = trim(list[i]);
    if (!u) continue;
    if (!/^https?:\/\//i.test(u)) u = "http://" + u;
    u = u.replace(/\/+$/, "");
    if (HOSTS.cms.indexOf(u) < 0) HOSTS.cms.push(u);
  }
  list = isArray(cfg.parse_apis) ? cfg.parse_apis : [];
  for (i = 0; i < list.length; i++) {
    var p = trim(list[i]);
    if (!p) continue;
    if (!/^https?:\/\//i.test(p)) p = "http://" + p;
    if (p.indexOf("videoUrl=") < 0) p = p.replace(/\/+$/, "") + "/api/index?appid=10001&videoUrl=";
    if (HOSTS.parse.indexOf(p) < 0) HOSTS.parse.push(p);
  }
}

function init(ext) {
  var raw = "";
  if (typeof ext === "string") raw = ext;
  else if (isDict(ext)) { try { raw = JSON.stringify(ext); } catch (e) { raw = ""; } }
  if (raw) applyExtend(raw);
  loadState();
  loadHealthAll();
  say("[影探4K] v" + VERSION + " 启动 · CMS=" + CFG.host + " · 解析=" + CFG.parseApi + " · pid " + CFG.pidMin + "~" + CFG.pidMax);
  return true;
}

/* =====================================================================
   十三、导出（映匣 __JS_SPIDER__ ＋ 标准 CommonJS module.exports）
   ===================================================================== */
var SPIDER = {
  init: init,
  home: function (filter) { return home(); },
  homeVod: homeVod,
  category: function (tid, pg, filter, extend) { return category(tid, pg, extend); },
  detail: detail,
  search: function (wd, quick, pg) { return search(wd, quick, pg); },
  play: play,
  isVideoFormat: function (url) { return isMediaUrl(url); },
  manualVideoCheck: function () { return false; },
  __aesOpen: function (cipher) { return openBaidu(S(cipher)); },   /* 调试用：自检 AES 解密 */
  __version: VERSION
};

var GLOBAL_OBJ = null;
if (typeof globalThis !== "undefined") GLOBAL_OBJ = globalThis;
else if (typeof self !== "undefined") GLOBAL_OBJ = self;
else if (typeof global !== "undefined") GLOBAL_OBJ = global;
else if (typeof window !== "undefined") GLOBAL_OBJ = window;
if (!GLOBAL_OBJ) { try { GLOBAL_OBJ = Function("return this")(); } catch (e) { GLOBAL_OBJ = null; } }
if (GLOBAL_OBJ) GLOBAL_OBJ.__JS_SPIDER__ = SPIDER;
if (typeof module !== "undefined" && module && module.exports) module.exports = SPIDER;
})();

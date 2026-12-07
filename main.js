const { app, BrowserWindow, ipcMain, shell, dialog, session, safeStorage } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');

const BASE = 'https://openstd.samr.gov.cn';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

async function fetchHtml(url, referer) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': referer || (BASE + '/bzgk/std/gbMainQuery'),
    },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error('请求失败 HTTP ' + res.status);
  return await res.text();
}

async function postForm(url, data, referer) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'Accept': 'application/json, text/javascript, */*; q=0.01',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      'Referer': referer || url,
    },
    body: new URLSearchParams(data).toString(),
  });
  if (!res.ok) throw new Error('请求失败 HTTP ' + res.status);
  return JSON.parse(await res.text());
}

function strip(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#\d+;/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function fmtDate(ms) {
  if (!ms) return '';
  const d = new Date(Number(ms));
  if (isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

/* ---------------- 国家标准（全文公开系统） ---------------- */

function parseSearch(html) {
  const results = [];
  const rowRe = /<tr>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = rowRe.exec(html)) !== null) {
    const row = m[1];
    if (row.indexOf('showInfo(') === -1) continue;
    const hc = row.match(/showInfo\('([A-F0-9]+)'\)/);
    if (!hc) continue;
    const hcno = hc[1];
    const cells = [];
    const cellRe = /<td[^>]*>([\s\S]*?)<\/td>/g;
    let c;
    while ((c = cellRe.exec(row)) !== null) cells.push(c[1]);
    results.push({
      hcno,
      standard_no: strip(cells[1]),
      caibiao: strip(cells[3]) === '采',
      cn_name: strip(cells[4]),
      type: strip(cells[5]),
      status: strip(cells[6]),
      circulation_date: strip(cells[7]).slice(0, 10),
      implement_date: strip(cells[8]).slice(0, 10),
    });
  }

  let total = 0;
  let pages = 0;
  const t = html.match(/条,共<\/a>&nbsp;(\d+)&nbsp;/);
  if (t) total = parseInt(t[1], 10);
  const pg = html.match(/red;">(\d+)<\/a>&nbsp;\/&nbsp;(\d+)/);
  if (pg) pages = parseInt(pg[2], 10);

  return { total, pages, results };
}

function parseDetail(html, hcno) {
  const get = (re) => {
    const m = html.match(re);
    return m ? strip(m[1]) : '';
  };

  const standard_no = get(/标准号：\s*([^<]+?)<\/h1>/);
  const cn_name = get(/中文标准名称：\s*<b>([\s\S]*?)<\/b>/);
  const en_name = get(/英文标准名称：\s*([^<]+)/);
  const status = get(/标准状态：[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/);
  const hasPreview = html.indexOf('showGb') !== -1 && html.indexOf('ck_btn') !== -1;
  const hasDownload = html.indexOf('xz_btn') !== -1;

  const fields = {};
  const pairRe = /<div[^>]*class="[^"]*title[^"]*"[^>]*>\s*([\s\S]*?)\s*<\/div>\s*<div[^>]*class="[^"]*content[^"]*"[^>]*>\s*([\s\S]*?)\s*<\/div>/g;
  let m;
  while ((m = pairRe.exec(html)) !== null) {
    const key = strip(m[1]);
    if (key) fields[key] = strip(m[2]);
  }

  return { hcno, standard_no, cn_name, en_name, status, hasPreview, hasDownload, fields };
}

/* ---------------- 行业 / 地方标准（备案平台） ---------------- */

const PLATFORM = {
  hb: { site: 'https://hbba.sacinfo.org.cn', label: '行业标准' },
  db: { site: 'https://dbba.sacinfo.org.cn', label: '地方标准' },
};

/* ---------------- 团体标准（全国团体标准信息平台） ---------------- */

const TTBZ = { site: 'https://www.ttbz.org.cn', host: 'https://www.ttbz.org.cn/standard.html' };

let tbWin = null;
let tbReady = null;

// 该站点有 WAF 校验，需在真实浏览器会话中发起接口请求
function getTbWindow() {
  if (tbWin && !tbWin.isDestroyed()) return tbWin;
  tbWin = new BrowserWindow({
    width: 1200,
    height: 900,
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
  });
  tbWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  tbWin.on('closed', () => {
    tbWin = null;
    tbReady = null;
  });
  tbReady = tbWin
    .loadURL(TTBZ.host)
    .then(() => new Promise((r) => setTimeout(r, 2500)))
    .catch(() => {});
  return tbWin;
}

async function tbPost(apiPath, params) {
  const win = getTbWindow();
  await tbReady;
  const body = new URLSearchParams(params).toString();
  const js = `(async () => {
    const res = await fetch(${JSON.stringify(apiPath)}, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: ${JSON.stringify(body)},
      credentials: 'include'
    });
    return await res.text();
  })()`;

  // 站点有 WAF 校验，首次访问可能返回验证页而非 JSON，这里自动等待并重试
  let lastText = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const text = await win.webContents.executeJavaScript(js);
    lastText = text;
    try {
      return JSON.parse(text);
    } catch (err) {
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      if (attempt === 1) {
        tbReady = tbWin
          .loadURL(TTBZ.host)
          .then(() => new Promise((r) => setTimeout(r, 3000)))
          .catch(() => {});
        await tbReady;
      }
    }
  }
  if (lastText && lastText.indexOf('<!DOCTYPE') === 0) {
    throw new Error('团体标准平台校验未通过，请稍后重试');
  }
  throw new Error('团体标准平台响应异常，请稍后重试');
}

/* ---------------- 企业标准（企业标准信息公共服务平台） ---------------- */

const QYBZ = { site: 'https://www.qybz.org.cn' };

function parseQbHome(html, keyword) {
  const rows = [];
  const start = html.indexOf('id="categoryTb"');
  if (start === -1) return { total: 0, pages: 1, results: [] };
  const seg = html.slice(start, start + 30000);
  const trRe = /<tr>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = trRe.exec(seg)) !== null) {
    const row = m[1];
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => strip(c[1]));
    const id = (row.match(/toDetail\('([^']+)'\)/) || [])[1];
    if (!id || cells.length < 5) continue;
    const raw = cells[2] || '';
    let standard_no = raw;
    let cn_name = '';
    const mm = raw.match(/^(.+?)《(.+)》\s*$/);
    if (mm) {
      standard_no = mm[1].trim();
      cn_name = mm[2].trim();
    }
    rows.push({
      id,
      standard_no,
      cn_name,
      enterprise: cells[1] || '',
      status: cells[4] || '',
      circulation_date: (cells[3] || '').slice(0, 10),
      implement_date: '',
    });
  }

  const kw = String(keyword || '').trim();
  const filtered = kw
    ? rows.filter((r) => (r.cn_name + r.standard_no + r.enterprise).indexOf(kw) !== -1)
    : rows;

  return { total: filtered.length, pages: 1, results: filtered };
}

function parseQbDetail(html) {
  const fields = {};
  const re = /<td[^>]*class="[^"]*td-label[^"]*"[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const k = strip(m[1]);
    const v = strip(m[2]);
    if (k && !fields[k]) fields[k] = v;
  }
  const declare = html.match(/<p class="card-text"[^>]*>([\s\S]*?)<\/p>/);
  if (declare) fields['自我声明内容'] = strip(declare[1]);
  return fields;
}

// 详情页「查看文本」里的 PDF 入口：javascript:toPdfDetail('fileId')
function parseQbPdf(html) {
  const m = html.match(/toPdfDetail\('([^']+)'\)[^>]*>([\s\S]*?)<\/a>/);
  if (!m) return null;
  return {
    file_id: m[1],
    name: strip(m[2]) || '企业标准.pdf',
    url: `${QYBZ.site}/usercenter/user/pdfDetail/${m[1]}`,
  };
}

async function searchListPlatform(kind, { keyword, page, pageSize, status }) {
  const p = PLATFORM[kind];
  const json = await postForm(`${p.site}/stdQueryList`, {
    current: String(page || 1),
    size: String(pageSize || 10),
    key: keyword || '',
    ministry: '',
    industry: '',
    pubdate: '',
    date: '',
    status: status || '',
  }, `${p.site}/stdList`);

  const rows = (json.records || []).map((r) => ({
    id: r.pk,
    standard_no: r.code || '',
    cn_name: r.chName || '',
    status: r.status || '',
    region: r.industry || '',
    dept: r.chargeDept || '',
    circulation_date: fmtDate(r.issueDate),
    implement_date: fmtDate(r.actDate),
    record_no: r.recordNo || '',
  }));

  return { total: 0, pages: json.pages || 0, page: json.current || 1, results: rows };
}

function parseBasicInfo(html) {
  const fields = {};
  const re = /<dt[^>]*class="[^"]*basicInfo-item name[^"]*"[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*class="[^"]*basicInfo-item value[^"]*"[^>]*>([\s\S]*?)<\/dd>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const k = strip(m[1]);
    if (k) fields[k] = strip(m[2]);
  }
  return fields;
}

async function detailListPlatform(kind, pk) {
  const p = PLATFORM[kind];
  const html = await fetchHtml(`${p.site}/stdDetail/${encodeURIComponent(pk)}`, `${p.site}/stdList`);
  let hasText = false;
  try {
    const onlineHtml = await fetchHtml(`${p.site}/portal/online/${encodeURIComponent(pk)}`, `${p.site}/stdDetail/${encodeURIComponent(pk)}`);
    hasText = onlineHtml.indexOf('/attachment/onlineRead/') !== -1;
  } catch (err) {
    hasText = false;
  }
  return {
    id: pk,
    fields: parseBasicInfo(html),
    has_text: hasText,
    official_url: `${p.site}/stdDetail/${encodeURIComponent(pk)}`,
  };
}

// 下载/预览 PDF
function safeFileName(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
}

function fileNameFromCd(cd, fallback) {
  if (!cd) return fallback;
  const m = cd.match(/filename\*?=(?:UTF-8'')?([^;]+)/i);
  if (!m) return fallback;
  let name = m[1].trim().replace(/^["']|["']$/g, '');
  try {
    name = decodeURIComponent(name);
  } catch (err) {
    /* 保持原样 */
  }
  name = safeFileName(name.replace(/\+/g, ' '));
  return name || fallback;
}

/* ---------------- 分片探测与并行下载 ---------------- */
// 小于该大小不分片：请求开销大于收益
const RANGE_MIN_BYTES = 2 * 1024 * 1024;
const RANGE_PARTS = 4;
const RANGE_MAX_PARTS = 8;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// 多策略探测服务器是否支持分段下载
async function probeRange(url, headers) {
  const info = {
    supported: false,
    size: 0,
    acceptRanges: '',
    chunked: false,
    disposition: '',
    strategies: [],
  };
  const push = (name, data) => info.strategies.push(Object.assign({ name }, data));

  // 策略 1：HEAD，读 Accept-Ranges 与 Content-Length
  try {
    const res = await fetch(url, { method: 'HEAD', headers, redirect: 'follow' });
    const ar = res.headers.get('accept-ranges') || '';
    const len = Number(res.headers.get('content-length') || 0);
    info.acceptRanges = ar;
    info.disposition = res.headers.get('content-disposition') || '';
    info.chunked = /chunked/i.test(res.headers.get('transfer-encoding') || '');
    push('HEAD', { status: res.status, acceptRanges: ar, length: len, chunked: info.chunked });
    if (res.ok && /bytes/i.test(ar) && len > 0) {
      info.supported = true;
      info.size = len;
    }
  } catch (err) {
    push('HEAD', { error: String(err.message || err) });
  }

  // 策略 2：Range 0-0，期望 206 且带 Content-Range
  try {
    const res = await fetch(url, {
      headers: Object.assign({}, headers, { Range: 'bytes=0-0' }),
      redirect: 'follow',
    });
    const cr = res.headers.get('content-range') || '';
    push('Range0-0', { status: res.status, contentRange: cr });
    const m = cr.match(/bytes\s+\d+-\d+\/(\d+)/i);
    if (res.status === 206 && m) {
      info.supported = true;
      info.size = Number(m[1]);
    }
    if (!info.disposition) info.disposition = res.headers.get('content-disposition') || '';
    await res.arrayBuffer().catch(() => {});
  } catch (err) {
    push('Range0-0', { error: String(err.message || err) });
  }

  // 策略 3：Range 0-1023，按实际字节数兜底判断
  if (!info.supported) {
    try {
      const res = await fetch(url, {
        headers: Object.assign({}, headers, { Range: 'bytes=0-1023' }),
        redirect: 'follow',
      });
      const buf = Buffer.from(await res.arrayBuffer());
      push('Range0-1023', { status: res.status, bytes: buf.length });
      if (res.status === 206 && buf.length === 1024) info.supported = true;
    } catch (err) {
      push('Range0-1023', { error: String(err.message || err) });
    }
  }
  return info;
}

async function downloadPart(url, headers, start, end, tries = 3) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: Object.assign({}, headers, { Range: `bytes=${start}-${end}` }),
        redirect: 'follow',
      });
      if (res.status !== 206) throw new Error('分片响应 HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      const want = end - start + 1;
      if (buf.length !== want) throw new Error(`分片长度不符 ${buf.length}/${want}`);
      return buf;
    } catch (err) {
      lastErr = err;
      await sleep(300 * (i + 1));
    }
  }
  throw lastErr || new Error('分片下载失败');
}

async function downloadByParts(url, headers, size, parts) {
  const n = Math.max(2, Math.min(RANGE_MAX_PARTS, parts));
  const chunk = Math.ceil(size / n);
  const tasks = [];
  for (let i = 0; i < n; i++) {
    const start = i * chunk;
    const end = Math.min(size - 1, start + chunk - 1);
    if (start > end) break;
    tasks.push(downloadPart(url, headers, start, end));
  }
  const bufs = await Promise.all(tasks);
  const total = bufs.reduce((a, b) => a + b.length, 0);
  if (total !== size) throw new Error('分片合并后大小不符');
  return { buffer: Buffer.concat(bufs), parts: tasks.length };
}

// 通用兜底：链接失效或无法直连时，静默打印页面导出 PDF
async function printUrlToPdf(url, name, ses) {
  const win = new BrowserWindow({
    width: 1100,
    height: 820,
    show: false,
    webPreferences: {
      session: ses || session.defaultSession,
      plugins: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.on('page-title-updated', (evt) => evt.preventDefault());
  try {
    await win.loadURL(url).catch(() => {});
    await sleep(2500);
    const out = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
    if (!out || out.length <= 2048 || out.slice(0, 4).toString() !== '%PDF') return null;

    const dir = getDownloadDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const safe = safeFileName(String(name || '标准全文').replace(/\+/g, ' ')) || '标准全文';
    const base = safe.toLowerCase().endsWith('.pdf') ? safe.slice(0, -4) : safe;
    const target = uniquePath(dir, `${base}(打印导出).pdf`);
    fs.writeFileSync(target, out);
    return { path: target, bytes: out.length, dir };
  } catch (err) {
    return null;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

async function fetchPdf(kind, id) {  const p = PLATFORM[kind];
  if (!p) throw new Error('不支持的类别');
  const url = `${p.site}/portal/download/${encodeURIComponent(id)}`;
  const headers = {
    'User-Agent': UA,
    'Accept': 'application/pdf,application/octet-stream,*/*',
    'Referer': `${p.site}/portal/online/${encodeURIComponent(id)}`,
  };

  const started = Date.now();
  const probe = await probeRange(url, headers).catch(() => ({ supported: false, strategies: [] }));
  let buffer = null;
  let mode = 'single';
  let parts = 1;

  // 支持分段且文件够大时并行下载；任一环节失败都回退单流
  if (probe.supported && probe.size >= RANGE_MIN_BYTES) {
    try {
      const r = await downloadByParts(url, headers, probe.size, RANGE_PARTS);
      buffer = r.buffer;
      parts = r.parts;
      mode = 'range';
    } catch (err) {
      buffer = null;
    }
  }

  if (!buffer) {
    const res = await fetch(url, { headers, redirect: 'follow' });
    if (!res.ok) throw new Error('标准全文获取失败 HTTP ' + res.status);
    const type = res.headers.get('content-type') || '';
    if (type.indexOf('pdf') === -1) throw new Error('该标准全文尚未公开');
    buffer = Buffer.from(await res.arrayBuffer());
    if (!probe.disposition) probe.disposition = res.headers.get('content-disposition') || '';
    if (!probe.size) probe.size = buffer.length;
  }

  if (buffer.slice(0, 4).toString() !== '%PDF') throw new Error('该标准全文尚未公开');

  return {
    buffer,
    fileName: fileNameFromCd(probe.disposition, `${id}.pdf`),
    mode,
    parts,
    bytes: buffer.length,
    elapsed: Date.now() - started,
    probe,
  };
}

// 在线阅读：下载到临时目录后用内置 PDF 阅读器打开
ipcMain.handle('preview-standard', async (e, params) => {
  const { kind, id } = params || {};
  const pdf = await fetchPdf(kind, id);
  const dir = path.join(app.getPath('temp'), 'bz-standard-preview');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${String(id).slice(0, 16)}.pdf`);
  fs.writeFileSync(file, pdf.buffer);

  const title = (params && params.title) || pdf.fileName;
  const win = new BrowserWindow({
    width: 1180,
    height: 900,
    title,
    autoHideMenuBar: true,
    backgroundColor: '#3c3c3c',
    webPreferences: { plugins: true, nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  win.on('page-title-updated', (evt) => {
    evt.preventDefault();
    win.setTitle(title);
  });
  win.loadURL('file:///' + file.replace(/\\/g, '/'));
  return { ok: true };
});

/* ---------------- 下载目录配置 ---------------- */

let downloadDir = '';
let qbUser = '';
let qbRemember = false;
let qbPassEnc = '';

function configPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function loadConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    if (cfg && typeof cfg.downloadDir === 'string' && cfg.downloadDir) downloadDir = cfg.downloadDir;
    if (cfg && typeof cfg.qbUser === 'string') qbUser = cfg.qbUser;
    if (cfg && typeof cfg.qbPassEnc === 'string') qbPassEnc = cfg.qbPassEnc;
    if (cfg && typeof cfg.qbRemember === 'boolean') qbRemember = cfg.qbRemember;
  } catch (err) {
    /* 首次运行没有配置文件 */
  }
}

function saveConfig() {
  try {
    fs.writeFileSync(configPath(), JSON.stringify({ downloadDir, qbUser, qbRemember, qbPassEnc }, null, 2), 'utf8');
  } catch (err) {
    /* 配置写入失败不影响下载 */
  }
}

function getDownloadDir() {
  if (!downloadDir) downloadDir = app.getPath('downloads');
  return downloadDir;
}

ipcMain.handle('get-download-dir', async () => getDownloadDir());

ipcMain.handle('choose-download-dir', async (e) => {
  const parent = BrowserWindow.fromWebContents(e.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
    title: '选择 PDF 保存文件夹',
    defaultPath: getDownloadDir(),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths || !filePaths.length) return { ok: false, canceled: true };
  downloadDir = filePaths[0];
  saveConfig();
  return { ok: true, dir: downloadDir };
});

ipcMain.handle('open-download-dir', async () => {
  const dir = getDownloadDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
  return true;
});

/* ---------------- 企业标准登录（持久会话） ---------------- */

const QYBZ_PARTITION = 'persist:qybz';
let qbSes = null;

function getQbSession() {
  if (!qbSes) qbSes = session.fromPartition(QYBZ_PARTITION);
  return qbSes;
}

function qbEncrypt(text) {
  if (!text) return '';
  try {
    if (!safeStorage.isEncryptionAvailable()) return '';
    return safeStorage.encryptString(text).toString('base64');
  } catch (err) {
    return '';
  }
}

function qbDecrypt(enc) {
  if (!enc) return '';
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'));
  } catch (err) {
    return '';
  }
}

// 把会话 Cookie 补上过期时间，重启应用后仍保持登录
async function persistQbCookies() {
  const ses = getQbSession();
  const cookies = await ses.cookies.get({ domain: 'qybz.org.cn' }).catch(() => []);
  const exp = Math.floor(Date.now() / 1000) + 180 * 86400;
  for (const c of cookies) {
    const host = String(c.domain || '').replace(/^\./, '');
    const url = `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`;
    const base = { url, name: c.name, value: c.value, expirationDate: exp };
    try {
      await ses.cookies.set({ ...base, httpOnly: c.httpOnly, secure: c.secure });
    } catch (err) {
      try {
        await ses.cookies.set(base);
      } catch (e) {
        /* 单个 Cookie 失败不影响其他 */
      }
    }
  }
}

ipcMain.handle('qb-account', async () => ({
  username: qbUser,
  password: qbDecrypt(qbPassEnc),
  remember: qbRemember,
}));

ipcMain.handle('qb-status', async () => {
  const ses = getQbSession();
  const cookies = await ses.cookies.get({ name: 'JSESSIONID' }).catch(() => []);
  if (!Array.isArray(cookies) || !cookies.length) return { loggedIn: false };

  // 用受保护的阅读页探活：未登录会返回跳转登录页的脚本
  const probe = await ses
    .fetch(`${QYBZ.site}/usercenter/user/pdfDetail/00000000000000000000000000000000`, {
      headers: { 'User-Agent': UA },
    })
    .then((r) => r.text())
    .catch(() => '');
  return { loggedIn: !!probe && probe.indexOf('/user/regLogin') === -1 };
});

ipcMain.handle('qb-login', async (e, payload) => {
  const { username, password, remember } = payload || {};
  const win = new BrowserWindow({
    width: 1120,
    height: 800,
    show: true,
    title: '登录企业标准平台',
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      session: getQbSession(),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  win.on('page-title-updated', (evt) => evt.preventDefault());

  await win.loadURL(`${QYBZ.site}/user/regLogin`).catch(() => {});

  // 自动填入账号密码；滑动验证码仍需在窗口内完成
  if (username || password) {
    const js = `(function(){
      var u = document.getElementById('user_name');
      var p = document.getElementById('user_pswd');
      if (u && ${JSON.stringify(username || '')}) {
        u.value = ${JSON.stringify(username || '')};
        u.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (p && ${JSON.stringify(password || '')}) {
        p.value = ${JSON.stringify(password || '')};
        p.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return true;
    })()`;
    await win.webContents.executeJavaScript(js).catch(() => {});
  }

  // 登录成功后官方会离开登录页，据此判定
  const loggedIn = await new Promise((resolve) => {
    let settled = false;
    const finish = (v) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    const check = () => {
      if (win.isDestroyed()) return finish(false);
      const u = String(win.webContents.getURL() || '');
      if (u && u.indexOf('/user/regLogin') === -1 && u.indexOf('/user/reg') === -1) finish(true);
    };
    win.webContents.on('did-navigate', check);
    win.webContents.on('did-navigate-in-page', check);
    win.on('closed', () => finish(false));
    setTimeout(() => finish(false), 5 * 60 * 1000);
  });

  if (loggedIn) {
    await persistQbCookies();
    qbRemember = !!remember;
    qbUser = String(username || '').trim();
    qbPassEnc = remember ? qbEncrypt(String(password || '')) : '';
    saveConfig();
  }
  return { ok: true, loggedIn };
});

ipcMain.handle('qb-register', async () => {
  const win = new BrowserWindow({
    width: 1120,
    height: 800,
    show: true,
    title: '注册企业标准平台账号',
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      session: getQbSession(),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  win.on('page-title-updated', (evt) => evt.preventDefault());
  await win.loadURL(`${QYBZ.site}/user/reg`).catch(() => {});
  return { ok: true };
});

// 已登录时直接从阅读页捞取 PDF 流并保存，不依赖页面里的下载按钮
ipcMain.handle('qb-download-pdf', async (e, payload) => {
  const { url, name } = payload || {};
  if (!url) throw new Error('缺少 PDF 地址');
  const ses = getQbSession();

  const win = new BrowserWindow({
    width: 1100,
    height: 820,
    show: false,
    webPreferences: {
      session: ses,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.on('page-title-updated', (evt) => evt.preventDefault());

  let pdfUrl = '';
  let keepOpen = false;
  const onHeaders = (details, cb) => {
    const h = details.responseHeaders || {};
    const ct = (h['Content-Type'] || h['content-type'] || [''])[0] || '';
    const cd = (h['Content-Disposition'] || h['content-disposition'] || [''])[0] || '';
    if (!pdfUrl && (/application\/pdf/i.test(ct) || /\.pdf(\?|$)/i.test(details.url) || /\.pdf/i.test(cd))) {
      pdfUrl = details.url;
    }
    cb({});
  };
  ses.webRequest.onHeadersReceived({ urls: ['*://*/*'] }, onHeaders);

  try {
    await win.loadURL(url).catch(() => {});
    const start = Date.now();
    while (!pdfUrl && Date.now() - start < 20000) {
      await sleep(400);
    }

    const dir = getDownloadDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const safe = safeFileName(String(name || '企业标准.pdf').replace(/\+/g, ' '));
    const fileName = safe.toLowerCase().endsWith('.pdf') ? safe : safe + '.pdf';

    // 方式一：直接抓取 PDF 流
    if (pdfUrl) {
      try {
        const res = await ses.fetch(pdfUrl, { headers: { 'User-Agent': UA, Referer: url } });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.slice(0, 4).toString() === '%PDF' && buf.length > 1024) {
            const target = uniquePath(dir, fileName);
            fs.writeFileSync(target, buf);
            if (!win.isDestroyed()) win.destroy();
            return { ok: true, path: target, dir, bytes: buf.length, method: 'capture' };
          }
        }
      } catch (err) {
        /* 直连失败，继续走静默打印 */
      }
    }

    // 方式二：链接无效或无法直连时，静默打印导出 PDF
    try {
      await sleep(1500);
      const printed = await win.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
      });
      if (printed && printed.length > 2048 && printed.slice(0, 4).toString() === '%PDF') {
        const target = uniquePath(dir, fileName.replace(/\.pdf$/i, '(打印导出).pdf'));
        fs.writeFileSync(target, printed);
        if (!win.isDestroyed()) win.destroy();
        return { ok: true, path: target, dir, bytes: printed.length, method: 'print' };
      }
    } catch (err) {
      /* 打印失败，退回手动 */
    }

    if (!win.isDestroyed()) {
      keepOpen = true;
      win.show();
      return { ok: false, needManual: true, message: '未能自动导出，已在窗口中打开，可手动下载' };
    }
    return { ok: false, message: '未能自动导出 PDF' };
  } finally {
    ses.webRequest.onHeadersReceived(null);
    if (!keepOpen && !win.isDestroyed()) win.destroy();
  }
});

function uniquePath(dir, name) {
  let p = path.join(dir, name);
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 100; i++) {
    const cand = path.join(dir, `${base}-${i}${ext}`);
    if (!fs.existsSync(cand)) return cand;
  }
  return p;
}

// 国标全文：先访问官方详情页拿到会话，再在同窗口跳转到在线阅读/下载页
ipcMain.handle('gb-open', async (e, payload) => {
  const { hcno, type } = payload || {};
  if (!hcno) throw new Error('缺少标准标识');
  const mode = type === 'download' ? 'download' : 'online';

  const win = new BrowserWindow({
    width: 1160,
    height: 900,
    show: false,
    title: mode === 'download' ? '下载标准全文' : '在线阅读',
    autoHideMenuBar: true,
    backgroundColor: '#3c3c3c',
    webPreferences: {
      plugins: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.on('page-title-updated', (evt) => evt.preventDefault());

  await win.loadURL(`${BASE}/bzgk/gb/newGbInfo?hcno=${encodeURIComponent(hcno)}`);
  await new Promise((r) => setTimeout(r, 1500));

  const sel = mode === 'download' ? '.xz_btn' : '.ck_btn';
  const hasBtn = await win.webContents
    .executeJavaScript(`!!document.querySelector('${sel}')`)
    .catch(() => false);
  if (!hasBtn) {
    if (!win.isDestroyed()) win.destroy();
    return { ok: false, message: '该标准暂未提供全文' };
  }

  // 下载模式：官方页在会话有效时会自动跳转 viewGb 并触发 PDF 下载，
  // 交给 will-download 保存到下载目录；若需要验证码则把窗口留给用户输入。
  if (mode === 'download') {
    let downloadStarted = false;
    const onDl = (evt, item, wc) => {
      if (!wc || wc !== win.webContents) return;
      downloadStarted = true;
      item.once('done', () => {
        session.defaultSession.removeListener('will-download', onDl);
        if (!win.isDestroyed()) win.destroy();
      });
    };
    session.defaultSession.on('will-download', onDl);
    win.on('closed', () => session.defaultSession.removeListener('will-download', onDl));

    await win.webContents
      .executeJavaScript(
        `location.href = '/bzgk/std/showGb?type=download&hcno=${encodeURIComponent(hcno)}&request_locale=zh'; true;`
      )
      .catch(() => {});

    const started = await new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        if (downloadStarted) return resolve(true);
        if (Date.now() - t0 >= 6000) return resolve(false);
        setTimeout(tick, 200);
      };
      tick();
    });

    if (!started) {
      // 下载页若是空壳（链接失效），先尝试静默打印在线阅读页
      const shell = await win.webContents
        .executeJavaScript(`((document.body && document.body.innerText.trim().length) || 0) < 200`)
        .catch(() => false);
      if (shell) {
        try {
          await win.webContents.executeJavaScript(
            `location.href = '/bzgk/std/showGb?type=online&hcno=${encodeURIComponent(hcno)}&request_locale=zh'; true;`
          );
          await sleep(4500);
          const printed = await win.webContents.printToPDF({ printBackground: true });
          if (printed && printed.length > 2048 && printed.slice(0, 4).toString() === '%PDF') {
            const dir = getDownloadDir();
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const target = uniquePath(dir, `${safeFileName(hcno)}(打印导出).pdf`);
            fs.writeFileSync(target, printed);
            if (!win.isDestroyed()) win.destroy();
            return { ok: true, method: 'print', path: target };
          }
        } catch (err) {
          /* 打印失败则继续验证码流程 */
        }
      }

      // 需要验证码：确保验证码弹窗可见后显示窗口
      await win.webContents
        .executeJavaScript(
          `(function(){
             var m = document.getElementById('myModal');
             if (m && getComputedStyle(m).display === 'none' && window.jQuery) {
               try { jQuery('#myModal').modal('show'); } catch (e) {}
             }
             var img = document.querySelector('.verifyCode');
             if (img && !img.getAttribute('src')) { img.src = 'gc?_' + Date.now(); }
           })();`
        )
        .catch(() => {});
      if (!win.isDestroyed()) {
        win.setTitle('下载标准全文 - 请输入验证码');
        win.show();
      }
      return { ok: true, needCode: true };
    }
    return { ok: true };
  }

  await win.webContents.executeJavaScript(
    `location.href = '/bzgk/std/showGb?type=${mode}&hcno=${encodeURIComponent(hcno)}&request_locale=zh'; true;`
  );
  await new Promise((r) => setTimeout(r, 2600));

  const url = win.webContents.getURL();
  if (url.indexOf('/bzgk/std/showGb') === -1) {
    if (!win.isDestroyed()) win.destroy();
    return { ok: false, message: '该标准暂未提供全文' };
  }
  if (!win.isDestroyed()) win.show();
  return { ok: true };
});

// 下载：直接保存到已设置的下载目录
ipcMain.handle('download-standard', async (e, params) => {
  const { kind, id, name: hintName } = params || {};
  const dir = getDownloadDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  let pdf = null;
  try {
    pdf = await fetchPdf(kind, id);
  } catch (err) {
    // 全文链接失效时，退回静默打印在线阅读页
    const p = PLATFORM[kind];
    if (p) {
      const printed = await printUrlToPdf(
        `${p.site}/portal/online/${encodeURIComponent(id)}`,
        String(hintName || '').trim() || String(id)
      );
      if (printed) return { ok: true, path: printed.path, dir, bytes: printed.bytes, method: 'print' };
    }
    throw err;
  }

  const name = safeFileName(pdf.fileName) || `${id}.pdf`;
  let filePath = path.join(dir, name);
  if (fs.existsSync(filePath)) {
    filePath = path.join(dir, name.replace(/\.pdf$/i, `-${String(id).slice(0, 6)}.pdf`));
  }
  fs.writeFileSync(filePath, pdf.buffer);
  return {
    ok: true,
    path: filePath,
    dir,
    mode: pdf.mode,
    parts: pdf.parts,
    bytes: pdf.bytes,
    elapsed: pdf.elapsed,
  };
});

// 国标全文分片探测：阅读器的 viewGbImg 实际是一张多页拼图，
// 官方对图片做过打散/旋转处理，无法直接还原为可读 PDF，这里只做探测与留档。
ipcMain.handle('gb-probe-text', async (e, payload) => {
  const { hcno, standard_no, save } = payload || {};
  if (!hcno) throw new Error('缺少标准标识');

  const win = new BrowserWindow({
    width: 1200,
    height: 900,
    show: false,
    webPreferences: {
      plugins: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.on('page-title-updated', (evt) => evt.preventDefault());

  try {
    await win.loadURL(`${BASE}/bzgk/gb/newGbInfo?hcno=${encodeURIComponent(hcno)}`);
    await sleep(1800);
    await win.webContents.executeJavaScript(
      `location.href = '/bzgk/std/showGb?type=online&hcno=${encodeURIComponent(hcno)}&request_locale=zh'; true;`
    );

    const script = `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      let url = '';
      for (let i = 0; i < 60; i++) {
        const pool = performance.getEntriesByType('resource')
          .map((x) => x.name)
          .filter((n) => n.indexOf('viewGbImg') !== -1);
        if (pool.length) {
          pool.sort((a, b) => b.length - a.length);
          url = pool[0];
          break;
        }
        await sleep(500);
      }
      if (!url) return { ok: false, message: '未探测到全文分片资源' };

      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) return { ok: false, message: '分片资源获取失败 HTTP ' + res.status };
      const blob = await res.blob();
      const bmp = await createImageBitmap(blob);
      const W = bmp.width;
      const H = bmp.height;

      let pages = 0;
      const mm = (document.body.innerText || '').match(/\\/(\\d+)/);
      if (mm) pages = parseInt(mm[1], 10);
      if (!pages) pages = 1;

      let cols = 0;
      let rows = 0;
      let best = 1e9;
      for (let c = 1; c <= 8; c++) {
        const r = Math.ceil(pages / c);
        if (c * r < pages) continue;
        if (c * r - pages > 2) continue;
        const score = Math.abs((H / r) / (W / c) - 1.414);
        if (score < best) {
          best = score;
          cols = c;
          rows = r;
        }
      }
      if (!cols) {
        cols = 1;
        rows = pages;
      }

      const b64 = await new Promise((ok) => {
        const fr = new FileReader();
        fr.onload = () => ok(fr.result.split(',')[1]);
        fr.readAsDataURL(blob);
      });

      return {
        ok: true,
        width: W,
        height: H,
        pages,
        cols,
        rows,
        bytes: blob.size,
        type: blob.type,
        b64,
      };
    })()`;

    const r = await win.webContents.executeJavaScript(script);
    if (!r || !r.ok) throw new Error((r && r.message) || '全文分片解析失败');

    let saved = '';
    if (save === true) {
      const dir = getDownloadDir();
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const base = safeFileName(`${standard_no || hcno} 全文分片`) || '标准全文分片';
      saved = uniquePath(dir, base + '.webp');
      fs.writeFileSync(saved, Buffer.from(r.b64, 'base64'));
    }

    return {
      ok: true,
      width: r.width,
      height: r.height,
      pages: r.pages,
      cols: r.cols,
      rows: r.rows,
      bytes: r.bytes,
      type: r.type,
      saved,
      scrambled: true,
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
});


/* ---------------- 批量下载 ---------------- */

let batchCancelled = false;

function buildPdfName(item) {
  const base = safeFileName(`${item.standard_no || ''} ${item.cn_name || ''}`.trim());
  const name = base || String(item.id);
  return name.toLowerCase().endsWith('.pdf') ? name : name + '.pdf';
}

// 按关键词逐页收集全部结果（有上限，防止一次抓取过多）
async function collectAllRows(kind, keyword, status, max) {
  const out = [];
  let page = 1;
  while (out.length < max) {
    const r = await searchListPlatform(kind, { keyword, status, page, pageSize: 50 });
    const rows = r.results || [];
    if (!rows.length) break;
    out.push(...rows);
    if (page >= (r.pages || 1)) break;
    page++;
  }
  return out.slice(0, max);
}

ipcMain.handle('batch-download', async (e, params) => {
  const p = params || {};
  const kind = p.kind;
  if (kind !== 'hb' && kind !== 'db') throw new Error('该类别暂不支持批量下载');

  let list = Array.isArray(p.items) ? p.items.slice() : [];
  if (p.all) {
    e.sender.send('batch-progress', { stage: 'collect', done: 0, total: 0, label: '正在获取结果列表…' });
    list = await collectAllRows(kind, p.keyword || '', p.status || '', 200);
  }
  if (!list.length) return { ok: false, message: '没有可下载的标准' };

  const dir = getDownloadDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  batchCancelled = false;
  let ok = 0;
  let fail = 0;
  const failures = [];

  for (let i = 0; i < list.length; i++) {
    if (batchCancelled) break;
    const it = list[i];
    e.sender.send('batch-progress', {
      stage: 'download',
      done: i,
      total: list.length,
      label: `${it.standard_no || it.id}`,
      ok,
      fail,
    });
    try {
      const pdf = await fetchPdf(kind, it.id);
      let target = path.join(dir, buildPdfName(it));
      if (fs.existsSync(target)) {
        const suffix = String(it.id).slice(0, 6);
        target = path.join(dir, buildPdfName(it).replace(/\.pdf$/i, `-${suffix}.pdf`));
      }
      fs.writeFileSync(target, pdf.buffer);
      ok++;
    } catch (err) {
      fail++;
      if (failures.length < 100) {
        failures.push({
          label: it.standard_no || it.cn_name || it.id,
          reason: err.message || '下载失败',
        });
      }
    }
  }

  e.sender.send('batch-progress', {
    stage: 'done',
    done: list.length,
    total: list.length,
    label: '',
    ok,
    fail,
    finished: true,
  });

  return { ok: true, saved: ok, failed: fail, canceled: batchCancelled, dir, failures };
});

ipcMain.handle('batch-cancel', async () => {
  batchCancelled = true;
  return true;
});

/* ---------------- 检索结果分片探测 ---------------- */

// 对比不同 pageSize 的返回条数与总页数，并检查相邻页是否重复
ipcMain.handle('probe-search', async (e, params) => {
  const p = params || {};
  const kind = p.kind || 'gb';
  const keyword = p.keyword || '';
  const status = p.status || '';
  const t0 = Date.now();
  const cases = [];

  if (kind === 'gb') {
    for (const size of [10, 50, 100]) {
      const s0 = Date.now();
      try {
        const q = new URLSearchParams();
        q.set('p.p1', '0');
        q.set('p.p90', 'circulation_date');
        q.set('p.p91', 'desc');
        if (keyword) q.set('p.p2', keyword);
        if (status) q.set('p.p5', status);
        q.set('page', '1');
        q.set('pageSize', String(size));
        const html = await fetchHtml(`${BASE}/bzgk/std/std_list?${q.toString()}`);
        const r = parseSearch(html);
        cases.push({
          pageSize: size,
          returned: r.results.length,
          total: r.total,
          pages: r.pages,
          ms: Date.now() - s0,
        });
      } catch (err) {
        cases.push({ pageSize: size, error: String(err.message || err) });
      }
    }
    return { ok: true, kind, cases, elapsed: Date.now() - t0 };
  }

  if (kind === 'hb' || kind === 'db') {
    const pl = PLATFORM[kind];
    for (const size of [10, 50, 100, 200]) {
      const s0 = Date.now();
      try {
        const json = await postForm(
          `${pl.site}/stdQueryList`,
          {
            current: '1',
            size: String(size),
            key: keyword,
            ministry: '',
            industry: '',
            pubdate: '',
            date: '',
            status,
          },
          `${pl.site}/stdList`
        );
        cases.push({
          pageSize: size,
          returned: (json.records || []).length,
          total: json.total,
          pages: json.pages,
          ms: Date.now() - s0,
        });
      } catch (err) {
        cases.push({ pageSize: size, error: String(err.message || err) });
      }
    }

    let overlap = 0;
    try {
      const a = await searchListPlatform(kind, { keyword, status, page: 1, pageSize: 50 });
      const b = await searchListPlatform(kind, { keyword, status, page: 2, pageSize: 50 });
      const set = new Set((a.results || []).map((x) => x.id));
      overlap = (b.results || []).filter((x) => set.has(x.id)).length;
    } catch (err) {
      overlap = -1;
    }
    return { ok: true, kind, cases, overlap, elapsed: Date.now() - t0 };
  }

  if (kind === 'tb') {
    for (const size of [10, 50]) {
      const s0 = Date.now();
      try {
        const json = await tbPost('/cms-proxy/ms/portal/standardInfo/getPortalStandardList', {
          pageNo: '1',
          pageSize: String(size),
          searchKey: keyword,
        });
        const data = json.data || {};
        cases.push({
          pageSize: size,
          returned: (data.rows || []).length,
          total: data.total || 0,
          ms: Date.now() - s0,
        });
      } catch (err) {
        cases.push({ pageSize: size, error: String(err.message || err) });
      }
    }
    return { ok: true, kind, cases, elapsed: Date.now() - t0 };
  }

  throw new Error('该类别暂不支持分片探测');
});

/* ---------------- IPC ---------------- */

ipcMain.handle('search', async (e, params) => {
  const p = params || {};
  const q = new URLSearchParams();
  q.set('p.p1', p.type != null ? String(p.type) : '0');
  q.set('p.p90', p.sort || 'circulation_date');
  q.set('p.p91', p.order || 'desc');
  if (p.keyword) q.set('p.p2', p.keyword);
  if (p.status) q.set('p.p5', p.status);
  q.set('page', String(p.page || 1));
  q.set('pageSize', String(p.pageSize || 10));
  const html = await fetchHtml(`${BASE}/bzgk/std/std_list?${q.toString()}`);
  return parseSearch(html);
});

ipcMain.handle('detail', async (e, hcno) => {
  const html = await fetchHtml(`${BASE}/bzgk/gb/newGbInfo?hcno=${hcno}`);
  return parseDetail(html, hcno);
});

ipcMain.handle('search-platform', async (e, params) => {
  const kind = params.kind;
  if (kind !== 'hb' && kind !== 'db') throw new Error('不支持的类别');
  return searchListPlatform(kind, params);
});

ipcMain.handle('detail-platform', async (e, params) => {
  const kind = params.kind;
  if (kind !== 'hb' && kind !== 'db') throw new Error('不支持的类别');
  return detailListPlatform(kind, params.id);
});

// 团体标准：列表
ipcMain.handle('search-tb', async (e, params) => {
  const p = params || {};
  const pageSize = 10;
  const json = await tbPost('/cms-proxy/ms/portal/standardInfo/getPortalStandardList', {
    pageNo: String(p.page || 1),
    pageSize: String(pageSize),
    searchKey: p.keyword || '',
  });
  const data = json.data || {};
  const rows = (data.rows || []).map((r) => ({
    id: r.standardUniqueId,
    standard_no: r.standardNo || '',
    cn_name: r.standardTitleCn || '',
    status: r.standardStatusName || '',
    sub: r.organName || '',
    circulation_date: r.publishDate || '',
    implement_date: r.implementDate || '',
  }));
  return {
    total: data.total || 0,
    pages: Math.max(1, Math.ceil((data.total || 0) / pageSize)),
    results: rows,
  };
});

// 团体标准：详情
ipcMain.handle('detail-tb', async (e, id) => {
  const json = await tbPost('/cms-proxy/ms/portal/standardInfo/getPortalStandardById', {
    standardUniqueId: id,
  });
  const d = json.data || {};
  const units = (d.draftUnitList || []).map((x) => x.unitName).filter(Boolean).join('、');
  const people = (d.drafterList || []).map((x) => x.personName).filter(Boolean).join('、');
  const all = {
    '标准号': d.standardNo,
    '标准名称': d.standardTitleCn,
    '英文名称': d.standardTitleEn,
    '团体名称': d.organName,
    '标准状态': d.standardStatusName,
    '公布日期': d.filePublishDate,
    '发布日期': d.publishDate,
    '实施日期': d.implementDate,
    '中国标准分类号（CCS）': d.ccsl1Name,
    '国际标准分类号（ICS）': d.icsl1Name,
    '是否公开': d.isOpenName || (d.isOpen === 1 ? '是' : ''),
    '是否可售': d.isSaleName,
    '起草单位': units,
    '起草人': people,
    '范围': d.scope,
    '主要内容': d.mainContent,
  };
  const fields = {};
  Object.keys(all).forEach((k) => {
    if (all[k]) fields[k] = String(all[k]);
  });
  return {
    id,
    fields,
    cn_name: d.standardTitleCn || '',
    en_name: d.standardTitleEn || '',
    status: d.standardStatusName || '',
    official_url: `${TTBZ.site}/standardDetail/${id}.html`,
  };
});

// 企业标准：最近更新
ipcMain.handle('search-qb', async (e, params) => {
  const html = await fetchHtml(`${QYBZ.site}/`, `${QYBZ.site}/`);
  return parseQbHome(html, params && params.keyword);
});

// 企业标准：详情
ipcMain.handle('detail-qb', async (e, id) => {
  const html = await fetchHtml(`${QYBZ.site}/user/detail/${encodeURIComponent(id)}`, `${QYBZ.site}/`);
  const fields = parseQbDetail(html);
  const pdf = parseQbPdf(html);

  // 阅读页未登录会返回跳转登录页的脚本，借此判断是否需要登录
  let needLogin = false;
  if (pdf) {
    const page = await getQbSession()
      .fetch(pdf.url, {
        headers: { 'User-Agent': UA, Referer: `${QYBZ.site}/user/detail/${encodeURIComponent(id)}` },
      })
      .then((r) => r.text())
      .catch(() => '');
    needLogin = !page || page.indexOf('/user/regLogin') !== -1;
  }

  return {
    id,
    fields,
    cn_name: fields['标准名称'] || '',
    official_url: `${QYBZ.site}/user/detail/${encodeURIComponent(id)}`,
    pdf,
    has_pdf: !!pdf,
    need_login: needLogin,
  };
});

// 在应用内打开独立平台（团体 / 企业 / 国际 / 国外）
ipcMain.handle('open-window', async (e, payload) => {
  const url = payload && payload.url;
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return false;
  const win = new BrowserWindow({
    width: 1280,
    height: 880,
    title: (payload && payload.title) || '标准查询',
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // 企业标准使用持久分区，窗口内登录后其他企业标准窗口共享登录态
      ...(url.indexOf('qybz.org.cn') !== -1 ? { session: getQbSession() } : {}),
    },
  });
  win.loadURL(url);
  return true;
});

ipcMain.handle('open-external', async (e, url) => {
  if (typeof url === 'string' && /^https?:\/\//.test(url)) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

/* ---------------- 自动更新（仅安装版） ---------------- */

function setupAutoUpdate() {
  if (!app.isPackaged) return;
  // 便携版没有安装目录，无法自更新
  if (process.env.PORTABLE_EXECUTABLE_DIR) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-available', (info) => {
    BrowserWindow.getAllWindows().forEach((w) => {
      if (!w.isDestroyed()) {
        w.webContents.send('update-status', { type: 'available', version: info.version });
      }
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    const parent = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
    const opts = {
      type: 'info',
      title: '发现新版本',
      message: `新版本 ${info.version} 已下载完成`,
      detail: '是否立即退出并安装更新？',
      buttons: ['立即更新', '稍后'],
      defaultId: 0,
      cancelId: 1,
    };
    const box = parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts);
    box.then(({ response }) => {
      if (response === 0) autoUpdater.quitAndInstall();
    });
  });

  autoUpdater.on('error', () => {});
  autoUpdater.checkForUpdates().catch(() => {});
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 1060,
    minHeight: 680,
    title: 'PDF标准文件查询下载',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#f4f5f7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => {
    // 关闭主窗口时一并释放后台会话窗口，避免进程残留
    if (tbWin && !tbWin.isDestroyed()) tbWin.destroy();
  });
}

// 任意会话的下载都保存到设置的下载目录
function attachDownloadSaver(ses) {
  ses.on('will-download', (event, item) => {
    const dir = getDownloadDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const name = safeFileName(String(item.getFilename() || '').replace(/\+/g, ' ')) || '标准文件.pdf';
    const target = uniquePath(dir, name);
    item.setSavePath(target);
    item.once('done', (evt, state) => {
      if (state === 'completed') {
        BrowserWindow.getAllWindows().forEach((w) => {
          if (!w.isDestroyed()) w.webContents.send('file-saved', target);
        });
      }
    });
  });
}

app.whenReady().then(() => {
  loadConfig();
  app.setAppUserModelId('com.pdf.standardquery');

  // 应用内窗口触发的下载统一保存到设置的下载目录
  attachDownloadSaver(session.defaultSession);
  attachDownloadSaver(getQbSession());

  createWindow();
  setupAutoUpdate();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

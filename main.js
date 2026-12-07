const { app, BrowserWindow, ipcMain, shell, dialog, session } = require('electron');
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

async function fetchPdf(kind, id) {
  const p = PLATFORM[kind];
  if (!p) throw new Error('不支持的类别');
  const url = `${p.site}/portal/download/${encodeURIComponent(id)}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Accept': 'application/pdf,application/octet-stream,*/*',
      'Referer': `${p.site}/portal/online/${encodeURIComponent(id)}`,
    },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error('标准全文获取失败 HTTP ' + res.status);
  const type = res.headers.get('content-type') || '';
  if (type.indexOf('pdf') === -1) throw new Error('该标准全文尚未公开');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.slice(0, 4).toString() !== '%PDF') throw new Error('该标准全文尚未公开');
  return {
    buffer: buf,
    fileName: fileNameFromCd(res.headers.get('content-disposition'), `${id}.pdf`),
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

function configPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function loadConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    if (cfg && typeof cfg.downloadDir === 'string' && cfg.downloadDir) downloadDir = cfg.downloadDir;
  } catch (err) {
    /* 首次运行没有配置文件 */
  }
}

function saveConfig() {
  try {
    fs.writeFileSync(configPath(), JSON.stringify({ downloadDir }, null, 2), 'utf8');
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
  const { kind, id } = params || {};
  const pdf = await fetchPdf(kind, id);
  const dir = getDownloadDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const name = safeFileName(pdf.fileName) || `${id}.pdf`;
  let filePath = path.join(dir, name);
  if (fs.existsSync(filePath)) {
    filePath = path.join(dir, name.replace(/\.pdf$/i, `-${String(id).slice(0, 6)}.pdf`));
  }
  fs.writeFileSync(filePath, pdf.buffer);
  return { ok: true, path: filePath, dir };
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
  return {
    id,
    fields,
    cn_name: fields['标准名称'] || '',
    official_url: `${QYBZ.site}/user/detail/${encodeURIComponent(id)}`,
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
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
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

app.whenReady().then(() => {
  loadConfig();
  app.setAppUserModelId('com.pdf.standardquery');

  // 应用内窗口触发的下载统一保存到设置的下载目录
  session.defaultSession.on('will-download', (event, item) => {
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

  createWindow();
  setupAutoUpdate();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

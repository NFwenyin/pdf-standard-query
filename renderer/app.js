const CAT_META = {
  gb: { label: '国家标准', hint: '点击条目查看详情', placeholder: '输入标准号或标准名称，例如：GB/T 5907 或 消防' },
  hb: { label: '行业标准', hint: '点击条目查看详情', placeholder: '输入行业标准号或名称，例如：JB/T 10205' },
  db: { label: '地方标准', hint: '点击条目查看详情', placeholder: '输入地方标准号或名称，例如：DB11/T 2103' },
  tb: { label: '团体标准', hint: '官方仅展示前 100 条结果', placeholder: '输入团体标准号或名称关键词，例如：技术' },
  qb: { label: '企业标准', hint: '展示官方最近更新记录', placeholder: '输入企业名称或标准关键词（本地筛选最近更新）' },
  gj: { label: '国际标准', hint: '由国家标准委国际标准化栏目提供', placeholder: '输入关键词，将在国际标准栏目中检索' },
  gw: { label: '国外标准', hint: '由国家标准委国外标准化栏目提供', placeholder: '输入关键词，将在国外标准栏目中检索' },
};

const PLATFORM_INFO = {
  gj: {
    title: '国际标准',
    desc: '国际标准（ISO、IEC 等）目录由国家标准委国际标准化栏目提供，标准文本需通过标准出版机构购买。',
    url: () => 'https://std.samr.gov.cn/gj',
    site: '全国标准信息公共服务平台 · 国际标准化',
  },
  gw: {
    title: '国外标准',
    desc: '国外标准（ANSI、DIN、BS、JIS 等）目录由国家标准委国外标准化栏目提供。',
    url: () => 'https://std.samr.gov.cn/gw',
    site: '全国标准信息公共服务平台 · 国外标准化',
  },
};

const state = {
  cat: 'gb',
  keyword: '',
  gb: { type: '0', status: '', sort: 'circulation_date', order: 'desc', page: 1, pages: 1, total: 0, loaded: false, rows: [] },
  hb: { status: '', page: 1, pages: 1, loaded: false, rows: [] },
  db: { status: '', page: 1, pages: 1, loaded: false, rows: [] },
  tb: { page: 1, pages: 1, total: 0, loaded: false, rows: [] },
  qb: { page: 1, pages: 1, total: 0, loaded: false, rows: [] },
  selection: new Set(),
  selectedMap: new Map(),
  currentRows: [],
};

const $ = (id) => document.getElementById(id);
const listEl = $('list');
const emptyEl = $('empty');
const loadingEl = $('loading');
const paginationEl = $('pagination');
const platformEl = $('platform');

// 请求序号，避免连续查询时旧结果覆盖新结果
let searchSeq = 0;

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function statusBadge(status) {
  const s = status || '';
  if (s.includes('现行')) return '<span class="badge badge-green">现行</span>';
  if (s.includes('即将实施')) return '<span class="badge badge-amber">即将实施</span>';
  if (s.includes('废止')) return '<span class="badge badge-gray">废止</span>';
  if (s.includes('未实施')) return '<span class="badge badge-amber">未实施</span>';
  return s ? `<span class="badge badge-gray">${escapeHtml(s)}</span>` : '';
}

const DOC_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
  <polyline points="14 2 14 8 20 8"></polyline>
  <line x1="8" y1="13" x2="16" y2="13"></line>
  <line x1="8" y1="17" x2="13" y2="17"></line>
</svg>`;

function renderRows(rows) {
  listEl.innerHTML = '';
  state.currentRows = rows || [];
  if (!rows || rows.length === 0) {
    emptyEl.classList.remove('hidden');
    updateBatchTools();
    return;
  }
  emptyEl.classList.add('hidden');
  const selectable = state.cat === 'hb' || state.cat === 'db';

  rows.forEach((r) => {
    const row = document.createElement('div');
    row.className = 'row';

    let meta = statusBadge(r.status);
    if (r.type) meta += `<span class="tag">${escapeHtml(r.type)}</span>`;
    if (r.region) meta += `<span class="tag">${escapeHtml(r.region)}</span>`;

    // 超宽屏（≥1440px）才展示的补充信息
    let extras = '';
    if (r.dept) extras += `<span class="row-extra" title="批准发布部门：${escapeHtml(r.dept)}">${escapeHtml(r.dept)}</span>`;
    if (r.record_no) extras += `<span class="row-extra" title="备案号：${escapeHtml(r.record_no)}">备案号 ${escapeHtml(r.record_no)}</span>`;

    const sub = r.sub ? ` · ${escapeHtml(r.sub)}` : '';

    row.innerHTML = `
      ${selectable ? `<span class="row-check"><input type="checkbox" ${state.selection.has(r.id) ? 'checked' : ''}></span>` : ''}
      <div class="row-icon">${DOC_ICON}</div>
      <div class="row-main">
        <div class="row-name" title="${escapeHtml(r.cn_name || '')}">${escapeHtml(r.cn_name || '（无名称）')}</div>
        <div class="row-no" title="${escapeHtml(r.standard_no || '')}">${escapeHtml(r.standard_no || '')}${sub}${r.caibiao ? ' · 采标' : ''}</div>
      </div>
      <div class="row-meta">
        ${meta}
        ${extras}
        <span class="row-date published"><em>发布</em>${escapeHtml(r.circulation_date || '—')}</span>
        <span class="row-date"><em>实施</em>${escapeHtml(r.implement_date || '—')}</span>
      </div>
      <div class="row-arrow">›</div>
    `;

    if (selectable) {
      const box = row.querySelector('.row-check');
      const cb = row.querySelector('input[type="checkbox"]');
      box.addEventListener('click', (ev) => ev.stopPropagation());
      cb.addEventListener('change', () => {
        if (cb.checked) {
          state.selection.add(r.id);
          state.selectedMap.set(r.id, r);
        } else {
          state.selection.delete(r.id);
          state.selectedMap.delete(r.id);
        }
        updateBatchTools();
      });
    }

    row.addEventListener('click', () => {
      document.querySelectorAll('.row.active').forEach((el) => el.classList.remove('active'));
      row.classList.add('active');
      if (state.cat === 'gb') openGbDetail(r.hcno);
      else if (state.cat === 'tb') openTbDetail(r);
      else if (state.cat === 'qb') openQbDetail(r);
      else openPlatformDetail(state.cat, r);
    });

    listEl.appendChild(row);
  });

  updateBatchTools();
}

function updateBatchTools() {
  const selectable = state.cat === 'hb' || state.cat === 'db';
  $('batchTools').classList.toggle('hidden', !selectable);
  if (!selectable) return;
  const n = state.selection.size;
  $('selCount').textContent = `已选 ${n} 条`;
  $('checkAll').checked = state.currentRows.length > 0 && state.currentRows.every((r) => state.selection.has(r.id));
}

function clearSelection() {
  state.selection.clear();
  state.selectedMap.clear();
}

/* ---------------- 批量下载 ---------------- */

function shortenPath(p) {
  const s = String(p || '');
  if (s.length <= 46) return s;
  return s.slice(0, 26) + '…' + s.slice(-16);
}

async function loadDownloadDir() {
  try {
    const dir = await window.api.getDownloadDir();
    $('pathValue').textContent = shortenPath(dir);
    $('pathValue').title = dir || '';
  } catch (err) {
    $('pathValue').textContent = '默认下载文件夹';
  }
}

function setBatchBusy(busy) {
  $('batchBtn').disabled = busy;
  $('allBtn').disabled = busy;
  $('checkAll').disabled = busy;
  $('cancelBtn').classList.toggle('hidden', !busy);
}

async function runBatch(payload) {
  $('progressWrap').classList.remove('hidden');
  $('progressText').textContent = '准备中…';
  $('progressFill').style.width = '0%';
  hideFailures();
  setBatchBusy(true);
  try {
    const r = await window.api.batchDownload(payload);
    if (r && r.ok) {
      showToast(`已保存 ${r.saved} 份${r.failed ? `，失败 ${r.failed} 份` : ''}`);
      showFailures(r.failures || []);
    } else if (r && r.canceled) {
      showToast('已取消');
    } else {
      showToast((r && r.message) || '下载失败', 'error');
    }
  } catch (err) {
    showToast(errorText(err), 'error');
  } finally {
    setBatchBusy(false);
    setTimeout(() => $('progressWrap').classList.add('hidden'), 1800);
  }
}

function showFailures(list) {
  const panel = $('failPanel');
  if (!list || !list.length) {
    panel.classList.add('hidden');
    return;
  }
  $('failTitle').textContent = `${list.length} 条标准未能下载`;
  $('failList').innerHTML = list
    .map(
      (f) =>
        `<div class="fail-item"><b>${escapeHtml(f.label)}</b><span>${escapeHtml(f.reason)}</span></div>`
    )
    .join('');
  panel.classList.remove('hidden');
}

function hideFailures() {
  $('failPanel').classList.add('hidden');
}

function showReport(title, lines) {
  $('failTitle').textContent = title;
  $('failList').innerHTML = lines
    .map((t) => `<div class="fail-item"><span>${escapeHtml(t)}</span></div>`)
    .join('');
  $('failPanel').classList.remove('hidden');
}

// 分片探测：对比不同 pageSize 的返回量，判断单页上限与分页是否有遗漏
async function runProbe() {
  const cat = state.cat;
  if (cat !== 'gb' && cat !== 'hb' && cat !== 'db' && cat !== 'tb') {
    showToast('该分类暂不支持分片探测', 'error');
    return;
  }
  const btn = $('probeBtn');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '探测中…';
  try {
    const cur = state[cat] || {};
    const r = await window.api.probeSearch({
      kind: cat,
      keyword: state.keyword || '',
      status: cur.status || '',
    });
    const label = (CAT_META[cat] && CAT_META[cat].label) || cat;
    const lines = [`类别：${label}｜耗时 ${((r.elapsed || 0) / 1000).toFixed(1)} 秒`];
    (r.cases || []).forEach((c) => {
      if (c.error) {
        lines.push(`pageSize=${c.pageSize}：失败（${c.error}）`);
      } else {
        lines.push(
          `pageSize=${c.pageSize}：返回 ${c.returned} 条｜总数 ${c.total == null ? '未知' : c.total}` +
            `｜总页 ${c.pages == null ? '—' : c.pages}｜${c.ms}ms`
        );
      }
    });
    if (typeof r.overlap === 'number') {
      lines.push(r.overlap < 0 ? '分页重叠：检测失败' : `第 1 页与第 2 页重复条目：${r.overlap} 条`);
    }
    const okCases = (r.cases || []).filter((c) => !c.error && c.returned > 0);
    if (okCases.length) {
      const big = okCases.filter((c) => c.pageSize >= 100);
      const capped = big.length > 0 && big.every((c) => c.returned < c.pageSize);
      lines.push(
        capped
          ? '结论：服务端对大 pageSize 有静默上限，需按实际返回量翻页'
          : `结论：单页最多可取 ${Math.max(...okCases.map((c) => c.pageSize))} 条`
      );
    }
    showReport('分片探测结果', lines);
  } catch (err) {
    showToast(errorText(err), 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

/* ---------------- 国家标准 ---------------- */

async function searchGb() {
  const s = state.gb;
  const seq = ++searchSeq;
  setLoadingText('正在查询…');
  loadingEl.classList.remove('hidden');
  listEl.innerHTML = '';
  emptyEl.classList.add('hidden');
  try {
    const data = await window.api.search({
      type: s.type,
      status: s.status,
      sort: s.sort,
      order: s.order,
      keyword: state.keyword,
      page: s.page,
      pageSize: 10,
    });
    if (seq !== searchSeq) return;
    s.total = data.total || 0;
    s.pages = Math.max(1, data.pages || 0);
    s.rows = data.results || [];
    s.loaded = true;
    renderRows(s.rows);
    $('resultCount').innerHTML = `共 <b>${s.total}</b> 条标准`;
    updatePager(s.page, s.pages);
  } catch (err) {
    showError('查询失败', '网络异常，请稍后重试');
  } finally {
    loadingEl.classList.add('hidden');
  }
}

async function openGbDetail(hcno) {
  const body = $('drawerBody');
  body.innerHTML = '<div class="loading" style="padding:60px 0;"><span class="spinner"></span> 加载详情…</div>';
  openDrawer();
  try {
    const d = await window.api.detail(hcno);
    renderGbDetail(d);
  } catch (err) {
    body.innerHTML = '<p class="drawer-tip">详情加载失败</p>';
  }
}

function renderGbDetail(d) {
  const fields = d.fields || {};
  const order = ['中国标准分类号（CCS）', '国际标准分类号（ICS）', '发布日期', '实施日期', '主管部门', '归口部门', '归口单位', '发布单位', '代替标准', '被代替标准', '采标情况', '采用国际标准号', '起草单位', '起草人', '备注'];
  const shown = new Set();
  let fieldRows = '';
  order.forEach((label) => {
    if (fields[label] !== undefined) {
      shown.add(label);
      fieldRows += fieldRow(label, fields[label]);
    }
  });
  Object.keys(fields).forEach((label) => {
    if (!shown.has(label) && fields[label]) fieldRows += fieldRow(label, fields[label]);
  });

  const officialUrl = `https://openstd.samr.gov.cn/bzgk/gb/newGbInfo?hcno=${encodeURIComponent(d.hcno)}`;

  $('drawerBody').innerHTML = `
    <div class="detail-standard-no">${escapeHtml(d.standard_no || '')} ${statusBadge(d.status)}</div>
    ${d.cn_name ? `<div class="detail-name">${escapeHtml(d.cn_name)}</div>` : ''}
    ${d.en_name ? `<div class="detail-en">${escapeHtml(d.en_name)}</div>` : ''}
    <div class="detail-actions">
      ${d.hasPreview ? '<button class="btn btn-solid" id="btnPreview">在线阅读</button>' : ''}
      ${d.hasDownload ? '<button class="btn" id="btnDownload">下载标准</button>' : ''}
      ${d.hasPreview ? '<button class="btn" id="btnGbImage">全文分片</button>' : ''}
      <button class="btn" id="btnOfficial">官方页面</button>
    </div>
    <div class="detail-fields">${fieldRows}</div>
  `;

  const runGb = async (type, btn, label) => {
    btn.disabled = true;
    btn.textContent = '正在打开…';
    try {
      const r = await window.api.gbOpen({ hcno: d.hcno, type });
      if (r && r.ok === false) {
        showToast(r.message || '该标准暂未提供全文', 'error');
      } else if (r && r.method === 'print') {
        showToast('链接无效，已通过打印导出 PDF');
      } else if (r && r.needCode) {
        showToast('请在弹出窗口中输入验证码完成下载');
      } else if (type === 'download') {
        showToast('正在下载，完成后会提示保存位置');
      }
    } catch (err) {
      showToast(errorText(err), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  };

  const b1 = $('btnPreview'), b2 = $('btnDownload'), b3 = $('btnOfficial');
  if (b1) b1.onclick = () => runGb('online', b1, '在线阅读');
  if (b2) b2.onclick = () => runGb('download', b2, '下载标准');
  if (b3) b3.onclick = () => window.api.openExternal(officialUrl);

  const bImg = $('btnGbImage');
  if (bImg) {
    bImg.onclick = async () => {
      bImg.disabled = true;
      bImg.textContent = '探测中…';
      try {
        const r = await window.api.gbProbeText({ hcno: d.hcno, standard_no: d.standard_no, save: true });
        const lines = [
          `分片尺寸：${r.width} × ${r.height} 像素`,
          `阅读页数：${r.pages} 页｜推测网格：${r.cols} 列 × ${r.rows} 行`,
          `分片大小：${(r.bytes / 1048576).toFixed(2)} MB（${r.type}）`,
          '结论：官方图片做了打散/旋转处理，无法还原为可读 PDF',
          r.saved ? `原始分片已保存：${r.saved}` : '未保存分片文件',
        ];
        showReport('国标全文分片探测', lines);
      } catch (err) {
        showToast(errorText(err), 'error');
      } finally {
        bImg.disabled = false;
        bImg.textContent = '全文分片';
      }
    };
  }
}

/* ---------------- 行业 / 地方标准 ---------------- */

async function searchPlatformList() {
  const cat = state.cat;
  const s = state[cat];
  const seq = ++searchSeq;
  clearSelection();
  setLoadingText('正在查询…');
  loadingEl.classList.remove('hidden');
  listEl.innerHTML = '';
  emptyEl.classList.add('hidden');
  try {
    const data = await window.api.searchPlatform({
      kind: cat,
      keyword: state.keyword,
      status: s.status,
      page: s.page,
      pageSize: 10,
    });
    if (seq !== searchSeq) return;
    s.pages = Math.max(1, data.pages || 0);
    s.rows = data.results || [];
    s.loaded = true;
    renderRows(s.rows);
    $('resultCount').textContent = `第 ${s.page} / ${s.pages} 页`;
    updatePager(s.page, s.pages);
  } catch (err) {
    showError('查询失败', '该平台暂时无法访问，请稍后重试');
  } finally {
    loadingEl.classList.add('hidden');
  }
}

/* ---------------- 团体标准 ---------------- */

function setLoadingText(text) {
  loadingEl.innerHTML = '<span class="spinner"></span> ' + escapeHtml(text);
}

async function searchTb() {
  const s = state.tb;
  const seq = ++searchSeq;
  setLoadingText(s.loaded ? '正在查询…' : '正在连接团体标准平台…');
  loadingEl.classList.remove('hidden');
  listEl.innerHTML = '';
  emptyEl.classList.add('hidden');
  try {
    const data = await window.api.searchTb({ keyword: state.keyword, page: s.page });
    if (seq !== searchSeq) return;
    s.total = data.total || 0;
    s.pages = Math.max(1, data.pages || 1);
    s.rows = data.results || [];
    s.loaded = true;
    renderRows(s.rows);
    $('resultCount').innerHTML = `共 <b>${s.total}</b> 条（官方仅公开前 100 条）`;
    updatePager(s.page, s.pages);
  } catch (err) {
    showError('查询失败', '团体标准平台暂时无法访问，请稍后重试');
  } finally {
    loadingEl.classList.add('hidden');
  }
}

async function openTbDetail(row) {
  const body = $('drawerBody');
  body.innerHTML = '<div class="loading" style="padding:60px 0;"><span class="spinner"></span> 加载详情…</div>';
  openDrawer();
  try {
    const d = await window.api.detailTb(row.id);
    const fields = d.fields || {};
    const order = ['标准号', '标准名称', '英文名称', '团体名称', '标准状态', '发布日期', '实施日期', '公布日期', '中国标准分类号（CCS）', '国际标准分类号（ICS）', '是否公开', '是否可售', '起草单位', '起草人', '范围', '主要内容'];
    const shown = new Set();
    let fieldRows = '';
    order.forEach((k) => {
      if (fields[k]) { shown.add(k); fieldRows += fieldRow(k, fields[k]); }
    });
    Object.keys(fields).forEach((k) => {
      if (!shown.has(k) && fields[k]) fieldRows += fieldRow(k, fields[k]);
    });

    body.innerHTML = `
      <div class="detail-standard-no">${escapeHtml(row.standard_no || '')} ${statusBadge(row.status)}</div>
      <div class="detail-name">${escapeHtml(row.cn_name || '')}</div>
      ${d.en_name ? `<div class="detail-en">${escapeHtml(d.en_name)}</div>` : ''}
      <div class="detail-actions">
        <button class="btn btn-solid" id="btnTbOfficial">官方详情页</button>
        <button class="btn" id="btnTbRead">在线阅览</button>
      </div>
      <div class="text-note">团体标准全文由全国团体标准信息平台提供，在线阅览需在该平台内完成。</div>
      <div class="detail-fields">${fieldRows}</div>
    `;
    $('btnTbOfficial').onclick = () => window.api.openWindow({ url: d.official_url, title: row.standard_no });
    $('btnTbRead').onclick = () => window.api.openWindow({ url: d.official_url, title: row.standard_no + ' 在线阅览' });
  } catch (err) {
    body.innerHTML = '<p class="drawer-tip">详情加载失败，可点击条目打开官方页面查看</p>';
  }
}

/* ---------------- 企业标准 ---------------- */

async function searchQb() {
  const s = state.qb;
  const seq = ++searchSeq;
  setLoadingText('正在查询…');
  loadingEl.classList.remove('hidden');
  listEl.innerHTML = '';
  emptyEl.classList.add('hidden');
  try {
    const data = await window.api.searchQb({ keyword: state.keyword });
    if (seq !== searchSeq) return;
    s.total = data.total || 0;
    s.pages = 1;
    s.rows = data.results || [];
    s.loaded = true;
    renderRows(s.rows);
    $('resultCount').innerHTML = state.keyword
      ? `最近更新中匹配 <b>${s.total}</b> 条`
      : `共 <b>${s.total}</b> 条最近更新记录`;
    paginationEl.classList.add('hidden');
    if (!s.rows.length) emptyEl.classList.remove('hidden');
  } catch (err) {
    showError('查询失败', '企业标准平台暂时无法访问，请稍后重试');
  } finally {
    loadingEl.classList.add('hidden');
  }
}

async function openQbDetail(row) {
  const body = $('drawerBody');
  body.innerHTML = '<div class="loading" style="padding:60px 0;"><span class="spinner"></span> 加载详情…</div>';
  openDrawer();
  try {
    const d = await window.api.detailQb(row.id);
    const fields = d.fields || {};
    const order = ['标准名称', '标准编号', '公开时间', '机构名称', '统一社会信用代码', '法定代表人', '注册地址', '行政区划', '产品名称', '品牌', '规格', '型号', '分类', '自我声明内容'];
    const shown = new Set();
    let fieldRows = '';
    order.forEach((k) => {
      if (fields[k]) { shown.add(k); fieldRows += fieldRow(k, fields[k]); }
    });
    Object.keys(fields).forEach((k) => {
      if (!shown.has(k) && fields[k]) fieldRows += fieldRow(k, fields[k]);
    });

    body.innerHTML = `
      <div class="detail-standard-no">${escapeHtml(fields['标准编号'] || row.standard_no || '')} ${statusBadge(row.status)}</div>
      <div class="detail-name">${escapeHtml(fields['标准名称'] || row.cn_name || '')}</div>
      <div class="detail-en">企业标准 · ${escapeHtml(row.enterprise || fields['机构名称'] || '')}</div>
      <div class="detail-actions">
        ${d.has_pdf && d.need_login ? '<button class="btn btn-solid" id="btnQbLoginInline">登录</button>' : ''}
        ${d.has_pdf ? `<button class="btn ${d.need_login ? '' : 'btn-solid'}" id="btnQbPdf">下载 PDF</button>` : ''}
        <button class="btn" id="btnQbOfficial">官方页面</button>
      </div>
      ${d.has_pdf && d.need_login ? '<div class="text-note">登录后可直接把该 PDF 下载到下载目录，登录状态会自动记住。</div>' : ''}
      <div class="detail-fields">${fieldRows || '<p class="drawer-tip">该平台未提供更多字段</p>'}</div>
    `;
    $('btnQbOfficial').onclick = () => window.api.openWindow({ url: d.official_url, title: row.standard_no });

    const qLogin = $('btnQbLoginInline');
    if (qLogin) {
      qLogin.onclick = async () => {
        const ok = await doQbLogin();
        if (ok) openQbDetail(row);
      };
    }

    const qp = $('btnQbPdf');
    if (qp) {
      qp.onclick = async () => {
        const old = qp.textContent;
        qp.disabled = true;
        let stageTimer = null;
        try {
          let logged = !d.need_login;
          if (!logged) {
            // 先确认当前真实登录态，避免已登录还重复弹登录窗
            const st = await window.api.qbStatus();
            logged = !!(st && st.loggedIn);
          }
          if (!logged) {
            qp.textContent = '请先登录…';
            logged = await doQbLogin();
          }
          if (!logged) return;
          qp.textContent = '正在下载…';
          let stage = 0;
          const stageTexts = ['正在解析…', '正在导出…'];
          stageTimer = setInterval(() => {
            qp.textContent = stageTexts[Math.min(stage++, stageTexts.length - 1)];
          }, 3500);
          const r = await window.api.qbDownloadPdf({
            url: d.pdf.url,
            name: d.pdf.name,
            detail_url: `https://www.qybz.org.cn/user/detail/${row.id}`,
          });
          if (r && r.ok) {
            setQbState(true);
            showToast(r.method === 'print' ? '链接无效，已通过打印导出 PDF' : '已保存到下载目录');
          } else if (r && r.needLogin) {
            setQbState(false);
            showToast('登录状态已失效，请重新登录', 'error');
          } else {
            showToast((r && r.message) || '下载失败', 'error');
          }
        } catch (err) {
          showToast(errorText(err), 'error');
        } finally {
          if (stageTimer) clearInterval(stageTimer);
          qp.disabled = false;
          qp.textContent = old;
        }
      };
    }
  } catch (err) {
    body.innerHTML = '<p class="drawer-tip">详情加载失败，可点击条目打开官方页面查看</p>';
  }
}

async function openPlatformDetail(cat, row) {
  const body = $('drawerBody');
  body.innerHTML = '<div class="loading" style="padding:60px 0;"><span class="spinner"></span> 加载详情…</div>';
  openDrawer();
  try {
    const d = await window.api.detailPlatform({ kind: cat, id: row.id });
    const fields = d.fields || {};
    let fieldRows = '';
    const order = ['标准号', '发布日期', '实施日期', '制修订', '代替标准', '中国标准分类号', '国际标准分类号', '技术归口', '批准发布部门', '行业分类', '标准类别', '备案号'];
    const shown = new Set();
    order.forEach((k) => {
      if (fields[k]) { shown.add(k); fieldRows += fieldRow(k, fields[k]); }
    });
    Object.keys(fields).forEach((k) => {
      if (!shown.has(k) && fields[k]) fieldRows += fieldRow(k, fields[k]);
    });

    const hasText = !!d.has_text;
    body.innerHTML = `
      <div class="detail-standard-no">${escapeHtml(row.standard_no || '')} ${statusBadge(row.status)}</div>
      <div class="detail-name">${escapeHtml(row.cn_name || '')}</div>
      <div class="detail-en">${escapeHtml(CAT_META[cat].label)}${row.region ? ' · ' + escapeHtml(row.region) : ''}</div>
      <div class="detail-actions">
        ${hasText ? '<button class="btn btn-solid" id="btnPreviewStd">在线阅读</button>' : ''}
        ${hasText ? '<button class="btn" id="btnDownloadStd">下载 PDF</button>' : ''}
        <button class="btn" id="btnOfficialPage">官方详情页</button>
      </div>
      ${hasText ? '' : '<div class="text-note">该标准全文暂未公开，可打开官方详情页查看最新情况。</div>'}
      <div class="detail-fields">${fieldRows || fieldRow('说明', '该平台未提供更多字段')}</div>
    `;

    $('btnOfficialPage').onclick = () => window.api.openWindow({ url: d.official_url, title: row.standard_no });

    const pv = $('btnPreviewStd');
    if (pv) {
      pv.onclick = async () => {
        pv.disabled = true;
        pv.textContent = '正在打开…';
        try {
          await window.api.previewStandard({ kind: cat, id: row.id, title: row.standard_no });
        } catch (err) {
          showToast(errorText(err), 'error');
        } finally {
          pv.disabled = false;
          pv.textContent = '在线阅读';
        }
      };
    }

    const dl = $('btnDownloadStd');
    if (dl) {
      dl.onclick = async () => {
        dl.disabled = true;
        dl.textContent = '正在下载…';
        try {
          const r = await window.api.downloadStandard({
            kind: cat,
            id: row.id,
            name: `${row.standard_no || ''} ${row.cn_name || ''}`.trim(),
          });
          if (r && r.ok) {
            if (r.method === 'print') {
              showToast('链接无效，已通过打印导出 PDF');
            } else {
              const how = r.mode === 'range' ? `分片×${r.parts} 并行` : '单流';
              showToast(`已保存到下载目录（${how}）`);
            }
          }
        } catch (err) {
          showToast(errorText(err), 'error');
        } finally {
          dl.disabled = false;
          dl.textContent = '下载 PDF';
        }
      };
    }
  } catch (err) {
    body.innerHTML = '<p class="drawer-tip">详情加载失败，可点击条目打开官方页面查看</p>';
  }
}

function showToast(message, type) {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast show' + (type === 'error' ? ' toast-error' : '');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    el.className = 'toast';
  }, 2600);
}

function errorText(err) {
  const msg = String((err && err.message) || err || '');
  const i = msg.lastIndexOf('Error: ');
  return i >= 0 ? msg.slice(i + 7) : msg || '操作失败';
}

/* ---------------- 独立平台类别 ---------------- */

function renderPlatformPanel() {
  const info = PLATFORM_INFO[state.cat];
  if (!info) return;
  $('pfTitle').textContent = info.title;
  $('pfDesc').textContent = info.desc;
  platformEl.classList.remove('hidden');
  listEl.classList.add('hidden');
  paginationEl.classList.add('hidden');
  $('resultCount').textContent = info.site;
  $('listHint').textContent = '';
}

function platformUrl() {
  const info = PLATFORM_INFO[state.cat];
  if (!info) return '';
  return info.url(state.keyword);
}

function openPlatformQuery() {
  const info = PLATFORM_INFO[state.cat];
  if (!info) return;
  window.api.openWindow({ url: platformUrl(), title: info.title + (state.keyword ? ' · ' + state.keyword : '') });
}

/* ---------------- 通用 ---------------- */

function fieldRow(label, value) {
  const v = value ? escapeHtml(value) : '';
  return `
    <div class="field">
      <div class="field-label">${escapeHtml(label)}</div>
      <div class="field-value ${v ? '' : 'empty'}">${v || '—'}</div>
    </div>`;
}

function showError(title, msg) {
  emptyEl.innerHTML = `<p>${escapeHtml(title)}</p><span>${escapeHtml(msg)}</span><button class="tool-btn" id="retryBtn" style="margin-top:14px;">重试</button>`;
  emptyEl.classList.remove('hidden');
  paginationEl.classList.add('hidden');
  const retry = $('retryBtn');
  if (retry) {
    retry.onclick = () => {
      emptyEl.classList.add('hidden');
      doSearch();
    };
  }
}

function updatePager(page, pages) {
  const total = pages || 1;
  $('pageInput').value = page;
  $('pageTotal').textContent = total;
  $('prevBtn').disabled = page <= 1;
  $('firstBtn').disabled = page <= 1;
  $('nextBtn').disabled = page >= total;
  $('lastBtn').disabled = page >= total;
  paginationEl.classList.remove('hidden');
}

function jumpToPage() {
  const s = state[state.cat];
  if (!s) return;
  let v = parseInt($('pageInput').value, 10);
  if (isNaN(v)) {
    $('pageInput').value = s.page;
    return;
  }
  v = Math.min(Math.max(1, v), s.pages || 1);
  if (v === s.page) {
    $('pageInput').value = s.page;
    return;
  }
  s.page = v;
  doSearch();
  document.querySelector('.content').scrollTop = 0;
}

function openDrawer() {
  $('overlay').classList.remove('hidden');
  $('drawer').classList.add('show');
  requestAnimationFrame(() => $('overlay').classList.add('show'));
}
function closeDrawer() {
  $('overlay').classList.remove('show');
  $('drawer').classList.remove('show');
  setTimeout(() => $('overlay').classList.add('hidden'), 200);
  document.querySelectorAll('.row.active').forEach((el) => el.classList.remove('active'));
}

function resetResultArea() {
  listEl.innerHTML = '';
  emptyEl.classList.add('hidden');
  platformEl.classList.add('hidden');
  listEl.classList.remove('hidden');
  $('pagination').classList.add('hidden');
  $('batchTools').classList.add('hidden');
  hideFailures();
  $('resultCount').textContent = '共 0 条标准';
  $('listHint').textContent = CAT_META[state.cat].hint;
  $('searchInput').placeholder = CAT_META[state.cat].placeholder;
}

function switchCat(cat) {
  state.cat = cat;
  state.keyword = $('searchInput').value.trim();
  clearSelection();

  document.querySelectorAll('#cats .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.cat === cat));

  const isGb = cat === 'gb';
  const isList = cat === 'gb' || cat === 'hb' || cat === 'db' || cat === 'tb' || cat === 'qb';
  const hasStatus = cat === 'gb' || cat === 'hb' || cat === 'db';

  $('subbar').classList.remove('hidden');
  $('gbTypes').classList.toggle('hidden', !isGb);
  $('sortFilter').classList.toggle('hidden', !isGb);
  $('statusFilter').classList.toggle('hidden', !hasStatus);

  resetResultArea();

  if (!isList) {
    renderPlatformPanel();
    return;
  }
  if (state[cat].loaded) {
    renderRows(state[cat].rows);
    if (cat === 'gb') {
      $('resultCount').innerHTML = `共 <b>${state.gb.total}</b> 条标准`;
    } else if (cat === 'tb') {
      $('resultCount').innerHTML = `共 <b>${state.tb.total}</b> 条（官方仅公开前 100 条）`;
    } else if (cat === 'qb') {
      $('resultCount').innerHTML = `共 <b>${state.qb.total}</b> 条最近更新记录`;
    } else {
      $('resultCount').textContent = `第 ${state[cat].page} / ${state[cat].pages} 页`;
    }
    if (cat === 'qb') paginationEl.classList.add('hidden');
    else updatePager(state[cat].page, state[cat].pages);
  } else {
    doSearch();
  }
}

function doSearch() {
  state.keyword = $('searchInput').value.trim();
  if (state.cat === 'gb') return searchGb();
  if (state.cat === 'hb' || state.cat === 'db') return searchPlatformList();
  if (state.cat === 'tb') return searchTb();
  if (state.cat === 'qb') return searchQb();
  openPlatformQuery();
}

function setQbState(on) {
  const el = $('qbState');
  if (!el) return;
  el.textContent = on ? '已登录' : '未登录';
  el.classList.toggle('on', on);
}

async function initQbAccount() {
  try {
    const acc = await window.api.qbAccount();
    if (acc) {
      $('qbUser').value = acc.username || '';
      $('qbPass').value = acc.password || '';
      $('qbRemember').checked = !!acc.remember;
    }
    const st = await window.api.qbStatus();
    setQbState(!!(st && st.loggedIn));
  } catch (err) {
    /* 未登录不影响主功能 */
  }
}

async function doQbLogin() {
  const username = $('qbUser').value.trim();
  const password = $('qbPass').value;
  const remember = $('qbRemember').checked;
  const btn = $('qbLoginBtn');
  btn.disabled = true;
  btn.textContent = '登录中…';
  showToast('请在弹出窗口中完成验证码');
  let ok = false;
  try {
    const r = await window.api.qbLogin({ username, password, remember });
    ok = !!(r && r.loggedIn);
    if (ok) {
      setQbState(true);
      showToast('登录成功，登录状态已保存');
    } else {
      showToast('未完成登录');
    }
  } catch (err) {
    showToast(errorText(err), 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '登录';
  }
  return ok;
}

function bindEvents() {
  $('qbLoginBtn').addEventListener('click', doQbLogin);
  $('qbRegBtn').addEventListener('click', () => window.api.qbRegister());

  $('searchBtn').addEventListener('click', () => {
    const s = state[state.cat];
    state.keyword = $('searchInput').value.trim();
    if (state.cat === 'gb' || state.cat === 'hb' || state.cat === 'db' || state.cat === 'tb' || state.cat === 'qb') {
      s.page = 1;
      s.loaded = false;
    }
    doSearch();
  });

  $('searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('searchBtn').click();
  });
  $('probeBtn').addEventListener('click', runProbe);
  $('searchInput').addEventListener('input', () => {
    $('clearBtn').style.display = $('searchInput').value ? 'block' : 'none';
  });
  $('clearBtn').addEventListener('click', () => {
    $('searchInput').value = '';
    $('clearBtn').style.display = 'none';
    $('searchInput').focus();
  });

  document.querySelectorAll('#cats .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchCat(btn.dataset.cat));
  });

  document.querySelectorAll('#gbTypes .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#gbTypes .chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.gb.type = btn.dataset.type;
      state.gb.page = 1;
      state.gb.loaded = false;
      searchGb();
    });
  });

  $('statusFilter').addEventListener('change', (e) => {
    const cat = state.cat;
    if (cat === 'gb' || cat === 'hb' || cat === 'db') {
      state[cat].status = e.target.value;
      state[cat].page = 1;
      state[cat].loaded = false;
      doSearch();
    }
  });

  $('sortFilter').addEventListener('change', (e) => {
    state.gb.sort = e.target.value;
    state.gb.page = 1;
    state.gb.loaded = false;
    if (state.cat === 'gb') searchGb();
  });

  $('prevBtn').addEventListener('click', () => {
    const s = state[state.cat];
    if (!s || s.page <= 1) return;
    s.page--;
    doSearch();
    document.querySelector('.content').scrollTop = 0;
  });
  $('nextBtn').addEventListener('click', () => {
    const s = state[state.cat];
    if (!s || s.page >= s.pages) return;
    s.page++;
    doSearch();
    document.querySelector('.content').scrollTop = 0;
  });
  $('firstBtn').addEventListener('click', () => {
    const s = state[state.cat];
    if (!s || s.page <= 1) return;
    s.page = 1;
    doSearch();
    document.querySelector('.content').scrollTop = 0;
  });
  $('lastBtn').addEventListener('click', () => {
    const s = state[state.cat];
    if (!s || s.page >= s.pages) return;
    s.page = s.pages;
    doSearch();
    document.querySelector('.content').scrollTop = 0;
  });
  $('pageInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      jumpToPage();
    }
  });
  $('pageInput').addEventListener('blur', jumpToPage);
  $('failClose').addEventListener('click', hideFailures);

  $('pfOpen').addEventListener('click', openPlatformQuery);
  $('pfBrowser').addEventListener('click', () => window.api.openExternal(platformUrl()));

  $('checkAll').addEventListener('change', (e) => {
    const rows = state.currentRows || [];
    rows.forEach((r) => {
      if (e.target.checked) {
        state.selection.add(r.id);
        state.selectedMap.set(r.id, r);
      } else {
        state.selection.delete(r.id);
        state.selectedMap.delete(r.id);
      }
    });
    renderRows(rows);
  });

  $('batchBtn').addEventListener('click', () => {
    if (!state.selection.size) {
      showToast('请先勾选要下载的标准', 'error');
      return;
    }
    const items = [...state.selectedMap.values()].map((r) => ({
      id: r.id,
      standard_no: r.standard_no,
      cn_name: r.cn_name,
    }));
    runBatch({ kind: state.cat, items });
  });

  $('allBtn').addEventListener('click', () => {
    if (!window.confirm('将按当前搜索条件下载全部结果（最多 200 条），是否继续？')) return;
    runBatch({
      kind: state.cat,
      all: true,
      keyword: state.keyword,
      status: state[state.cat].status || '',
    });
  });

  $('cancelBtn').addEventListener('click', () => {
    window.api.batchCancel();
  });

  $('pathChoose').addEventListener('click', async () => {
    try {
      const r = await window.api.chooseDownloadDir();
      if (r && r.ok) {
        $('pathValue').textContent = shortenPath(r.dir);
        $('pathValue').title = r.dir;
        showToast('下载目录已更新');
      }
    } catch (err) {
      showToast(errorText(err), 'error');
    }
  });

  $('pathOpen').addEventListener('click', () => {
    window.api.openDownloadDir();
  });

  $('drawerClose').addEventListener('click', closeDrawer);
  $('overlay').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
  });
}

window.api.onBatchProgress((d) => {
  $('progressWrap').classList.remove('hidden');
  if (d.stage === 'collect') {
    $('progressText').textContent = d.label || '正在获取结果列表…';
    return;
  }
  const pct = d.total ? Math.round((d.done / d.total) * 100) : 0;
  $('progressFill').style.width = pct + '%';
  if (d.stage === 'done') {
    $('progressText').textContent = `完成：成功 ${d.ok} 份，失败 ${d.fail} 份`;
  } else {
    $('progressText').textContent = `正在下载 ${d.done + 1}/${d.total}：${d.label}（成功 ${d.ok}，失败 ${d.fail}）`;
  }
});

window.api.onFileSaved((p) => {
  const name = p ? String(p).split(/[\\/]/).pop() : '文件';
  showToast('已下载：' + name);
});

window.api.onUpdateStatus((d) => {
  if (d && d.type === 'available') {
    showToast(`发现新版本 v${d.version}，正在后台下载…`);
  }
});

bindEvents();
loadDownloadDir();
initQbAccount();
switchCat('gb');

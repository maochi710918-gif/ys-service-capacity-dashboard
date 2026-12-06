/* =========================================================================
 * Excel 匯入：讀取所有工作表 → 依欄位對應表轉為資料模型 → 驗證
 * 瀏覽器（SheetJS 全域 XLSX）與 Node（tools/build-data.js）共用此檔。
 * ========================================================================= */
(function (root) {
  const CFG = root.APP_CONFIG || (typeof require !== 'undefined' ? require('./config.js') : null);

  const clean = (s) => String(s == null ? '' : s).replace(/[\r\n\s]+/g, '').trim();
  const isBlank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

  function sheetRows(XLSX, ws) {
    return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true });
  }

  /** 解析單一工作表：找出表頭列（第一欄 = headerKey），回傳物件陣列 */
  function parseTable(XLSX, wb, sheetName, spec, report) {
    const ws = wb.Sheets[sheetName];
    if (!ws) { (spec.optional ? report.warnings : report.errors).push({ sheet: sheetName, msg: '缺少工作表「' + sheetName + '」' }); return []; }
    const rows = sheetRows(XLSX, ws);
    const hIdx = rows.findIndex((r) => r && clean(r[0]) === clean(spec.headerKey));
    if (hIdx < 0) { report.errors.push({ sheet: sheetName, msg: '找不到表頭列（第一欄應為「' + spec.headerKey + '」）' }); return []; }
    const header = rows[hIdx].map(clean);
    const colIndex = {};
    const mapClean = {};
    const aliases = (CFG.FIELD_ALIASES || {})[sheetName] || {};
    Object.keys(spec.cols).forEach((k) => { mapClean[clean(k)] = spec.cols[k]; });
    Object.keys(aliases).forEach((k) => { mapClean[clean(k)] = aliases[k]; });
    header.forEach((h, i) => { if (h && mapClean[h] && colIndex[mapClean[h]] === undefined) colIndex[mapClean[h]] = i; });
    // 月份標記欄名（如「9月營收目標」→「11月營收目標」、「1–9月累積…」→「1–11月累積…」）：以月份不拘方式比對，避免每月改欄名就失效
    const mnorm = (s) => s.replace(/\d{1,2}(?=月)/g, '#');
    const mapNorm = {}; Object.keys(mapClean).forEach((k) => { const n = mnorm(k); if (n !== k && mapNorm[n] === undefined) mapNorm[n] = mapClean[k]; });
    header.forEach((h, i) => { if (!h || mapClean[h]) return; const k = mapNorm[mnorm(h)]; if (k && colIndex[k] === undefined) { colIndex[k] = i; mapClean[h] = k; } });
    // 必要欄位
    spec.required.forEach((req) => {
      if (colIndex[mapClean[clean(req)]] === undefined) report.errors.push({ sheet: sheetName, msg: '缺少必要欄位「' + req + '」' });
    });
    // 欄位名稱檢查：對應表中有但檔案中沒有
    Object.keys(spec.cols).forEach((k) => {
      if (colIndex[spec.cols[k]] === undefined && spec.required.indexOf(k) < 0) report.warnings.push({ sheet: sheetName, msg: '欄位「' + k.replace(/\n/g, '') + '」未找到，該指標將顯示「資料未提供」' });
    });
    // 記錄實際表頭名稱（供畫面欄名與欄位存在判斷）
    report.headers = report.headers || {};
    const hm = report.headers[sheetName] = {};
    rows[hIdx].forEach((h, i) => { const k = mapClean[clean(h)]; if (k && colIndex[k] === i) hm[k] = String(h).replace(/\n/g, ''); });
    // 欄位群組（表頭上一列，如「01｜基本資料與狀態」）與 Excel 欄位順序
    report.groups = report.groups || {}; report.order = report.order || {};
    const grow = hIdx > 0 ? rows[hIdx - 1] || [] : [];
    const isGroupRow = grow.filter((c) => typeof c === 'string' && /^\d{2}｜/.test(c)).length >= 3;
    report.order[sheetName] = Object.keys(colIndex).sort((a, b) => colIndex[a] - colIndex[b]);
    if (isGroupRow) { const gm = report.groups[sheetName] = {}; Object.keys(colIndex).forEach((k) => { const g = grow[colIndex[k]]; if (g) gm[k] = String(g).trim(); }); }
    const out = [];
    for (let r = hIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || isBlank(row[0])) continue;
      const o = { _row: r + 1 };
      Object.keys(colIndex).forEach((key) => {
        let v = row[colIndex[key]];
        if (isBlank(v)) v = null;
        else if (typeof v === 'string') { v = v.trim(); if (/^-?\d+(\.\d+)?(e-?\d+)?$/i.test(v) && key !== 'name' && key !== 'month') v = Number(v); }
        o[key] = v;
      });
      out.push(o);
    }
    return out;
  }

  function normMonth(v) {
    if (v == null) return null;
    if (typeof v === 'number') { // Excel 日期序號
      const d = new Date(Math.round((v - 25569) * 86400 * 1000));
      return d.getUTCFullYear() + '/' + String(d.getUTCMonth() + 1).padStart(2, '0');
    }
    const m = String(v).match(/(\d{4})\D?(\d{1,2})/);
    return m ? m[1] + '/' + m[2].padStart(2, '0') : null;
  }

  /** 讀「綜合戰力指數」工作表中的權重，作為系統預設 */
  function parseWeights(XLSX, wb, report) {
    const ws = wb.Sheets['綜合戰力指數'];
    if (!ws) { report.warnings.push({ sheet: '綜合戰力指數', msg: '缺少權重工作表，沿用系統預設權重' }); return null; }
    const rows = sheetRows(XLSX, ws);
    const labelToKey = {};
    Object.keys(CFG.DEFAULT_CONFIG.dimensions).forEach((role) => {
      CFG.DEFAULT_CONFIG.dimensions[role].forEach((d) => { labelToKey[role + '|' + d.label] = d.key; });
    });
    const res = { SA: {}, CA: {} };
    let cur = null;
    rows.forEach((r) => {
      if (!r) return;
      const a = clean(r[0]);
      if (a === '服專') cur = 'SA'; else if (a === '出納') cur = 'CA'; else if (a) cur = null;
      if (cur && typeof r[2] === 'number') {
        const k = labelToKey[cur + '|' + clean(r[1])];
        if (k) res[cur][k] = r[2];
      }
    });
    return res;
  }

  /** 讀「人才九宮格」工作表（供核對） */
  function parseGridSheet(XLSX, wb) {
    const ws = wb.Sheets['人才九宮格'];
    if (!ws) return null;
    const rows = sheetRows(XLSX, ws);
    const res = { SA: {}, CA: {} };
    let cur = null;
    rows.forEach((r) => {
      if (!r) return;
      const a = clean(r[0]);
      if (a.indexOf('服專人才九宮格') >= 0) cur = 'SA';
      if (a.indexOf('出納人才九宮格') >= 0) cur = 'CA';
      if (cur && ['高成熟', '中成熟', '發展期'].indexOf(a) >= 0) {
        [1, 2, 3].forEach((c) => {
          const m = String(r[c] || '').match(/^(.+?)｜(\d+)人/);
          if (m) res[cur][m[1]] = Number(m[2]);
        });
      }
    });
    return res;
  }

  /** 讀「管理總覽」核心數字（供核對） */
  function parseOverview(XLSX, wb) {
    const ws = wb.Sheets['管理總覽'];
    if (!ws) return null;
    const rows = sheetRows(XLSX, ws);
    const ref = {};
    for (let i = 0; i < rows.length - 1; i++) {
      const r = rows[i] || [], n = rows[i + 1] || [];
      r.forEach((h, c) => { if (typeof h === 'string' && typeof n[c] === 'number') ref[clean(h)] = n[c]; });
    }
    const note = rows[1] && rows[1][0];
    const monthly = [];
    const seenM = {};
    rows.forEach((r) => { const m = r && String(r[0] || '').trim(); if (r && /^\d{4}\/\d{2}$/.test(m) && typeof r[1] === 'number' && !seenM[m]) { seenM[m] = 1; monthly.push({ month: m, cars: r[1], revenue: r[2], orders: r[3] }); } });
    return { ref, note: note || '', monthly };
  }

  /** 主流程：workbook → { model, report } */
  function parseWorkbook(XLSX, wb, fileName) {
    const report = { fileName: fileName || '', sheets: wb.SheetNames.slice(), errors: [], warnings: [], stats: {} };
    const M = CFG.FIELD_MAP;
    const saPeople = parseTable(XLSX, wb, '服專總覽', M['服專總覽'], report);
    const caPeople = parseTable(XLSX, wb, '出納總覽', M['出納總覽'], report);
    const saMonthly = parseTable(XLSX, wb, '服專月度明細', M['服專月度明細'], report);
    const caMonthly = parseTable(XLSX, wb, '出納月度明細', M['出納月度明細'], report);
    const plants = parseTable(XLSX, wb, '服務廠量能', M['服務廠量能'], report);
    const plantMonthly = parseTable(XLSX, wb, '廠別月度量能', M['廠別月度量能'], report);
    const checks = parseTable(XLSX, wb, '資料檢核', M['資料檢核'], report);
    const definitions = parseTable(XLSX, wb, '指標定義', M['指標定義'], report);
    const sources = parseTable(XLSX, wb, '資料來源', M['資料來源'], report);
    const solicit = parseTable(XLSX, wb, '招攬總覽', M['招攬總覽'], report);
    const monthlyPower = parseTable(XLSX, wb, '月度戰力', M['月度戰力'], report);
    const loadShare = parseTable(XLSX, wb, '廠內負荷分擔', M['廠內負荷分擔'], report);
    loadShare.forEach((r) => { r.month = normMonth(r.month); });
    // 廠內負荷摘要：期間＝單月（2026/MM）或累積列（如「1–11月累積」）
    const loadSummary = parseTable(XLSX, wb, '廠內負荷摘要', M['廠內負荷摘要'], report).filter((r) => r.plant && r.roleName);
    loadSummary.forEach((r) => { const m = /^\d{4}\D\d{1,2}$/.test(String(r.period).trim()) || typeof r.period === 'number' ? normMonth(r.period) : null; r.month = m; r.cum = !m; r.period = m || String(r.period).trim(); });
    monthlyPower.forEach((r) => { r.month = normMonth(r.month); });
    const weights = parseWeights(XLSX, wb, report);
    const gridRef = parseGridSheet(XLSX, wb);
    const overview = parseOverview(XLSX, wb);

    // 月份正規化 + 月份檢查
    [saMonthly, caMonthly, plantMonthly].forEach((arr, i) => {
      const nm = ['服專月度明細', '出納月度明細', '廠別月度量能'][i];
      arr.forEach((r) => {
        const m = normMonth(r.month);
        if (!m) report.errors.push({ sheet: nm, row: r._row, msg: '月份格式無法辨識：' + r.month });
        r.month = m;
      });
    });
    saPeople.forEach((p) => { p.role = 'SA'; });
    caPeople.forEach((p) => { p.role = 'CA'; });
    saMonthly.forEach((r) => { r.role = 'SA'; });
    caMonthly.forEach((r) => { r.role = 'CA'; });

    // 重複資料檢查
    const dup = (arr, keyFn, sheet) => {
      const seen = {};
      arr.forEach((r) => {
        const k = keyFn(r);
        if (/undefined|null/.test(k)) return;
        if (seen[k]) report.warnings.push({ sheet, row: r._row, msg: '重複資料：' + k + '（首次出現於第' + seen[k] + '列）' });
        else seen[k] = r._row;
      });
    };
    dup(saPeople, (r) => r.name, '服專總覽');
    dup(caPeople, (r) => r.name, '出納總覽');
    dup(saMonthly, (r) => r.month + '｜' + r.name, '服專月度明細');
    dup(caMonthly, (r) => r.month + '｜' + r.name, '出納月度明細');

    // 空值檢查（必要欄位）
    const reqNull = (arr, spec, sheet) => {
      arr.forEach((r) => {
        spec.required.forEach((req) => {
          const k = spec.cols[req];
          if (r[k] == null && !(sheet.indexOf('總覽') >= 0 && ['license', 'years'].indexOf(k) >= 0 && r.status !== '現行'))
            report.warnings.push({ sheet, row: r._row, msg: '必要欄位「' + req + '」空值' + (r.name ? '（' + r.name + '）' : '') });
        });
      });
    };
    reqNull(saPeople, M['服專總覽'], '服專總覽');
    reqNull(caPeople, M['出納總覽'], '出納總覽');

    // 最新廠別 vs 實際廠別
    const mismatch = [];
    saMonthly.concat(caMonthly).forEach((r) => {
      if (r.latestPlant && r.actualPlant && r.latestPlant !== r.actualPlant)
        mismatch.push({ role: r.role, name: r.name, month: r.month, latest: r.latestPlant, actual: r.actualPlant });
    });

    const months = Array.from(new Set(saMonthly.concat(caMonthly).map((r) => r.month).filter(Boolean))).sort();
    report.stats = {
      saPeople: saPeople.length, caPeople: caPeople.length,
      saMonthly: saMonthly.length, caMonthly: caMonthly.length,
      plants: plants.length, plantMonthly: plantMonthly.length,
      checks: checks.length, months, plantMismatch: mismatch.length
    };
    report.affectedMonths = months;
    report.affectedPeople = Array.from(new Set(saPeople.concat(caPeople).map((p) => p.name)));

    const model = {
      meta: { fileName: fileName || '', importedAt: new Date().toISOString(), note: overview ? overview.note : '', months,
        version: (() => { const m = String(fileName || '').match(/(\d{4}\.\d{1,2}\.\d{1,2})版?\s*(v\d+)?/i); return m ? m[1] + (m[2] ? ' ' + m[2] : '') : ''; })(), baseDate: '9/30' },
      saPeople, caPeople, saMonthly, caMonthly, plants, plantMonthly, checks, definitions, sources, solicit, monthlyPower, loadShare, loadSummary,
      headers: report.headers || {}, groups: report.groups || {}, order: report.order || {}, excelWeights: weights, gridRef, overviewRef: overview ? overview.ref : {}, overviewMonthly: overview ? overview.monthly : [], plantMismatch: mismatch
    };
    return { model, report };
  }

  /** CRM 查詢結果（去識別化）：顧客保留率用。只保留分析所需欄位，不含聯絡資料。 */
  const CRM_COLS = {
    '識別碼': 'id', '最近服務廠': 'plant', '服務專員': 'advisor', '最近回廠': 'lastVisit', '未回廠天數': 'days', '回廠類別': 'type',
    '定保頻率': 'freq', '一年定保次數': 'pmCount', '車型': 'model', '車齡': 'carAge', '最新里程': 'mileage', '縣市': 'city',
    '車主授權狀態': 'consent', '勿擾': 'dnd', '建議行動': 'action', '保固狀態': 'warranty', '近三月消費': 'spend3m'
  };
  function parseCrm(XLSX, wb, fileName, queryDate) {
    const report = { fileName, errors: [], warnings: [] };
    const name = wb.SheetNames.find((n) => /查詢結果/.test(n)) || wb.SheetNames[0];
    const rows = sheetRows(XLSX, wb.Sheets[name]);
    const hIdx = rows.findIndex((r) => r && r.some((c) => clean(c) === '識別碼'));
    if (hIdx < 0) { report.errors.push({ sheet: name, msg: '找不到「識別碼」表頭' }); return { rows: [], report }; }
    const head = rows[hIdx].map(clean), idx = {};
    Object.keys(CRM_COLS).forEach((h) => { const i = head.indexOf(clean(h)); if (i >= 0) idx[CRM_COLS[h]] = i; });
    ['id', 'plant', 'advisor'].forEach((k) => { if (idx[k] === undefined) report.errors.push({ sheet: name, msg: '缺少必要欄位：' + Object.keys(CRM_COLS).find((h) => CRM_COLS[h] === k) }); });
    if (idx.lastVisit === undefined && idx.days === undefined) report.errors.push({ sheet: name, msg: '缺少「最近回廠」或「未回廠天數」' });
    const q = new Date(queryDate + 'T00:00:00');
    const toDate = (v) => { if (v == null || v === '') return null; if (typeof v === 'number') return new Date(Math.round((v - 25569) * 86400 * 1000)); const d = new Date(String(v).replace(/\//g, '-') + 'T00:00:00'); return isNaN(d) ? null : d; };
    const out = [], seen = {};
    for (let r = hIdx + 1; r < rows.length; r++) {
      const row = rows[r]; if (!row || isBlank(row[idx.id])) continue;
      const o = {};
      Object.keys(idx).forEach((k) => { let v = row[idx[k]]; if (isBlank(v)) v = null; else if (typeof v === 'string') v = v.trim(); o[k] = v; });
      const lv = toDate(o.lastVisit);
      if (lv) o.lastVisit = lv.toISOString().slice(0, 10);
      if (o.days == null && lv) o.days = Math.round((q - lv) / 86400000);
      if (o.days == null) report.warnings.push({ row: r + 1, msg: o.id + ' 無最近回廠日期' });
      if (seen[o.id]) { report.warnings.push({ row: r + 1, msg: '識別碼重複：' + o.id }); continue; }
      seen[o.id] = 1; out.push(o);
    }
    return { rows: out, report };
  }

  /** 接待保留率（服專定保保留率）：服專×服務廠明細＋廠合計＋經銷商合計 */
  const RET_COLS = {
    '經銷商': 'dealer', '廠代碼': 'code', '服務廠': 'plant', 'CY25最後定保服專': 'advisor', 'UIO數': 'uio', '定保次數': 'pmCount',
    '定保總金額(應付)': 'pmAmount', '維修次數': 'repairCount', '自費總金額(含定保)': 'selfAmount', '自費次數': 'selfCount', '定保單台': 'pmPerCar',
    '廠定保單台': 'plantPmPerCar', '服專定保單台vs.廠': 'pmPerCarVsPlant', 'CY26對象': 'target', '服專定保保留率': 'rate', '廠定保保留率': 'plantRate',
    '服專定保流失率': 'churn', '有效服專': 'valid', '服專保留率vs.廠': 'vsPlant', '服專保留率NG判斷': 'ng', '備註': 'note'
  };
  function parseRetention(XLSX, wb, fileName) {
    const report = { fileName, errors: [], warnings: [] };
    const name = wb.SheetNames[0];
    const rows = sheetRows(XLSX, wb.Sheets[name]);
    const hIdx = rows.findIndex((r) => r && r.some((c) => clean(c) === '服專定保保留率'));
    if (hIdx < 0) { report.errors.push({ sheet: name, msg: '找不到「服專定保保留率」表頭' }); return { advisors: [], plants: [], dealers: [], report }; }
    const head = rows[hIdx].map(clean), idx = {};
    Object.keys(RET_COLS).forEach((h) => { const i = head.indexOf(clean(h)); if (i >= 0) idx[RET_COLS[h]] = i; });
    ['dealer', 'code', 'advisor', 'rate', 'plantRate', 'target'].forEach((k) => { if (idx[k] === undefined) report.errors.push({ sheet: name, msg: '缺少欄位：' + Object.keys(RET_COLS).find((h) => RET_COLS[h] === k) }); });
    // 定義列（例：有效服專門檻、NG 門檻）
    const defs = rows.slice(0, hIdx + 1).map((r) => (r || []).filter((c) => typeof c === 'string' && /定義/.test(c)).join('')).filter(Boolean).join('');
    const params = (rows[hIdx - 1] || []).filter((c) => typeof c === 'number');
    const advisors = [], plants = [], dealers = [];
    let lastPlant = {};
    for (let r = hIdx + 1; r < rows.length; r++) {
      const row = rows[r]; if (!row) continue;
      const o = {};
      Object.keys(idx).forEach((k) => { let v = row[idx[k]]; if (isBlank(v)) v = null; else if (typeof v === 'string') v = v.trim(); o[k] = v; });
      if (!o.dealer && !o.code && !o.advisor) continue;
      if (o.dealer && /合計/.test(o.dealer)) { o.dealer = o.dealer.replace(/\s*合計/, ''); dealers.push(o); continue; }
      if (o.code && /合計/.test(o.code)) { o.code = o.code.replace(/\s*合計/, ''); o.plant = lastPlant[o.code] || o.plant; plants.push(o); continue; }
      if (!o.advisor) { report.warnings.push({ row: r + 1, msg: '缺服專姓名' }); continue; }
      lastPlant[o.code] = o.plant;
      o.ng = o.ng === 'NG'; o.valid = o.valid === '有效服專';
      advisors.push(o);
    }
    return { advisors, plants, dealers, defs, params, report };
  }

  const api = { parseWorkbook, normMonth, parseCrm, parseRetention };
  root.Importer = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);

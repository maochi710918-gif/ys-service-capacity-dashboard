/* =========================================================================
 * 廠內實際承接與負荷分擔（2026年11月版：負荷分擔修正版）
 *  資料：「廠內負荷分擔」明細（月份＋實際服務廠＋服務業務＋姓名）、「廠內負荷摘要」（期間＋實際服務廠＋服務業務）
 *  ・個人實績歸本人；廠內分擔歸當月實際服務廠；歷史承接者（主管、其他職務、跨廠、已離職）全部保留
 *  ・個人廠內占比＝本人該廠當月承接量 ÷ 同月同廠同業務所有承接者工作量合計（非現職人數、非去重量）
 *  ・全體承接工作量與全廠去重量並列，不互相替代
 *  ・職務分類（專職／主管／其他職務／待核）與跨廠支援是兩個不同屬性，占比不可相加
 *  ・人數：單月＝當月承接量>0人數；跨月＝各月人數加總（人月），不等於全職編制
 *  ・個人整體日均：本人當月跨廠合計 ÷ 公司基準工作天數；跨廠時工作天數每月只計一次
 *  ・專職標準（服專 11.5 台／日、出納 23 張／日）只對專職承接者比較；主管與其他職務不以專職標準判定
 * ========================================================================= */
(function (root) {
  const { Store, UI, Engine } = root; const S = Store.S;
  const { F, esc, nn, kpi, table, chart, card, C } = UI; const sum = Engine.sum;
  const RN = (r) => (r === 'SA' ? '服專' : '出納');
  const UNIT = (r) => (r === 'SA' ? '台' : '張');
  const STD = { SA: 11.5, CA: 23 };
  const CATS = [['Pro', '專職'], ['Mgr', '主管'], ['Other', '其他職務'], ['Pend', '待核職務']];
  const CLS_KEY = (c) => (/^專職/.test(c || '') ? 'Pro' : c === '主管' ? 'Mgr' : c === '其他職務' ? 'Other' : 'Pend');
  const CAT_COLOR = () => ({ Pro: C.navy, Mgr: C.amber, Other: C.teal, Pend: C.gray });
  const isPro = (c) => /^專職/.test(c || '');
  const share = (a, b) => (nn(a) && b ? a / b : null);          // 分母為0或缺 → 不顯示為0%

  /* 權限：沿用既有人員查詢權限（廠長＝本廠、個人＝本人） */
  function scopeRow(r, role) {
    const sc = Store.perm().scope;
    if (sc === 'plant') return !S.user.plant || r.plant === S.user.plant;
    if (sc === 'self') return (role + ':' + r.name) === S.user.self;
    return true;
  }
  const allRows = (role) => (S.model.loadShare || []).filter((r) => r.roleName === RN(role));
  /** 期間內明細（全部承接者，不以現職名單篩選） */
  function rowsFor(D, role, opt) {
    opt = opt || {};
    return allRows(role).filter((r) => D.months.indexOf(r.month) >= 0 && (opt.ignorePlant || !S.filters.plant || r.plant === S.filters.plant) && (opt.noScope || scopeRow(r, role)));
  }

  /* ---------- 廠級摘要 ---------- */
  const NUMK = ['total', 'dedup', 'diff', 'nAll', 'nPro', 'nMgr', 'nOther', 'nPend', 'wPro', 'wMgr', 'wOther', 'wPend', 'cross', 'baseDays', 'plantDays'];
  /** 依所選月份彙整摘要：全期直接用累積列；子期間以單月列加總後重算占比（不平均各月占比） */
  function plantSummary(D, role) {
    const ls = (S.model.loadSummary || []).filter((r) => r.roleName === RN(role));
    const all = Store.allMonths(), full = D.months.length === all.length;
    const mon = ls.filter((r) => !r.cum && D.months.indexOf(r.month) >= 0);
    const plants = Array.from(new Set(ls.map((r) => r.plant)));
    const cumRow = (p) => ls.find((r) => r.cum && r.plant === p);
    return plants.map((p) => {
      const ms = mon.filter((r) => r.plant === p);
      let o;
      if (full && cumRow(p)) o = Object.assign({}, cumRow(p));
      else {
        o = { plant: p, roleName: RN(role), period: Store.monthLabel(D.months) };
        NUMK.forEach((k) => { const v = ms.map((r) => r[k]).filter(nn); o[k] = v.length ? sum(v) : null; });
        o.validMonths = ms.filter((r) => nn(r.total)).length;
        o.status = ms.length && ms.every((r) => r.status === '整併') ? '整併' : o.validMonths + '/' + D.months.length + '月';
      }
      CATS.forEach(([k]) => { o['s' + k] = share(o['w' + k], o.total); });
      o.crossShare = share(o.cross, o.total);
      o.merged = ms.some((r) => r.status === '整併');
      o.mergedMonths = ms.filter((r) => r.status === '整併').map((r) => Number(r.month.slice(5))).join('、');
      const pl = (S.model.plants || []).find((x) => x.plant === p);
      o.headcount = pl ? pl[role === 'SA' ? 'saCount' : 'caCount'] : null;
      o.histAvg = pl ? pl[role === 'SA' ? 'saAvgCars' : 'caAvgOrders'] : null;
      return o;
    }).filter((o) => (!S.filters.plant || o.plant === S.filters.plant) && scopeRow(o, role));
  }
  function monthTrend(D, role) {
    const ls = (S.model.loadSummary || []).filter((r) => r.roleName === RN(role) && !r.cum && D.months.indexOf(r.month) >= 0 && (!S.filters.plant || r.plant === S.filters.plant) && scopeRow(r, role));
    return D.months.map((m) => { const rs = ls.filter((r) => r.month === m); const o = { m };
      ['total', 'dedup', 'cross', 'nAll'].concat(CATS.map(([k]) => 'w' + k)).forEach((k) => { const v = rs.map((r) => r[k]).filter(nn); o[k] = v.length ? sum(v) : null; }); return o; });
  }

  const GUIDE = (role) => '<div class="guide"><b>怎麼讀</b>' +
    '<span>① <b>全體承接工作量</b>＝每位承接者個人工作量加總；<b>全廠去重量</b>＝全廠不重複' + (role === 'SA' ? '車輛（同月同人同車去重）' : '工單（月份＋實際服務廠＋結帳人員＋完整工單號碼）') + '。同一' + (role === 'SA' ? '車' : '單') + '由不同人承接時各自計量，兩者並列、不互相替代；差額＝全體承接－去重。</span>' +
    '<span>② <b>個人廠內占比</b>＝本人在該廠當月承接量 ÷ 同月同廠同業務所有承接者合計；分母不是現職人數。</span>' +
    '<span>③ <b>職務分類</b>（專職／主管／其他職務／待核）合計＝100%；<b>跨廠支援</b>是另一個屬性，跨廠者可能是專職或主管，占比不可與職務分類相加。</span>' +
    '<span>④ <b>人數</b>：單月＝當月有承接量者；跨月＝各月人數加總（<b>人月</b>），不是不重複人數。主管與支援者人數<b>不等於全職編制</b>；無出勤工時資料，不推算全職投入人力。</span>' +
    '<span>⑤ <b>日均</b>為公司基準工作天數換算值，非實際出勤日均；專職標準 ' + STD[role] + ' ' + UNIT(role) + '／日只比較專職承接者。</span></div>';

  function renderPlantSummary(el, D, role) {
    const rows = plantSummary(D, role), tr = monthTrend(D, role), u = UNIT(role), col = CAT_COLOR();
    const tot = (k) => { const v = rows.map((r) => r[k]).filter(nn); return v.length ? sum(v) : null; };
    const T = { total: tot('total'), dedup: tot('dedup'), cross: tot('cross'), nAll: tot('nAll'), wMgr: tot('wMgr'), wOther: tot('wOther'), wPro: tot('wPro'), head: tot('headcount') };
    const id = 'ps' + role;
    el.innerHTML = GUIDE(role) +
      '<div class="kpis">' +
      kpi({ noPrev: true, label: RN(role) + '全體承接量（' + u + '）', value: T.total, light: 'blue', cur: T.dedup, curFmt: F.int, curLabel: '全廠去重量', company: nn(T.total) && nn(T.dedup) ? T.total - T.dedup : null, companyLabel: '差額', companyFmt: F.int }) +
      kpi({ noPrev: true, label: '專職承接占比', value: share(T.wPro, T.total), fmt: F.pct, light: 'blue', cur: T.wPro, curFmt: F.int, curLabel: '專職承接量' }) +
      kpi({ noPrev: true, label: '主管承接占比', value: share(T.wMgr, T.total), fmt: F.pct, light: 'blue', cur: T.wMgr, curFmt: F.int, curLabel: '主管承接量' }) +
      kpi({ noPrev: true, label: '其他職務承接占比', value: share(T.wOther, T.total), fmt: F.pct, light: 'blue', cur: T.wOther, curFmt: F.int, curLabel: '其他職務承接量' }) +
      kpi({ noPrev: true, label: '跨廠支援占比（另一屬性）', value: share(T.cross, T.total), fmt: F.pct, light: 'blue', cur: T.cross, curFmt: F.int, curLabel: '跨廠支援量' }) +
      kpi({ noPrev: true, label: '實際承接' + (D.months.length > 1 ? '人月' : '人數'), value: T.nAll, light: 'blue', cur: T.head, curFmt: F.int, curLabel: '現職編制（人）' }) + '</div>' +
      '<div class="grid g2" style="margin-top:12px">' +
      card('各廠承接結構（職務分類占比）', '<div class="chart tall" id="' + id + 'a"></div>', { sub: '堆疊＝100%；跨廠支援另見明細' }) +
      card('各月承接趨勢', '<div class="chart tall" id="' + id + 'b"></div>', { sub: '堆疊長條＝各分類承接量；線＝全廠去重量' }) + '</div><div style="height:12px"></div>' +
      card('廠級承接摘要（' + Store.monthLabel(D.months) + '）', '<div id="' + id + 't"></div>', { flush: true, tools: UI.exportBtns(id + 't'), sub: '缺資料留白；民權 7 月起整併；分母為 0 時占比留白' });
    const srt = rows.filter((r) => nn(r.total) && r.total > 0).sort((a, b) => (a.sPro || 0) - (b.sPro || 0));
    chart(el.querySelector('#' + id + 'a'), { tooltip: { trigger: 'axis', valueFormatter: (v) => nn(v) ? v.toFixed(1) + '%' : '—' }, legend: { data: CATS.map((c) => c[1]) }, grid: { left: 70, right: 20, top: 30, bottom: 20 },
      xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } }, yAxis: { type: 'category', data: srt.map((r) => r.plant) },
      series: CATS.map(([k, n]) => ({ name: n, type: 'bar', stack: 's', barMaxWidth: 16, itemStyle: { color: col[k] }, data: srt.map((r) => nn(r['s' + k]) ? +(r['s' + k] * 100).toFixed(1) : 0) })) });
    chart(el.querySelector('#' + id + 'b'), { tooltip: { trigger: 'axis' }, legend: { data: CATS.map((c) => c[1]).concat(['全廠去重量']) }, grid: { left: 56, right: 20, top: 30, bottom: 24 },
      xAxis: { type: 'category', data: tr.map((t) => Number(t.m.slice(5)) + '月') }, yAxis: { type: 'value', name: u },
      series: CATS.map(([k, n]) => ({ name: n, type: 'bar', stack: 't', barMaxWidth: 26, itemStyle: { color: col[k] }, data: tr.map((t) => t['w' + k]) }))
        .concat([{ name: '全廠去重量', type: 'line', data: tr.map((t) => t.dedup), itemStyle: { color: C.red }, symbolSize: 6 }]) });
    const G = (g) => ({ group: g });
    const cols = [{ key: 'plant', label: '實際服務廠', sticky: true, group: '服務廠' }, { key: 'headcount', label: '現職編制', num: true, fmt: F.int, group: '服務廠' },
      { key: 'histAvg', label: '現行' + RN(role) + '個人歷史月均' + (role === 'SA' ? '接車' : '結帳'), num: true, fmt: F.d1, group: '服務廠' },
      { key: 'nAll', label: '實際承接' + (D.months.length > 1 ? '人月' : '人數'), num: true, fmt: F.int, group: '承接量' },
      { key: 'total', label: '全體承接量', num: true, fmt: F.int, group: '承接量' }, { key: 'dedup', label: '全廠去重量', num: true, fmt: F.int, group: '承接量' }, { key: 'diff', label: '差額', num: true, fmt: F.int, group: '承接量' }];
    CATS.forEach(([k, n]) => cols.push({ key: 'n' + k, label: '人／人月', num: true, fmt: F.int, group: n }, { key: 'w' + k, label: '承接量', num: true, fmt: F.int, group: n }, { key: 's' + k, label: '占比', num: true, fmt: F.pct, group: n }));
    cols.push({ key: 'cross', label: '跨廠支援量', num: true, fmt: F.int, group: '跨廠支援（另一屬性）' }, { key: 'crossShare', label: '占比', num: true, fmt: F.pct, group: '跨廠支援（另一屬性）' },
      { key: 'validMonths', label: '有效月份', num: true, fmt: F.int, group: '資料涵蓋' }, { key: 'status', label: '資料狀態', html: (r) => r.merged && r.status !== '整併' ? esc(r.status) + '（' + r.mergedMonths + '月整併）' : esc(r.status || '—'), group: '資料涵蓋' });
    const t = table(el.querySelector('#' + id + 't'), { columns: cols, rows, sortKey: 'total', groupOf: (c) => c.group });
    UI.bindExport(el, id + 't', RN(role) + '_廠級承接摘要', t);
  }

  /* ---------- 服專／出納分析：廠內實際承接分擔（所有實際承接者） ---------- */
  const shState = { SA: { cat: '' }, CA: { cat: '' } };
  function aggPeople(rs) {
    const by = {};
    rs.forEach((r) => {
      const k = r.plant + '|' + r.name;
      const o = by[k] = by[k] || { plant: r.plant, name: r.name, work: 0, plantTotal: 0, months: new Set(), titles: [], cls: {}, attr: {}, roster: new Set() };
      if (nn(r.work)) o.work += r.work; if (nn(r.plantTotal)) o.plantTotal += r.plantTotal;
      o.months.add(r.month); if (r.title && o.titles.indexOf(r.title) < 0) o.titles.push(r.title);
      o.cls[r.cls || '待核職務'] = (o.cls[r.cls || '待核職務'] || 0) + (r.work || 0); o.attr[r.supportAttr || '—'] = (o.attr[r.supportAttr || '—'] || 0) + (r.work || 0);
      if (r.rosterStatus) o.roster.add(r.rosterStatus);
    });
    return Object.values(by).map((o) => {
      const top = (m) => Object.keys(m).sort((a, b) => m[b] - m[a])[0];
      return Object.assign(o, { share: share(o.work, o.plantTotal), nMonths: o.months.size, title: o.titles.join('→'), clsMain: top(o.cls), clsAll: Object.keys(o.cls).join('／'), attrMain: top(o.attr), attrAll: Object.keys(o.attr).join('／'), rosterAll: Array.from(o.roster).join('；') });
    });
  }
  function renderPlantShare(el, D, role) {
    const st = shState[role], rs = rowsFor(D, role);
    const people = aggPeople(rs).filter((o) => !st.cat || CLS_KEY(o.clsMain) === st.cat || Object.keys(o.cls).some((c) => CLS_KEY(c) === st.cat));
    const curNames = new Set((root.PX ? root.PX.current(D.P[role]) : []).map((p) => p.name));
    const cnt = (k) => aggPeople(rs).filter((o) => !k || Object.keys(o.cls).some((c) => CLS_KEY(c) === k)).length;
    const id = 'sh' + role;
    el.innerHTML = card('廠內實際承接分擔（所有實際承接者）', '<div class="grp-chips" id="' + id + 'c">' +
      [['', '全部'], ['Pro', '專職'], ['Mgr', '主管'], ['Other', '其他職務'], ['Pend', '待核職務']].map(([k, n]) => '<button data-k="' + k + '" class="' + (st.cat === k ? 'on' : '') + '">' + n + ' ' + cnt(k) + '</button>').join('') +
      '</div><div id="' + id + 't"></div>', { flush: true, tools: UI.exportBtns(id + 't'),
      sub: '來源：廠內負荷分擔（' + Store.monthLabel(D.months) + '）。含主管、其他職務、跨廠支援與已離職者；占比分母＝同月同廠同業務所有承接者合計。職稱依各月名冊，不回套最新職稱。' });
    el.querySelectorAll('#' + id + 'c button').forEach((b) => b.addEventListener('click', () => { st.cat = b.dataset.k; renderPlantShare(el, D, role); }));
    const t = table(el.querySelector('#' + id + 't'), { rows: people, sortKey: 'work', groupOf: (c) => c.group, columns: [
      { key: 'plant', label: '實際服務廠', group: '承接者' }, { key: 'name', label: '姓名', sticky: true, group: '承接者', html: (o) => { const id2 = role + ':' + o.name; return curNames.has(o.name) ? '<span class="name-link" data-id="' + esc(id2) + '">' + esc(o.name) + '</span>' : esc(o.name) + ' <span class="note">（未列現職' + RN(role) + '名單）</span>'; } },
      { key: 'title', label: '當月職稱（依名冊）', wrap: true, group: '承接者' }, { key: 'clsAll', label: '承接者分類', group: '承接者' }, { key: 'attrAll', label: '支援屬性', group: '承接者' },
      { key: 'work', label: '承接量（' + UNIT(role) + '）', num: true, fmt: F.int, group: '廠內分擔' }, { key: 'plantTotal', label: '廠內同業務合計', num: true, fmt: F.int, group: '廠內分擔' },
      { key: 'share', label: '廠內占比', num: true, fmt: F.pct, group: '廠內分擔' }, { key: 'nMonths', label: '承接月數', num: true, fmt: F.int, group: '資料涵蓋' }, { key: 'rosterAll', label: '名冊核對狀態', wrap: true, group: '資料涵蓋' }] });
    el.querySelectorAll('#' + id + 't .name-link').forEach((n) => n.addEventListener('click', (e) => { e.stopPropagation(); root.App.openPerson(n.dataset.id); }));
    UI.bindExport(el, id + 't', RN(role) + '_廠內實際承接分擔', t);
  }

  /* ---------- 個人負荷 ---------- */
  function personLoad(p, D) {
    const rs = allRows(p.role).filter((r) => r.name === p.name && D.months.indexOf(r.month) >= 0);
    const byM = {};
    rs.forEach((r) => { const o = byM[r.month] = byM[r.month] || { month: r.month, work: 0, baseDays: r.baseDays, title: r.title, cls: r.cls, plants: [], roster: r.rosterStatus };
      if (nn(r.work)) o.work += r.work; o.plants.push(r.plant + (r.supportAttr === '跨廠支援' ? '（支援）' : '')); if (!o.baseDays && r.baseDays) o.baseDays = r.baseDays; });
    const months = Object.values(byM).sort((a, b) => (a.month < b.month ? -1 : 1));
    months.forEach((m) => { m.daily = m.baseDays ? m.work / m.baseDays : null; m.pro = isPro(m.cls); m.gap = m.pro && nn(m.daily) ? m.daily - STD[p.role] : null; m.rate = m.pro && nn(m.daily) ? m.daily / STD[p.role] : null; });
    const plants = aggPeople(rs).map((o) => Object.assign(o, { plantDaily: (() => { const ds = months.filter((m) => o.months.has(m.month)).map((m) => m.baseDays).filter(nn); return ds.length ? o.work / sum(ds) : null; })() }));
    // 個人整體日均：跨廠合計後 ÷ 同期公司基準工作天數（每月只計一次）
    const work = sum(months.map((m) => m.work)), days = sum(months.map((m) => m.baseDays || 0));
    const proMs = months.filter((m) => m.pro), proWork = sum(proMs.map((m) => m.work)), proDays = sum(proMs.map((m) => m.baseDays || 0));
    const daily = days ? work / days : null, proDaily = proDays ? proWork / proDays : null;
    const co = sum(allRows(p.role).filter((r) => D.months.indexOf(r.month) >= 0).map((r) => r.work || 0));
    return { months, plants, work, days, daily, proDaily, proMonths: proMs.length, gap: nn(proDaily) ? proDaily - STD[p.role] : null, rate: nn(proDaily) ? proDaily / STD[p.role] : null, std: STD[p.role], coTotal: co, coShare: share(work, co) };
  }
  function renderPerson(el, p, D) {
    const L = personLoad(p, D), u = UNIT(p.role);
    if (!L.months.length) { el.innerHTML = '<div class="note box" style="margin:12px">所選期間在「廠內負荷分擔」無承接紀錄。</div>'; return; }
    el.innerHTML = '<div class="kv" style="padding:12px 14px;grid-template-columns:170px 1fr">' +
      '<span>個人整體公司基準日均</span><span><b>' + F.d2(L.daily) + '</b> ' + u + '／日（' + F.int(L.work) + ' ' + u + ' ÷ ' + F.int(L.days) + ' 天；跨廠工作天數每月只計一次）</span>' +
      '<span>專職標準比較</span><span>' + (L.proMonths ? '專職月份 ' + L.proMonths + ' 個月：日均 ' + F.d2(L.proDaily) + '，標準 ' + L.std + '，差異 ' + (nn(L.gap) ? (L.gap > 0 ? '+' : '') + L.gap.toFixed(2) : '—') + '，達成 ' + F.pct(L.rate) : '無專職月份（主管／其他職務不以專職標準判定）') + '</span>' +
      '<span>公司同職務貢獻</span><span>' + F.pct(L.coShare) + '（公司' + RN(p.role) + '全體承接 ' + F.int(L.coTotal) + ' ' + u + '）</span></div>' +
      '<div id="plT"></div><div id="pmT" style="margin-top:8px"></div>';
    table(el.querySelector('#plT'), { footer: false, rows: L.plants, sortKey: 'work', columns: [{ key: 'plant', label: '實際服務廠' }, { key: 'attrAll', label: '支援屬性' },
      { key: 'work', label: '承接量（' + u + '）', num: true, fmt: F.int }, { key: 'plantTotal', label: '廠內同業務合計', num: true, fmt: F.int }, { key: 'share', label: '廠內占比', num: true, fmt: F.pct },
      { key: 'plantDaily', label: '分廠公司基準日均', num: true, fmt: F.d2 }, { key: 'nMonths', label: '月數', num: true, fmt: F.int }] });
    table(el.querySelector('#pmT'), { footer: false, rows: L.months, sortKey: 'month', sortDir: 1, columns: [{ key: 'month', label: '月份' }, { key: 'title', label: '當月職稱（依名冊）' }, { key: 'cls', label: '承接者分類' },
      { key: 'plants', label: '承接廠別', get: (m) => m.plants.join('、') }, { key: 'work', label: '跨廠合計', num: true, fmt: F.int }, { key: 'baseDays', label: '公司基準天數', num: true, fmt: F.int },
      { key: 'daily', label: '個人整體日均', num: true, fmt: F.d2 }, { key: 'gap', label: '日標準差異', num: true, fmt: (v) => nn(v) ? (v > 0 ? '+' : '') + v.toFixed(2) : '—', cls: (m, v) => nn(v) ? (v >= 0 ? 'cell-good' : 'cell-bad') : '' },
      { key: 'rate', label: '標準達成率', num: true, fmt: F.pct }, { key: 'roster', label: '名冊核對' }] });
  }

  root.LOADJ = { STD, rowsFor, plantSummary, renderPlantSummary, renderPlantShare, personLoad, renderPerson, GUIDE };
})(window);

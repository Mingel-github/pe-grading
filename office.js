'use strict';

const content = document.querySelector('#content');
const browserDemo = window.peWeb;
const callApi = browserDemo?.request || window.fetch.bind(window);
const notice = document.querySelector('#notice');
const statuses = { entered: '已录', absent: '缺考', makeup: '待补测', exempt: '免测' };
const kinds = { number: '分数或数值', count: '次数', time: '用时', hits: '命中球数' };
const labels = { pending: '仅记录，待设评分标准', direct: '直接作为得分', percent: '按命中率换算', gte: '达到阈值（数值越高越好）', lte: '不超过阈值（用时越短越好）' };
const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const state = { view: 'review', classroom: '', classEdit: '', selected: '', rules: null, pending: false, onlyIncomplete: false };
const displayNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4, useGrouping: false });
const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const options = (entries, selected) => entries.map(([id, name]) => `<option value="${safe(id)}"${id === selected ? ' selected' : ''}>${safe(name)}</option>`).join('');
const project = () => state.data.project;
const choices = () => project().classes.map(({ id, name }) => [id, name]);
const action = (id, label, style = '') => `<button type="button" class="button ${style}" data-action="${id}">${label}</button>`;
const scoreText = (score) => score == null ? '—' : displayNumber.format(score);

function show(message, error = false) {
  notice.textContent = message;
  notice.classList.toggle('error', error);
  notice.hidden = !message;
}

async function request(path, payload) {
  const response = await callApi(path, payload ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, revision: state.data.revision, courseId: state.data.courseId }),
  } : undefined);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '无法读取电脑端数据。');
  return data;
}

async function submit(path, payload, success) {
  if (state.pending) return;
  state.pending = true;
  try {
    const data = await request(path, payload);
    if (data.courseId !== state.data.courseId) clearCourseSelection();
    state.data = data;
    document.querySelector('#changed').hidden = true;
    const message = success(state.data);
    render();
    show(message);
  } catch (error) {
    show(error.message, true);
  } finally {
    state.pending = false;
  }
}

function heading(title, description, actions = '') {
  return `<header class="page-head"><div><h1>${title}</h1><p class="subtitle">${description}</p></div><div class="actions">${actions}</div></header>`;
}

function walk(node) {
  return [node, ...(node.children || []).flatMap(walk)];
}

function review() {
  const classes = project().classes;
  const classCount = classes.length;
  const totalPeople = classes.reduce((sum, group) => sum + group.students.length, 0);
  const complete = Object.values(state.data.results).flatMap(Object.values).filter((student) => student.total != null).length;
  const metrics = `<div class="metrics">${[['班级', classCount], ['学生', totalPeople], ['已算出总评', complete]].map(([label, amount]) => `<div class="metric"><span>${label}</span><strong>${amount}</strong></div>`).join('')}</div>`;
  const classroom = classes.find(({ id }) => id === state.classroom) || classes[0];
  const head = heading('成绩核对', safe(project().name) + ' · 已收到 ' + project().records.length + ' 条登记记录',
    (classroom?.students.length ? '<a class="button" href="preview.html" target="_blank" rel="noopener">手机 / 平板试录 ↗</a>' : '') +
    (classCount ? '<a class="button primary" href="/api/xlsx">下载 Excel</a>' : ''));
  if (!classCount) return `${head}<section class="card empty">
    <h2>从空白登分表开始</h2>
    <p class="hint">上传学校的 Excel 表，核对名单、项目和填表说明后保存。也可下载含虚构名单的样表试录。</p>
    <div class="actions">${action('open-scoresheet', '导入登分表', 'primary')}<a class="button" href="/api/template">下载空白样表</a>
    ${action('open-classes', '手动建班')}${action('demo', '载入演示')}</div></section>`;

  state.classroom = classroom.id;
  const results = state.data.results[classroom.id];
  const nodes = walk(project().rules).slice(1);
  const needsSetup = project().rules.pendingWeights || nodes.some(node => node.scoring?.type === 'pending');
  const originals = new Map(project().records.filter(row => row.classId === classroom.id).map(row => [JSON.stringify([row.studentId, row.itemId]), row]));
  const students = classroom.students.filter(({ id }) => !state.onlyIncomplete || results[id].total == null);
  const headers = nodes.map(({ name }) => `<th scope="col">${safe(name)}</th>`).join('');
  const rows = students.map(({ id, name }) => {
    const result = results[id];
    const issues = result.issues.length ? `<span class="badge warn" title="${safe(result.issues.join('；'))}">${result.issues.length} 项待看</span>` : '<span class="badge">齐全</span>';
    const cells = nodes.map(node => {
      const record = originals.get(JSON.stringify([id, node.id]));
      let raw = '';
      if (record) {
        const unit = node.kind === 'hits' ? '/' + node.max + ' 球' : (node.unit || '');
        raw = record.status === 'entered' ? String(record.value) + unit : statuses[record.status];
      }
      return `<td>${scoreText(result.scores[node.id])}${raw ? `<small class="raw">原始 ${safe(raw)}</small>` : ''}</td>`;
    }).join('');
    return `<tr><td>${safe(id)}</td><td>${safe(name)}</td><td><strong>${scoreText(result.total)}</strong></td><td>${issues}</td><td><button class="button small" data-edit-student="${safe(id)}">查看 / 编辑</button></td>${cells}</tr>`;
  }).join('');
  return `${head}${metrics}
    ${needsSetup ? `<section class="card actions">本课有待设置的权重或评分标准，可以先登记原始成绩。${action('open-rules', '设置评分规则', 'small')}</section>` : ''}
    <section class="card">
      <div class="section-title">
        <h2>班级成绩</h2>
        <div class="actions">
          <select class="filter" id="review-class" aria-label="选择班级">${options(choices(), classroom.id)}</select>
          <label class="checkbox"><input id="only-incomplete" type="checkbox" ${state.onlyIncomplete ? 'checked' : ''}>仅看待出总评</label>
        </div>
      </div>
      ${classroom.notes ? `<p class="hint notes">${safe(classroom.notes)}</p>` : ''}
      ${!classroom.students.length ? `<div class="actions">本班还没有学生。${action('fill-roster', '补充本班名单', 'primary')}</div>` :
        rows ? `<div class="table-wrap"><table>
        <thead><tr><th>学号</th><th>姓名</th><th>总评</th><th>记录状态</th><th>操作</th>${headers}</tr></thead>
        <tbody>${rows}</tbody></table></div>` : '<p class="hint">当前筛选没有学生记录。</p>'}
    </section>
    ${state.selected ? editStudent(classroom, nodes.filter((node) => !node.children)) : ''}`;
}

function editStudent(classroom, leaves) {
  const student = classroom.students.find(({ id }) => id === state.selected);
  if (!student) return '';
  const originals = new Map(project().records.filter((record) => record.classId === classroom.id && record.studentId === student.id).map((record) => [record.itemId, record]));
  const result = state.data.results[classroom.id][student.id];
  const entries = leaves.map((node) => {
    const record = originals.get(node.id);
    const time = node.kind === 'time';
    const timeValue = record?.value ?? null;
    const raw = time
      ? `<label class="field">分<input data-minutes type="number" min="0" step="1" value="${timeValue == null ? '' : Math.floor(timeValue / 60)}"></label><label class="field">秒<input data-raw type="number" min="0" max="59" step="1" value="${timeValue == null ? '' : timeValue % 60}"></label>`
      : `<label class="field">原始值 ${safe(node.unit || (node.kind === 'hits' ? `（共 ${node.max} 球）` : ''))}<input data-raw type="number" min="0" step="${node.kind === 'number' ? 'any' : '1'}" ${node.max == null ? '' : `max="${node.max}"`} value="${safe(record?.value)}"></label>`;
    return `<div class="edit-entry" data-item="${safe(node.id)}"><h3>${safe(node.name)} · 小分 ${scoreText(result.scores[node.id])}</h3><div class="row"><label class="field">记录状态<select data-record-status>${options([['', '未录'], ...Object.entries(statuses)], record?.status || '')}</select></label>${raw}</div></div>`;
  }).join('');
  return `<section class="card review-edit" id="edit-panel"><div class="section-title"><h2>${safe(student.name)} · ${safe(student.id)}</h2>${action('close-edit', '关闭', 'small')}</div>${result.issues.length ? `<p class="hint">${safe(result.issues.join('；'))}</p>` : ''}<form id="edit-form" class="stack" novalidate>${entries}<div class="actions"><button class="button primary" type="submit">保存并重算</button></div></form></section>`;
}

function classEditor() {
  const selected = project().classes.find(({ id }) => id === state.classEdit);
  const roster = selected?.students.map(({ id, name }) => `${id}\t${name}`).join('\n') || '';
  return `${heading('班级名单', '每班使用学号匹配原始成绩。含项目和说明的表格可从「导入登分表」读取。', action('open-scoresheet', '导入登分表'))}
    <div class="two-col">
      <section class="card">
        <h2>选择班级</h2>
        <p class="hint">可以新增班级，或更新已有名单。</p>
        <label class="field">班级<select id="class-edit">${options([['', '新建班级'], ...choices()], selected?.id || '')}</select></label>
      </section>
      <section class="card">
        <h2>${selected ? '编辑名单' : '新建班级'}</h2>
        <p class="hint">上传含“学号”和“姓名”两列表头的 Excel，或直接粘贴两列。</p>
        <form id="roster-form" class="stack">
          <label class="field">班级名称<input name="name" required maxlength="160" value="${safe(selected?.name)}" placeholder="例如 网球 1 班"></label>
          <label class="field">填表说明<textarea name="notes" rows="2" maxlength="32767">${safe(selected?.notes)}</textarea></label>
          <div class="roster-upload stack">
            <label class="field">导入 Excel 名册（.xlsx）<input class="file-input" id="roster-file" type="file" accept=".xlsx,${xlsxType}"></label>
            <label class="field" id="roster-sheet-wrap" hidden>工作表<select id="roster-sheet"></select></label>
            <p class="hint" id="roster-import-status" role="status" hidden></p>
          </div>
          <label class="field">学生名单<textarea name="roster" rows="9" spellcheck="false" placeholder="学号     姓名">${safe(roster)}</textarea></label>
          <div class="actions"><button class="button primary" type="submit">保存班级</button></div>
        </form>
      </section>
    </div>`;
}

function sumChildren(node) {
  return (node.children || []).reduce((total, { weight }) => total + (weight ?? 0), 0);
}

function weightBadge(node) {
  const sum = sumChildren(node);
  const style = Math.abs(sum - 100) < 0.0000001 ? '' : ' warn';
  return `<span class="badge${style}" data-weight-for="${safe(node.id)}">本组 ${scoreText(sum)}%</span>`;
}

function ruleInput(field, text, value, type = 'number', extra = '') {
  return `<label class="field ${field === 'weight' ? 'weight' : ''}">${text}<input data-rule-field="${field}" type="${type}" value="${safe(value)}" ${extra}></label>`;
}

function nodeButtons() {
  return `<div class="actions node-tools">${action('add-group', '添加分组', 'small')}${action('add-item', '添加项目', 'small')}</div>`;
}

function ruleNode(node) {
  const group = Array.isArray(node.children);
  const subtree = new Set(walk(node));
  const groups = walk(state.rules).filter(n => n.children && !subtree.has(n));
  const parent = groups.find(n => n.children.includes(node));
  const move = groups.length < 2 ? '' : `<label class="field">所属分组<select data-move-node>${options(groups.map(n => [n.id, n.name]), parent.id)}</select></label>`;
  const fields = `<div class="row">${ruleInput('name', group ? '分组名称' : '项目名称', node.name, 'text', 'maxlength="160"')}${ruleInput('weight', '权重 %', node.weight, 'number', 'min="0" max="100" step="any"')}${move}${action('remove-node', '移除', 'small danger')}</div>`;
  let settings;
  if (group) {
    settings = `<div class="actions node-tools">${weightBadge(node)}</div><div class="tree">${node.children.map(ruleNode).join('')}</div>${nodeButtons()}`;
  } else {
    const scoring = Object.entries(labels).filter(([key]) => key !== 'percent' || node.kind === 'hits');
    const table = ['gte', 'lte'].includes(node.scoring.type);
    const bands = (node.scoring.bands || []).map(({ threshold, score }) => `${threshold}=${score}`).join('\n');
    settings = `<div class="row leaf-settings"><label class="field">原始值类型<select data-rule-field="kind">${options(Object.entries(kinds), node.kind)}</select></label><label class="field">换算方法<select data-rule-field="scoring.type">${options(scoring, node.scoring.type)}</select></label>${node.kind === 'hits' ? ruleInput('max', '试球数', node.max, 'number', 'min="1" step="1"') : ruleInput('unit', '原始值单位', node.unit, 'text', 'maxlength="32"')}</div><details class="details" ${table ? 'open' : ''}><summary>评分档和特殊状态</summary>${table ? `<label class="field">每行填写“阈值=分数”，用时阈值填秒<textarea data-rule-field="scoring.bands" rows="4" spellcheck="false" placeholder="240=100">${safe(bands)}</textarea></label>` : ''}<div class="row">${table ? ruleInput('scoring.fallback', '未达到任一档的得分', node.scoring.fallback, 'number', 'min="0" max="100" step="any"') : ''}${ruleInput('absentScore', '缺考得分（可留空）', node.absentScore, 'number', 'min="0" max="100" step="any"')}${ruleInput('exemptScore', '免测得分（可留空）', node.exemptScore, 'number', 'min="0" max="100" step="any"')}</div></details>`;
  }
  return `<div class="node ${group ? 'group' : ''}" data-node="${safe(node.id)}">${fields}${settings}</div>`;
}

function rulesEditor() {
  return `${heading('评分规则', '各层可以继续分组。每组子项目的权重相加应为 100%，保存时按新规则重算所有班。', action('save-rules', '保存并重算', 'primary'))}
    <section class="card" data-node="${safe(state.rules.id)}">
      <div class="section-title"><h2>总评组成</h2>${weightBadge(state.rules)}</div>
      <div class="tree">${state.rules.children.map(ruleNode).join('')}</div>
      ${nodeButtons()}
    </section>`;
}

function transfer() {
  return `${heading('设备与导出', browserDemo ? '同一浏览器里的试录结果会自动更新。不同设备之间可用文件交接。' : '手机和平板可在同一局域网自动上传，也可以手动传文件。')}
    ${browserDemo ? `<section class="card"><h2>手机录分</h2>
      <p class="hint">手机打开录入页可直接体验网球示例。要把自建课程带到另一台设备，请用下方的名单录入包。</p>
      <div class="actions"><a class="button primary" href="field.html" target="_blank" rel="noopener">现场录入 ↗</a>
      <a class="button" href="field.html?file=1" target="_blank" rel="noopener">打开文件录入页 ↗</a></div>
    </section>` : `<section class="card" id="pairing"><h2>连接手机或平板</h2>
      <p class="hint">在可信 Wi-Fi 下开启。持有链接的人可查看和登记本机所有课程，使用结束后可关闭连接。</p>
      <div id="pair-actions" class="stack" role="status">正在读取连接状态…</div>
    </section>`}
    <div class="two-col">
      <section class="card">
        <h2>电脑发给平板</h2>
        <p class="hint">下载名单录入包（.json），传到手机或平板。${browserDemo ? '在手机录入页切到「文件录入」，点「打开名单包」。' : '在录入页点「打开名单包」。录入页可以用文件打开，也可以通过同一局域网访问。'}</p>
        <div class="actions"><a class="button primary" href="/api/kit">下载名单录入包</a>${browserDemo ? '' : '<a class="button" href="field.html" download="field.html">下载录入页</a>'}</div>
      </section>
      <section class="card">
        <h2>平板发回电脑</h2>
        <p class="hint">将平板导出的现场记录（.json）传回电脑，选择文件后导入。遇到同一学生同一项目的不同记录时，默认保留电脑已有记录。</p>
        <form id="import-form" class="stack">
          <input class="file-input" name="records" type="file" accept=".json,application/json" required aria-label="现场记录文件">
          <label class="checkbox"><input name="replace" type="checkbox">用这次传入的值覆盖冲突记录</label>
          <div><button class="button primary" type="submit">导入现场记录</button></div>
        </form>
      </section>
      <section class="card">
        <h2>导出 Excel 成绩表</h2>
        <p class="hint">成绩表（.xlsx）保留原始值、登记状态、各级小分和总评。项目备份（.json）含全班名单、规则与原始记录。</p>
        <div class="actions"><a class="button primary" href="/api/xlsx">下载 Excel 成绩表</a><a class="button" href="/api/backup">下载项目备份</a></div>
        <details class="details"><summary>恢复项目备份</summary>
          <form id="restore-form" class="stack">
            <p class="hint">恢复会替换当前项目。请先备份当前项目，再选择要恢复的备份。</p>
            <input class="file-input" name="backup" type="file" accept=".json,application/json" required aria-label="备份文件">
            <label class="checkbox"><input type="checkbox" required>用备份替换当前项目</label>
            <div><button class="button" type="submit">恢复项目</button></div>
          </form>
        </details>
      </section>
    </div>`;
}

function render() {
  document.querySelector('.brand small').textContent = browserDemo ? '网页演示版' : state.data.trial ? '试用库 · 与正式数据分开' : '电脑工作台';
  const { courses, courseId } = state.data;
  document.querySelector('#course-switcher').innerHTML = `
    <label>当前课程<select id="course-select">${options(courses.map(c => [c.id, c.name]), courseId)}</select></label>
    <div><button data-action="new-course">＋ 新建课程</button><button data-action="rename-course">改名</button></div>`;
  history.replaceState(null, '', '?course=' + encodeURIComponent(courseId));
  document.querySelectorAll('[data-view]').forEach((button) => {
    if (button.dataset.view === state.view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const views = { review, classes: classEditor, rules: rulesEditor, transfer,
    scoresheet: window.importView, assistant: window.teacherView };
  content.innerHTML = views[state.view]();
  browserDemo?.bindFiles(content, courseId, show);
  for (const link of content.querySelectorAll('a[href="/api/kit"], a[href="/api/xlsx"], a[href="/api/backup"]')) {
    link.href += '?course=' + encodeURIComponent(courseId);
  }
  const fieldQuery = '?course=' + encodeURIComponent(courseId) + '&class=' + encodeURIComponent(state.classroom);
  document.querySelector('.field-link').href = 'field.html' + fieldQuery;
  for (const link of content.querySelectorAll('a[href="field.html"]:not([download])')) link.href += fieldQuery;
  const preview = content.querySelector('a[href="preview.html"]');
  if (preview) preview.href += fieldQuery;
  if (state.view === 'transfer' && !browserDemo) pairing();
}

function clearCourseSelection() {
  Object.assign(state, {classEdit: '', selected: '', classroom: '', rules: null, onlyIncomplete: false, view: 'review'});
}

async function pairing(enabled) {
  const panel = document.querySelector('#pair-actions');
  if (!panel) return;
  panel.textContent = '正在读取连接状态…';
  try {
    const data = await request('/api/pair', enabled === undefined ? undefined : {enabled});
    if (!data.links.length) {
      panel.innerHTML = '<div>' + action('start-pair', '开启局域网连接', 'primary') + '</div>';
      return;
    }
    panel.innerHTML = `<p>用手机打开对应 Wi-Fi 的地址。录入时请保持电脑服务运行。</p>
      ${data.links.map(link => `<label class="field">录入链接<input readonly value="${safe(link)}"></label>`).join('')}
      <div class="actions">${action('copy-link', '复制第一条链接', 'primary')}${action('stop-pair', '关闭连接')}</div>`;
  } catch (error) {
    panel.textContent = error.message;
  }
}

async function loadCourse(courseId) {
  const path = courseId ? '/api/project?course=' + encodeURIComponent(courseId) : '/api/project';
  state.pending = true;
  try {
    const data = await request(path);
    if (state.data?.courseId !== data.courseId) clearCourseSelection();
    else { state.rules = state.view === 'rules' ? structuredClone(data.project.rules) : null; state.selected = ''; }
    state.data = data;
    show('');
    document.querySelector('#changed').hidden = true;
    render();
  } catch (error) {
    if (state.data) document.querySelector('#course-select').value = state.data.courseId;
    else content.textContent = '';
    show(error.message, true);
  } finally { state.pending = false; }
}

async function checkUpdates() {
  if (!state.data || state.pending || document.hidden) return;
  const previous = state.data;
  try {
    const query = '?course=' + encodeURIComponent(previous.courseId);
    const {revision} = await request('/api/revision' + query);
    if (revision === previous.revision || previous !== state.data || state.pending) return;
    if (state.view === 'review' && !state.selected) {
      const data = await request('/api/project' + query);
      if (previous !== state.data || state.pending || state.selected || state.view !== 'review') return;
      state.data = data;
      document.querySelector('#changed').hidden = true;
      render();
    } else document.querySelector('#changed').hidden = false;
  } catch {
    // Keep an unfinished edit available while the local process restarts.
  }
}

function navigate(view) {
  state.view = view;
  if (view === 'rules' && !state.rules) state.rules = structuredClone(project().rules);
  show('');
  render();
}

function updateRule(input) {
  const node = walk(state.rules).find(({ id }) => id === input.closest('[data-node]').dataset.node);
  const [field, nested] = input.dataset.ruleField.split('.');
  const value = input.value.trim();
  const number = value === '' ? undefined : Number(value);
  if (field === 'weight') {
    node.weight = number ?? null;
    for (const badge of content.querySelectorAll('[data-weight-for]')) {
      const owner = walk(state.rules).find(({ id }) => id === badge.dataset.weightFor);
      const sum = sumChildren(owner);
      badge.textContent = `本组 ${scoreText(sum)}%`;
      badge.classList.toggle('warn', Math.abs(sum - 100) >= 0.0000001);
    }
  } else if (field === 'scoring') {
    if (nested === 'type') {
      node.scoring.type = value;
      if (value === 'gte' || value === 'lte') {
        node.scoring.bands ??= [];
        node.scoring.fallback ??= 0;
      }
      render();
    } else if (nested === 'bands') {
      node.scoring.bands = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
        const parts = line.split('=');
        const pair = parts.map((part) => part.trim() === '' ? null : Number(part));
        return { threshold: parts.length === 2 ? pair[0] : null, score: pair[1] ?? null };
      });
    } else {
      node.scoring.fallback = number;
    }
  } else if (field === 'kind') {
    node.kind = value;
    if (value === 'hits') {
      node.max = 10;
      node.scoring = { type: 'percent' };
    } else {
      delete node.max;
      node.scoring = ['time', 'count'].includes(value) ? { type: value === 'time' ? 'lte' : 'gte', bands: [], fallback: 0 } : { type: 'direct' };
    }
    node.unit = { time: '秒', count: '次', hits: '球', number: '分' }[value];
    render();
  } else {
    node[field] = input.type === 'number' ? number : value;
    if (field === 'name' && node.children) {
      for (const option of content.querySelectorAll('[data-move-node] option')) {
        if (option.value === node.id) option.textContent = node.name;
      }
    }
  }
}

document.addEventListener('input', (event) => {
  if (event.target.matches('#edit-form [data-raw], #edit-form [data-minutes]') && event.target.value !== '') {
    event.target.closest('[data-item]').querySelector('[data-record-status]').value = 'entered';
  }
});

document.addEventListener('change', (event) => {
  const input = event.target;
  if (input.id === 'course-select') {
    if (state.pending) input.value = state.data.courseId;
    else loadCourse(input.value);
  }
  if (input.dataset.ruleField) updateRule(input);
  if (input.hasAttribute('data-move-node')) {
    const nodes = walk(state.rules);
    const node = nodes.find(n => n.id === input.closest('[data-node]').dataset.node);
    const parent = nodes.find(n => n.children?.includes(node));
    const target = nodes.find(n => n.id === input.value);
    if (target?.children && parent !== target && !walk(node).includes(target)) {
      parent.children.splice(parent.children.indexOf(node), 1);
      target.children.push(node);
      render();
    }
  }
  if (input.id === 'class-edit') { state.classEdit = input.value; render(); }
  if (input.id === 'roster-file' && input.files[0]) importRoster(input);
  if (input.id === 'review-class') { state.classroom = input.value; state.selected = ''; render(); }
  if (input.id === 'only-incomplete') { state.onlyIncomplete = input.checked; state.selected = ''; render(); }
});

async function importRoster(input) {
  const file = input.files[0];
  const form = input.form;
  const sheetSelect = form.querySelector('#roster-sheet');
  const sheetWrap = form.querySelector('#roster-sheet-wrap');
  const status = form.querySelector('#roster-import-status');
  const save = form.querySelector('button[type=submit]');
  const report = (message, error = false) => {
    status.hidden = false;
    status.classList.toggle('import-error', error);
    status.textContent = message;
  };
  const isCurrent = () => input.isConnected && input.files[0] === file;
  sheetWrap.hidden = true;
  save.disabled = true;
  form.elements.roster.readOnly = true;
  report('正在读取 Excel 名册…');
  try {
    if (!/\.xlsx$/i.test(file.name)) throw new Error('请选择 .xlsx 格式的 Excel 文件。');
    const response = await callApi('/api/roster', { method: 'POST', headers: { 'Content-Type': xlsxType }, body: file });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '读取 Excel 名册失败。');
    if (!isCurrent()) return;
    const first = data.sheets.findIndex((sheet) => !sheet.error);
    if (data.sheets.length > 1) {
      sheetSelect.innerHTML = options(data.sheets.map((sheet, index) => [String(index), sheet.name]), String(Math.max(first, 0)));
      sheetWrap.hidden = false;
    }
    const preview = (sheet) => {
      if (sheet.error) {
        report(`「${sheet.name}」${sheet.error} 下方名单已保留，可选择其他工作表或粘贴名单。`, true);
        return;
      }
      form.elements.roster.value = sheet.students.map(({ id, name }) => `${id}\t${name}`).join('\n');
      report(`已读取「${sheet.name}」的 ${sheet.students.length} 位学生。核对下方名单后保存班级。`);
    };
    sheetSelect.onchange = () => preview(data.sheets[Number(sheetSelect.value)]);
    preview(data.sheets[Math.max(first, 0)]);
  } catch (error) {
    if (isCurrent()) report(`${error.message} 下方名单已保留。`, true);
  } finally {
    if (isCurrent()) {
      save.disabled = false;
      form.elements.roster.readOnly = false;
    }
  }
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button || !state.data || state.pending) return;
  if (button.dataset.view) navigate(button.dataset.view);
  if (button.dataset.editStudent) {
    state.selected = button.dataset.editStudent;
    render();
    document.querySelector('#edit-panel').scrollIntoView({ block: 'nearest' });
  }
  const task = button.dataset.action;
  if (task === 'refresh') loadCourse(state.data.courseId);
  if (task === 'open-scoresheet') navigate('scoresheet');
  if (task === 'open-rules') navigate('rules');
  if (task === 'start-pair') pairing(true);
  if (task === 'stop-pair') pairing(false);
  if (task === 'copy-link') {
    const first = document.querySelector('#pair-actions input');
    first.select();
    navigator.clipboard.writeText(first.value).then(() => show('已复制，请把链接发给录入员。'))
      .catch(() => show('已选中链接，请按 Ctrl+C 复制。'));
  }
  if (task === 'new-course' || task === 'rename-course') {
    const name = window.prompt('填写课程名称，可加上学期以便区分。', task === 'new-course' ? '' : project().name)?.trim();
    if (!name) return;
    if (task === 'new-course') submit('/api/new', {name}, () => '课程已创建，请导入登分表或建立班级。');
    else submit('/api/project', {project: {...project(), name}}, () => '课程名称已保存。');
  }
  if (task === 'open-classes') navigate('classes');
  if (task === 'fill-roster') {
    state.classEdit = state.classroom;
    navigate('classes');
  }
  if (task === 'close-edit') { state.selected = ''; render(); }
  if (task === 'demo') submit('/api/demo', {}, () => { state.rules = null; return '已载入两班演示数据。可核对小分，或修改权重后重算。'; });
  if (task === 'save-rules') {
    const before = state.data.results;
    const rules = structuredClone(state.rules);
    delete rules.pendingWeights;
    submit('/api/project', { project: { ...project(), rules } }, (data) => {
      const changed = Object.entries(data.results).flatMap(([id, students]) => Object.entries(students).filter(([student, result]) => before[id]?.[student]?.total !== result.total)).length;
      state.rules = structuredClone(data.project.rules);
      return `规则已保存，已重算所有班。${changed} 名学生的总评有变化。`;
    });
  }
  if (['add-group', 'add-item', 'remove-node'].includes(task)) {
    const id = button.closest('[data-node]').dataset.node;
    const nodes = walk(state.rules);
    const node = nodes.find((entry) => entry.id === id);
    if (task === 'remove-node') {
      const parent = nodes.find((entry) => entry.children?.includes(node));
      parent.children = parent.children.filter((entry) => entry !== node);
    } else {
      node.children.push(task === 'add-group'
        ? { id: crypto.randomUUID(), name: '新分组', weight: 0, children: [] }
        : { id: crypto.randomUUID(), name: '新项目', weight: 0, kind: 'number', scoring: { type: 'direct' } });
    }
    render();
  }
});

function parseRoster(text) {
  return text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim()).flatMap((line, index) => {
    const parts = line.split(line.includes('\t') ? '\t' : /[,，]/).map((part) => part.trim());
    const [id, name] = parts;
    if (index === 0 && id === '学号' && name === '姓名') return [];
    if (!id || !name || parts.length !== 2) throw new Error(`名单第 ${index + 1} 行应有学号和姓名两列。`);
    return [{ id, name }];
  });
}

function editedRecords(form) {
  const old = project().records;
  const ofStudent = (record) => record.classId === state.classroom && record.studentId === state.selected;
  const existing = new Map(old.filter(ofStudent).map((record) => [record.itemId, record]));
  const updated = [...form.querySelectorAll('[data-item]')].flatMap((row) => {
    const itemId = row.dataset.item;
    const status = row.querySelector('[data-record-status]').value;
    if (!status) return [];
    let value = null;
    if (status === 'entered') {
      const raw = row.querySelector('[data-raw]');
      const minutes = row.querySelector('[data-minutes]');
      if (!raw.value || !raw.checkValidity() || (minutes && (!minutes.value || !minutes.checkValidity()))) {
        throw new Error(`${row.querySelector('h3').textContent.split(' · ')[0]}的原始值不完整或超出范围。`);
      }
      value = raw.valueAsNumber + (minutes ? 60 * minutes.valueAsNumber : 0);
    }
    const previous = existing.get(itemId);
    if (previous?.status === status && previous.value === value) return [previous];
    return [{ classId: state.classroom, studentId: state.selected, itemId, status, value, updatedAt: new Date().toISOString() }];
  });
  return [...old.filter((record) => !ofStudent(record)), ...updated];
}

async function readFile(file) {
  if (!file) throw new Error('请先选择 JSON 文件。');
  try { return JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
  catch { throw new Error('这个文件不是有效的 JSON。请使用本工具下载的文件。'); }
}

document.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.pending) return;
  const form = event.target;
  const formData = new FormData(form);
  try {
    if (form.id === 'roster-form') {
      const id = state.classEdit || crypto.randomUUID();
      const original = project().classes.find(c => c.id === id);
      const classroom = { ...original, id, name: formData.get('name').trim(), notes: formData.get('notes'), students: parseRoster(formData.get('roster')) };
      const classes = state.classEdit ? project().classes.map((group) => group.id === id ? classroom : group) : [...project().classes, classroom];
      await submit('/api/project', { project: { ...project(), classes } }, () => { state.classEdit = id; return '班级名单已保存。'; });
    } else if (form.id === 'edit-form') {
      await submit('/api/project', { project: { ...project(), records: editedRecords(form) } }, () => '记录已保存，成绩已重算。');
    } else if (form.id === 'import-form') {
      const packet = await readFile(formData.get('records'));
      await submit('/api/merge', { packet, replace: formData.has('replace') }, ({ summary }) => {
        const examples = summary.examples.length ? `（${summary.examples.join('、')}）` : '';
        return `导入完成 · 新增 ${summary.added} 条，重复 ${summary.same} 条，覆盖 ${summary.replaced} 条，保留电脑记录 ${summary.conflicts} 条${examples}。`;
      });
    } else if (form.id === 'restore-form') {
      const saved = await readFile(formData.get('backup'));
      await submit('/api/project', { project: saved }, () => { state.rules = null; state.selected = ''; state.classEdit = ''; return '项目备份已恢复。'; });
    }
  } catch (error) {
    show(error.message, true);
  }
});

window.addEventListener('DOMContentLoaded', () => {
  loadCourse(new URLSearchParams(location.search).get('course'));
  setInterval(checkUpdates, 4000);
  document.addEventListener('visibilitychange', checkUpdates);
  if (browserDemo) window.addEventListener('storage', event => {
    if (event.key === browserDemo.scope + 'courses' && event.newValue) checkUpdates();
  });
});

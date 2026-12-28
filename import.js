'use strict';

// Preview is local to this form. Saving is the only operation that changes a course.
(() => {
  window.importView = () => `
    ${heading('导入登分表', '选择成绩栏为空的 Excel，每次导入一个班。名单可以稍后补充。',
      '<a class="button" href="/api/template">下载试录样表</a><a class="button" href="/api/empty-template">下载无名单模板</a>')}
    <section class="card stack">
      <div class="row">
        <label class="field">学校登分表（.xlsx，最多 8 MB）
          <input type="file" id="sheet-file" accept=".xlsx,${xlsxType}">
        </label>
        <label class="field" id="sheet-choice" hidden>工作表<select id="sheet-select"></select></label>
      </div>
      <p class="hint" id="sheet-message" role="status">表头应包含学号和姓名。只有名单时可从「班级名单」导入。</p>
    </section>
    <div id="sheet-preview"></div>`;

  function itemRow(item, index) {
    const inputKinds = Object.entries(kinds);
    const mode = item.needsRule ? 'pending' : item.kind === 'hits' ? 'percent' :
      item.kind === 'number' && item.unit === '分' ? 'direct' : 'pending';
    return `<tr data-column="${index}">
      <td><input type="checkbox" class="use-column" aria-label="使用第 ${index + 1} 项" ${item.selected ? 'checked' : ''}></td>
      <td><input name="columnName" aria-label="项目名称" value="${safe(item.name)}" maxlength="160" required></td>
      <td><select name="kind" aria-label="原始值类型">${options(inputKinds, item.kind)}</select></td>
      <td><input name="unit" aria-label="单位" maxlength="24" value="${safe(item.unit)}"></td>
      <td><input name="max" type="number" aria-label="试球数" min="1" step="1" value="${safe(item.max)}"></td>
      <td><select name="scoring" aria-label="计分方法">${options([['pending', '待设标准'], ['direct', '直接得分'], ['percent', '命中率']], mode)}</select></td>
      <td><input name="weight" type="number" aria-label="权重百分比" min="0" max="100" step="any" value="${safe(item.weight)}"></td>
    </tr>`;
  }

  function adjustRow(row, changeKind = false) {
    const field = name => row.querySelector('[name="' + name + '"]');
    const included = row.querySelector('.use-column').checked;
    const kind = field('kind').value;
    for (const control of row.querySelectorAll('[name]')) control.disabled = !included;
    const hits = kind === 'hits';
    field('max').disabled = !hits || !included;
    field('max').required = hits;
    field('scoring').querySelector('[value="percent"]').disabled = !hits;
    field('scoring').querySelector('[value="direct"]').disabled = kind !== 'number';
    if (changeKind) {
      field('unit').value = {time: '秒', count: '次', hits: '球', number: '分'}[kind];
      field('scoring').value = hits ? 'percent' : kind === 'number' ? 'direct' : 'pending';
    }
    field('unit').readOnly = kind === 'time';
  }

  function preview(sheet) {
    const root = document.querySelector('#sheet-preview');
    const message = document.querySelector('#sheet-message');
    root.replaceChildren();
    message.classList.toggle('import-error', Boolean(sheet.error));
    if (sheet.error) {
      message.textContent = '「' + sheet.name + '」' + sheet.error;
      return;
    }
    const empty = !project().classes.length && project().name === '我的课程';
    const newCourse = !empty && sheet.courseName && sheet.courseName !== project().name;
    message.textContent = sheet.students.length
      ? '已识别 ' + sheet.students.length + ' 人。核对后点击「保存到数据库」，空成绩记作未录。'
      : '表内尚无学生。可以先保存班级、项目和说明，再补充名单。已在库中的学生会保留。';
    const students = sheet.students.map(student =>
      `<tr><td>${safe(student.id)}</td><td>${safe(student.name)}</td></tr>`).join('');
    root.innerHTML = `<form id="score-import">
      <section class="card stack">
        <div class="section-title"><h2>课程和名单</h2><span class="badge">${sheet.students.length} 人</span></div>
        <div class="row">
          <label class="field">保存位置<select name="destination">
            ${options([['current', '当前课程 · ' + project().name], ['new', '另建一门课程']], newCourse ? 'new' : 'current')}
          </select></label>
          <label class="field">课程名称<input name="courseName" required maxlength="160"></label>
          <label class="field">班级名称<input name="className" required maxlength="160" value="${safe(sheet.className || sheet.name)}"></label>
        </div>
        <label class="field">填表说明<textarea name="notes" rows="3" maxlength="32767">${safe(sheet.notes)}</textarea></label>
        <details class="details" ${sheet.students.length ? '' : 'hidden'}><summary>预览名单 · ${safe(sheet.students.slice(0, 3).map(s => s.name).join('、'))}</summary>
          <div class="table-wrap roster-preview"><table><thead><tr><th>学号</th><th>姓名</th></tr></thead><tbody>${students}</tbody></table></div>
        </details>
      </section>
      <section class="card stack">
        <h2>考核项目</h2>
        <p id="mapping-hint" class="hint"></p>
        <label id="reuse-check" class="checkbox" hidden><input name="reuse" type="checkbox"> 表内项目或权重与本课不同。只补充名单和说明，保留本课原有项目与规则。</label>
        <div class="table-wrap mapping"><table>
          <thead><tr><th>采用</th><th>项目名称</th><th>原始值类型</th><th>单位</th><th>试球数</th><th>计分方法</th><th>权重 %</th></tr></thead>
          <tbody>${sheet.items.map(itemRow).join('')}</tbody>
        </table></div>
        <div class="actions">
          <button type="button" id="add-column" class="button small">补充项目</button>
          <label class="checkbox" id="defer-label"><input type="checkbox" name="deferWeights"> 稍后设置权重</label>
          <span id="sum-weight" class="hint"></span>
        </div>
        <div><button class="button primary" type="submit">保存到数据库</button></div>
      </section>
    </form>`;
    const form = root.querySelector('form');
    const controls = form.elements;
    const tbody = form.querySelector('.mapping tbody');
    const useExisting = () => controls.destination.value === 'current' && !defaultRules();
    const currentItems = walk(project().rules).filter(n => !n.children);
    const incoming = sheet.items.filter(i => i.selected);
    const enteredWeights = incoming.filter(i => i.weight != null);
    controls.deferWeights.checked = enteredWeights.length !== incoming.length ||
      Math.abs(enteredWeights.reduce((sum, i) => sum + i.weight, 0) - 100) > 1e-7;
    const different = incoming.length !== currentItems.length || incoming.some(i =>
      !currentItems.some(n => n.name === i.name && n.kind === i.kind && (!i.unit || i.unit === n.unit) &&
        (i.max == null || i.max === n.max) && (i.weight == null || i.weight === n.weight)));
    function updateSummary() {
      for (const row of tbody.rows) {
        row.querySelector('[name=weight]').disabled = useExisting() || controls.deferWeights.checked ||
          !row.querySelector('.use-column').checked;
      }
      const weights = [...tbody.querySelectorAll('[name=weight]:enabled')].map(input => input.value);
      const sum = weights.reduce((s, weight) => s + Number(weight), 0);
      form.querySelector('#sum-weight').textContent = useExisting() ? '' :
        weights.every(w => !w) ? '暂存原始值，稍后可在「评分规则」设置权重。' : '已选权重合计 ' + scoreText(sum) + '%';
    }
    function updateTarget() {
      const creating = controls.destination.value === 'new';
      const fixed = !creating && !empty;
      controls.courseName.readOnly = fixed;
      controls.courseName.value = fixed ? project().name : sheet.courseName || (creating ? '' : project().name);
      const existing = useExisting();
      controls.reuse.required = existing && different;
      controls.reuse.checked = false;
      form.querySelector('#reuse-check').hidden = !controls.reuse.required;
      form.querySelector('.mapping').hidden = existing;
      form.querySelector('#add-column').hidden = existing;
      form.querySelector('#defer-label').hidden = existing;
      form.querySelector('#mapping-hint').textContent = existing
        ? '本课沿用已有考核项目及权重。相同班名按学号补充名单，保留已有记录。' +
          '本课项目为 ' + walk(project().rules).filter(n => !n.children).map(n => n.name).join('、') +
          '。表内项目为 ' + (sheet.items.filter(i => i.selected).map(i => i.name).join('、') || '待核对') + '。'
        : '按表头核对项目和单位。说明原文随班级保存。分档可稍后填写，权重可全部留空或合计为 100%。';
      for (const row of tbody.rows) {
        adjustRow(row);
        if (existing) row.querySelectorAll('input,select').forEach(input => { input.disabled = true; });
        else row.querySelector('.use-column').disabled = false;
      }
      updateSummary();
    }
    controls.destination.onchange = updateTarget;
    controls.deferWeights.onchange = updateSummary;
    tbody.onchange = event => {
      adjustRow(event.target.closest('tr'), event.target.name === 'kind');
      updateSummary();
    };
    tbody.oninput = updateSummary;
    form.querySelector('#add-column').onclick = () => {
      tbody.insertAdjacentHTML('beforeend', itemRow({kind: 'number', name: '', unit: '分', selected: true}, tbody.rows.length));
      adjustRow(tbody.lastElementChild);
      updateSummary();
      tbody.lastElementChild.querySelector('[name=columnName]').focus();
    };
    form.onsubmit = event => {
      event.preventDefault();
      try {
        saveSheet(form, sheet, useExisting());
      } catch (error) { show(error.message, true); }
    };
    updateTarget();
  }

  function defaultRules() {
    const nodes = project().rules.children;
    return nodes.length === 1 && nodes[0].id === 'attendance' && nodes[0].name === '考勤分' &&
      nodes[0].scoring?.type === 'direct' && !project().records.length;
  }

  function readRules(form) {
    const names = new Set();
    const rows = [...form.querySelectorAll('tr[data-column]')].filter(row => row.querySelector('.use-column').checked);
    if (!rows.length) throw new Error('请选择或补充至少一个考核项目。仅导入学生请使用「班级名单」。');
    const pending = form.elements.deferWeights.checked || rows.every(row => !row.querySelector('[name=weight]').value);
    const children = rows.map(row => {
      const read = key => row.querySelector('[name="' + key + '"]').value.trim();
      const name = read('columnName');
      if (!name || names.has(name)) throw new Error('请填写不重复的项目名称。');
      names.add(name);
      if (!pending && !read('weight')) throw new Error('请补全各项权重，或把权重全部留空。');
      const kind = read('kind');
      const node = {id: crypto.randomUUID(), name, kind, unit: read('unit'), weight: pending ? 0 : Number(read('weight')),
        scoring: {type: read('scoring')}};
      if (kind === 'hits') node.max = Number(read('max'));
      return node;
    });
    return {id: 'total', name: '总评', children, pendingWeights: pending};
  }

  function saveSheet(form, sheet, existing) {
    const text = key => form.elements[key].value.trim();
    const name = text('courseName');
    const addCourse = text('destination') === 'new';
    const next = addCourse ? {kind: 'pe-project', version: 1, classes: [], records: []} : structuredClone(project());
    next.name = name;
    if (!existing) next.rules = readRules(form);
    const className = text('className');
    let group = next.classes.find(c => c.name === className);
    if (!group) {
      group = {id: crypto.randomUUID(), name: className, students: []};
      next.classes.push(group);
    }
    const byId = new Map(group.students.map(s => [s.id, s.name]));
    for (const student of sheet.students) {
      if (byId.has(student.id) && byId.get(student.id) !== student.name) {
        throw new Error('学号 ' + student.id + ' 的姓名与当前班级不一致，请核对班级和源表。');
      }
      if (!byId.has(student.id)) group.students.push(student);
    }
    group.notes = text('notes') || group.notes || '';
    group.sheetName = sheet.name;
    submit(addCourse ? '/api/new' : '/api/project', {name, project: next}, () => {
      state.classroom = group.id;
      state.classEdit = group.id;
      state.rules = null;
      state.selected = '';
      state.view = 'review';
      state.onlyIncomplete = false;
      return name + ' · ' + className + ' 已保存，共 ' + group.students.length + ' 人。';
    });
  }

  document.addEventListener('change', async event => {
    const file = event.target;
    if (file.id !== 'sheet-file' || !file.files.length) return;
    const selected = file.files[0];
    const message = document.querySelector('#sheet-message');
    const picker = document.querySelector('#sheet-select');
    const box = document.querySelector('#sheet-choice');
    document.querySelector('#sheet-preview').replaceChildren();
    box.hidden = true;
    message.textContent = '正在读取工作表…';
    message.classList.remove('import-error');
    try {
      if (!/\.xlsx$/i.test(selected.name) || selected.size > 8 * 1024 * 1024) throw new Error('请选择 8 MB 以内的 .xlsx 文件。');
      const response = await callApi('/api/scoresheet', {method: 'POST', headers: {'Content-Type': xlsxType}, body: selected});
      const {sheets, error} = await response.json();
      if (!response.ok) throw new Error(error || '读取登分表失败。');
      if (!file.isConnected || file.files[0] !== selected) return;
      const first = Math.max(0, sheets.findIndex(sheet => !sheet.error));
      picker.innerHTML = options(sheets.map((sheet, i) => [String(i), sheet.name]), String(first));
      box.hidden = sheets.length <= 1;
      picker.onchange = () => preview(sheets[picker.selectedIndex]);
      preview(sheets[first]);
    } catch (error) {
      if (file.files[0] !== selected) return;
      message.textContent = error.message;
      message.classList.add('import-error');
    }
  });
})();

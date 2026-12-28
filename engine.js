// Browser equivalent of the desktop grading rules. No network or storage access.
(() => {
  'use strict';
  const exceptions = {absent: '缺考', makeup: '待补测', exempt: '免测'};
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const keyOf = row => JSON.stringify([row.classId, row.studentId, row.itemId]);
  function check(valid, message) {
    if (!valid) throw new Error(message);
  }
  function text(value, label) {
    check(typeof value === 'string' && value.trim() && value.length <= 160,
      label + '不能为空，长度最多 160 个字符。');
  }
  function number(value, label, max, integer = false) {
    check(Number.isFinite(value), label + '应为有限数字。');
    check(value >= 0 && (max == null || value <= max),
      label + (max == null ? '应大于等于 0。' : '应在 0 到 ' + max + ' 之间。'));
    if (integer) check(Number.isSafeInteger(value), label + '应为有效整数。');
  }
  function descriptor(node) {
    const item = {id: node.id, name: node.name, kind: node.kind};
    if (node.unit) item.unit = node.unit;
    if (node.max != null) item.max = node.max;
    else if (node.scoring.type === 'direct') item.max = 100;
    return item;
  }
  function fieldKit(project) {
    const items = [];
    function walk(node) {
      if (node.children) node.children.forEach(walk);
      else items.push(descriptor(node));
    }
    walk(project.rules);
    return {kind: 'pe-field-kit', version: 1, classes: project.classes,
      courseId: project.id ?? null, courseName: project.name ?? null, items};
  }
  function validateItem({kind, name, unit, scoring, max, absentScore, exemptScore}) {
    check(['number', 'count', 'time', 'hits'].includes(kind), name + '需要有效的项目类型。');
    check(unit == null || typeof unit === 'string', name + '的单位应为文本。');
    check(object(scoring) && ['direct', 'percent', 'gte', 'lte', 'pending'].includes(scoring.type),
      name + '的计分方式无效。');
    const integer = kind !== 'number';
    if (max != null) number(max, name + '的录入上限', scoring.type === 'direct' ? 100 : null, integer);
    if (kind === 'hits' || scoring.type === 'percent') check(max > 0, name + '需要大于 0 的录入上限作为分母。');
    if (absentScore != null) number(absentScore, name + '的缺考分', 100);
    if (exemptScore != null) number(exemptScore, name + '的免测分', 100);
    if (['lte', 'gte'].includes(scoring.type)) {
      check(Array.isArray(scoring.bands) && scoring.bands.length, name + '需要至少一个评分档。');
      number(scoring.fallback, name + '未命中评分档时的分数', 100);
      const thresholds = new Set();
      for (const band of scoring.bands) {
        check(object(band), name + '包含无效评分档。');
        number(band.threshold, name + '的评分档阈值', max, integer);
        check(!thresholds.has(band.threshold), name + '的评分档阈值重复。');
        thresholds.add(band.threshold);
        number(band.score, name + '的评分档分数', 100);
      }
    }
  }
  function validateRules(rules) {
    const ids = new Set();
    function visit(node, depth) {
      check(depth < 256, '评分层级过深，请检查规则结构。');
      check(object(node), '成绩规则中的分组和项目格式有误。');
      text(node.id, '项目编号');
      text(node.name, '项目名称');
      check(!ids.has(node.id), node.name + '的项目编号重复。');
      ids.add(node.id);
      if (depth) number(node.weight, node.name + '的权重', 100);
      if (depth && !('children' in node)) return validateItem(node);
      check(Array.isArray(node.children) && node.children.length, node.name + '应至少包含一项。');
      check(!('kind' in node || 'scoring' in node), node.name + '是分组，应给子项设置计分规则。');
      let sum = 0;
      for (const child of node.children) {
        visit(child, depth + 1);
        sum += child.weight;
      }
      if (!depth && node.pendingWeights === true && !sum) return;
      check(Math.abs(sum - 100) <= 1e-9, node.name + '下的权重合计为 ' + Number(sum.toPrecision(14)) + '%，应为 100%。');
    }
    visit(rules, 0);
  }
  function validateRecord(item, row) {
    const stamp = row.updatedAt;
    check(typeof stamp === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/.test(stamp) && Number.isFinite(Date.parse(stamp)),
      item.name + '的更新时间应为带时区的日期时间。');
    if (row.status === 'entered') {
      number(row.value, item.name + '的原始值', item.max, item.kind !== 'number');
      check(row.value <= Number.MAX_SAFE_INTEGER, item.name + '的原始值超过可精确记录的范围。');
    } else {
      check(typeof row.status === 'string' && Object.hasOwn(exceptions, row.status), item.name + '的记录状态无效。');
      check(row.value == null, item.name + '标为' + exceptions[row.status] + '时应留空原始值。');
    }
  }
  function validateProject(project) {
    check(object(project) && project.kind === 'pe-project' && project.version === 1, '请选择本工具支持的项目数据文件。');
    if ('name' in project) text(project.name, '课程名称');
    validateRules(project.rules);
    check(Array.isArray(project.classes) && Array.isArray(project.records), '班级名单或现场记录格式有误。');
    const items = new Map(fieldKit(project).items.map(item => [item.id, item]));
    const rosters = new Map();
    for (const group of project.classes) {
      check(object(group) && Array.isArray(group.students), '班级名单格式有误。');
      text(group.id, '班级编号');
      text(group.name, '班级名称');
      for (const field of ['notes', 'sheetName']) {
        if (field in group) check(typeof group[field] === 'string' && group[field].length <= 32767, '班级说明或表名格式有误。');
      }
      check(!rosters.has(group.id), '班级编号重复。');
      const students = new Set();
      for (const student of group.students) {
        check(object(student), '学生名单格式有误。');
        text(student.id, '学号');
        text(student.name, '姓名');
        check(!students.has(student.id), group.name + '中学号 ' + student.id + ' 重复。');
        students.add(student.id);
      }
      rosters.set(group.id, students);
    }
    const keys = new Set();
    for (const row of project.records) {
      check(object(row), '现场记录格式有误。');
      text(row.classId, '班级编号');
      text(row.studentId, '学号');
      text(row.itemId, '项目编号');
      const item = items.get(row.itemId);
      check(item && rosters.get(row.classId)?.has(row.studentId),
        '记录对应的班级、学号 ' + row.studentId + ' 或项目已不存在。请检查名单和项目。');
      const key = keyOf(row);
      check(!keys.has(key), '学号 ' + row.studentId + ' 有重复的 ' + item.name + ' 记录。');
      keys.add(key);
      validateRecord(item, row);
    }
  }

  function itemScore(node, row) {
    if (row.status === 'absent') return node.absentScore ?? null;
    if (row.status === 'exempt') return node.exemptScore ?? null;
    const {type, bands, fallback} = node.scoring;
    if (row.status !== 'entered' || type === 'pending') return null;
    if (type === 'direct') return row.value;
    if (type === 'percent') return row.value * 100 / node.max;
    // Choose the closest eligible threshold, regardless of entry order.
    let best;
    for (const band of bands) {
      if (type === 'gte' ? row.value >= band.threshold && (!best || band.threshold > best.threshold)
                         : row.value <= band.threshold && (!best || band.threshold < best.threshold)) best = band;
    }
    return best?.score ?? fallback;
  }
  function grade(rules, lookup) {
    const scores = Object.create(null);
    const issues = [];
    function visit(node, path) {
      let score = null;
      if (node.children) {
        let weighted = 0, weights = 0, complete = true;
        for (const child of node.children) {
          const value = visit(child, path ? path + ' / ' + child.name : child.name);
          if (child.weight && value == null) complete = false;
          if (value != null) weighted += value * child.weight;
          weights += child.weight;
        }
        if (node.pendingWeights) issues.push(path + '：待设置权重');
        else if (complete) score = weighted / weights;
      } else {
        const row = lookup(node.id);
        if (!row) issues.push(path + '：未录');
        else {
          try {
            validateRecord(descriptor(node), row);
            score = itemScore(node, row);
            if (score == null) issues.push(path + '：' + (exceptions[row.status] || '待设评分标准'));
          } catch (error) { issues.push(path + '：' + error.message); }
        }
      }
      scores[node.id] = score == null ? null : Number(score.toPrecision(15));
      return score;
    }
    visit(rules, '');
    return {scores, total: scores[rules.id], issues};
  }
  function recordIndex(project) {
    const rows = new Map(project.records.map(row => [keyOf(row), row]));
    return (group, student, item) => rows.get(JSON.stringify([group, student, item]));
  }
  function allResults(project) {
    const lookup = recordIndex(project);
    return Object.fromEntries(project.classes.map(group => [group.id, Object.fromEntries(group.students.map(student =>
      [student.id, grade(project.rules, item => lookup(group.id, student.id, item))]))]));
  }
  function mergeRecords(project, packet, replace = false) {
    check(packet?.kind === 'pe-field-records' && packet.version === 1 && Array.isArray(packet.records),
      '请选择平板导出的现场记录 JSON 文件。');
    check(!packet.courseId || packet.courseId === project.id, '记录来自另一门课，请先切换课程。');
    validateProject({...project, records: packet.records});
    const records = new Map(project.records.map(row => [keyOf(row), row]));
    const names = new Map(fieldKit(project).items.map(item => [item.id, item.name]));
    const summary = {added: 0, same: 0, replaced: 0, conflicts: 0, examples: []};
    for (const row of packet.records) {
      const key = keyOf(row);
      const old = records.get(key);
      if (!old) summary.added++;
      else if (old.status === row.status && (old.value ?? null) === (row.value ?? null)) {
        summary.same++;
        continue;
      } else if (replace) summary.replaced++;
      else {
        summary.conflicts++;
        if (summary.examples.length < 5) summary.examples.push(row.studentId + ' · ' + names.get(row.itemId));
        continue;
      }
      records.set(key, row);
    }
    return {project: {...project, records: [...records.values()]}, summary};
  }

  function checkEntries(payload, project) {
    const items = fieldKit(project).items.filter(item => !payload.itemId || payload.itemId === item.id);
    const groups = project.classes.filter(group => !payload.classId || payload.classId === group.id);
    check(items.length && groups.length, '请先选择有学生和考核项目的课程。');
    const lookup = recordIndex(project);
    const labels = {missing: '未录', ...exceptions};
    const counts = {missing: 0, absent: 0, makeup: 0, exempt: 0};
    const rows = [];
    let people = 0;
    for (const group of groups) {
      for (const student of group.students) {
        people++;
        const flags = [];
        for (const item of items) {
          const status = lookup(group.id, student.id, item.id)?.status ?? 'missing';
          if (Object.hasOwn(labels, status)) {
            counts[status]++;
            flags.push(item.name + '（' + labels[status] + '）');
          }
        }
        if (flags.length) rows.push([group.name, student.id, student.name, flags.join('、')]);
      }
    }
    check(people, '请先在这个班级导入学生名单。');
    const summary = Object.entries(labels).map(([key, label]) => label + ' ' + counts[key] + ' 项').join('，');
    return {message: '按当前浏览器保存的记录核对 ' + people + ' 人、' + items.length + ' 个项目。' + summary + '。',
      columns: ['班级', '学号', '姓名', '未录与特殊状态'], rows};
  }
  function answer(payload, project, results) {
    if (payload?.action === 'missing') return checkEntries(payload, project);
    check(payload?.action === 'trial', '在线演示仅支持查漏录和权重试算，未启用外部 AI 服务。');
    const {weights} = payload;
    check(!project.rules.pendingWeights, '请先在评分规则中设好总评权重，再做对照试算。');
    check(Array.isArray(weights) && weights.length === project.rules.children.length, '请为总评中的每一项填写试算权重。');
    const rules = {...project.rules, children: project.rules.children.map((child, i) => ({...child, weight: weights[i]}))};
    validateRules(rules);
    const trial = allResults({...project, rules});
    const rows = [];
    let changed = 0, incomplete = 0;
    for (const group of project.classes) {
      for (const student of group.students) {
        const before = results[group.id][student.id].total, after = trial[group.id][student.id].total;
        if (before == null || after == null) incomplete++;
        else if (before !== after) changed++;
        rows.push([group.name, student.id, student.name, before, after]);
      }
    }
    check(rows.length, '请先导入名单和成绩。');
    const setup = rules.children.map(node => node.name + ' ' + node.weight + '%').join('、');
    return {message: '按' + setup + '试算 ' + rows.length + ' 人，其中 ' + changed + ' 人总评变化，' +
      incomplete + ' 人因缺项或评分规则待定暂时无法比较。试算结果仅供对照。',
      columns: ['班级', '学号', '姓名', '原总评', '试算总评'], rows};
  }

  window.peEngine = {validateProject, allResults, fieldKit, answer, mergeRecords};
})();

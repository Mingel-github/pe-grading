/* GitHub Pages demo. All records and grades stay in this browser. */
(() => {
  'use strict';
  const engine = window.peEngine;
  const { demo, blank } = window.peExamples;
  const scope = 'pe-grading:pages:' + new URL('.', location.href).pathname + ':v1:';
  const key = scope + 'courses';
  const uuid = () => crypto.randomUUID();

  function write(store) {
    try {
      localStorage.setItem(key, JSON.stringify(store));
    } catch {
      throw new Error('浏览器无法保存。请检查网站的存储权限和剩余空间，再重试。');
    }
  }

  function read() {
    const saved = localStorage.getItem(key);
    if (saved) return JSON.parse(saved);
    const project = { ...structuredClone(demo), id: 'tennis', name: '大学网球 · 示例' };
    engine.validateProject(project);
    const fresh = { id: uuid(), courses: [{ project, revision: uuid() }] };
    write(fresh);
    return fresh;
  }

  function snapshot(store, course) {
    return {
      courseId: course.project.id, revision: course.revision, project: course.project,
      courses: store.courses.map(({ project: { id, name } }) => ({ id, name })),
      results: engine.allResults(course.project), assistantReady: false
    };
  }

  function updateField(store, course, payload) {
    if (payload.serverId !== store.id) throw new Error('演示数据已重置，请重新打开录分页面。');
    const { record, base } = payload;
    const project = course.project;
    const match = r => r.classId === record.classId && r.studentId === record.studentId &&
      r.itemId === record.itemId;
    const old = project.records.find(match) ?? null;
    const same = (a, b) => a && b && a.status === b.status && a.value === b.value;
    if (same(old, record)) return {record: old};
    if (old || base) {
      if (!same(old, base) || old.updatedAt !== base.updatedAt || !match(base)) {
        return { conflict: true, current: old, error: '这条成绩刚在另一页更新过，请核对。' };
      }
    }
    if (old) project.records[project.records.indexOf(old)] = record;
    else project.records.push(record);
    engine.validateProject(project);
    course.revision = uuid();
    write(store);
    return {record};
  }

  function route(path, id, payload) {
    const store = read();
    if (path === '/api/field' && !payload) {
      return {
        serverId: store.id,
        courses: store.courses.filter(c => c.project.classes.some(g => g.students.length))
          .map(({project}) => ({ id: project.id, name: project.name,
            kit: engine.fieldKit(project), records: project.records }))
      };
    }
    const selected = id && store.courses.find(c => c.project.id === id);
    if (payload && !selected) throw new Error('找不到当前课程，请刷新后再试。');
    const course = selected || store.courses[0];
    const current = course.project;
    if (path === '/api/field') return updateField(store, course, payload);
    if (path === '/api/revision') return {revision: course.revision};
    if (path === '/api/project' && !payload) return snapshot(store, course);
    if (!payload || payload.revision !== course.revision) {
      throw new Error('另一页刚更新了本课，请重新载入后再操作。');
    }
    if (path === '/api/assistant') return engine.answer(payload, current, engine.allResults(current));
    let project, summary;
    switch (path) {
      case '/api/new':
        project = {...(payload.project || structuredClone(blank)), id: uuid(), name: payload.name};
        break;
      case '/api/demo':
        if (current.classes.length || current.records.length) throw new Error('演示数据只能载入空课程。');
        project = {...structuredClone(demo), id: current.id, name: current.name};
        break;
      case '/api/merge':
        ({project, summary} = engine.mergeRecords(current, payload.packet, payload.replace === true));
        break;
      case '/api/project':
        project = {...payload.project, id: current.id, name: payload.project?.name ?? current.name};
        break;
      default: throw new Error('演示站不支持这项操作。');
    }
    engine.validateProject(project);
    project.name = project.name.trim();
    const next = {project, revision: uuid()};
    if (store.courses.some(({project:p}) => p.name === project.name && p.id !== project.id)) {
      throw new Error('已有同名课程，请先切换到该课程，或用不同的名称保存。');
    }
    if (path === '/api/new') store.courses.push(next);
    else store.courses[store.courses.indexOf(course)] = next;
    const result = snapshot(store, next);
    write(store);
    return {...result, summary};
  }

  function serialized(action) {
    return navigator.locks ? navigator.locks.request(key, action) : action();
  }

  // Match the desktop protocol without making HTTP requests or passing files to a server.
  async function request(url, options = {}) {
    const target = new URL(url, location.href);
    const path = target.pathname;
    const reply = (data, status=200) => new Response(JSON.stringify(data), {status,
      headers: {'Content-Type':'application/json'}});
    try {
      if (path === '/api/scoresheet' || path === '/api/roster') {
        const input = await options.body.arrayBuffer();
        return reply({sheets: await window.readExcelSheets(input, path === '/api/scoresheet')});
      }
      const payload = options.body ? JSON.parse(options.body) : null;
      const id = payload?.courseId ?? target.searchParams.get('course');
      const result = await serialized(() => route(path, id, payload));
      return reply(result, result.conflict ? 409 : 200);
    } catch (e) {
      return reply({error: e.message || '操作没有完成，请重试。'}, 400);
    }
  }

  function download(kind, courseId) {
    const project = read().courses.find(c => c.project.id === courseId)?.project;
    if (!project) throw new Error('课程已变更，请刷新后重试。');
    const json = x => new Blob([JSON.stringify(x, null, 2)], {type:'application/json'});
    const file = kind === 'xlsx' ? window.exportExcel(project,engine.allResults(project)) :
      json(kind === 'kit' ? engine.fieldKit(project) : project);
    const suffix = {xlsx:'成绩与小分.xlsx',kit:'名单录入包.json',backup:'课程备份.json'}[kind];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = project.name.replace(/[\\/:*?"<>|]/g,'-') + '-' + suffix;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  function bindFiles(root, courseId, report) {
    for (const link of root.querySelectorAll('a[href^="/api/"]')) {
      const kind = link.pathname.split('/').pop();
      if (kind === 'template' || kind === 'empty-template') {
        link.href = kind === 'template' ? 'pe-template.xlsx' : 'pe-blank.xlsx';
        link.download = '';
      } else {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = link.className;
        button.textContent = link.textContent;
        button.dataset.download = kind;
        button.onclick = () => {
          try { download(kind,courseId); }
          catch (err) { report(err.message,true); }
        };
        link.replaceWith(button);
      }
    }
  }

  function reset() {
    if (!confirm('将清除当前浏览器里本演示站的所有课程、试录成绩和待同步草稿，恢复最初的网球示例。需要保留的数据请先下载备份。确定恢复吗？')) return;
    serialized(() => {
      for (const entry of Object.keys(localStorage)) {
        if (entry.startsWith(scope)) localStorage.removeItem(entry);
      }
      location.replace('./');
    });
  }

  window.addEventListener('storage', event => {
    if (event.key === key && !event.newValue) location.replace('./');
  });
  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('reset-demo')?.addEventListener('click',reset);
  });
  window.peWeb = {request, bindFiles, scope};
})();

// Chat history lives in this page only. Local tool results never enter the chat.
(() => {
  const conversations = new Map();
  const courseId = () => state.data.courseId || project().id;

  function session() {
    const id = courseId();
    if (!conversations.has(id)) {
      conversations.set(id, { messages: [], draft: '', summary: false, task: '', error: '' });
    }
    return conversations.get(id);
  }

  function history(messages) {
    return messages.map(({ role, content }) => `
      <div class="node ${role === 'user' ? 'group' : ''}">
        <h3>${role === 'user' ? '我' : 'DeepSeek'}</h3>
        <p style="white-space:pre-wrap;overflow-wrap:anywhere">${safe(content)}</p>
      </div>`).join('');
  }

  function localOutput(result) {
    if (!result) return '';
    const display = (cell) => {
      if (cell == null) return '—';
      return typeof cell === 'number' ? scoreText(cell) : safe(cell);
    };
    const rows = result.rows.map(row => `<tr>${row.map(cell => `<td>${display(cell)}</td>`).join('')}</tr>`);
    return `<section class="card">
      <div class="section-title"><h2>${result.title}</h2><button class="button small" data-teacher="close">收起结果</button></div>
      <p class="hint">${safe(result.message)}</p>
      ${rows.length ? `<div class="table-wrap" style="max-height:430px"><table>
        <thead><tr>${result.columns.map(name => `<th scope="col">${safe(name)}</th>`).join('')}</tr></thead>
        <tbody>${rows.join('')}</tbody></table></div>` : ''}
    </section>`;
  }

  function tools(disabled) {
    const { classes, rules } = project();
    const items = walk(rules).filter(node => !node.children);
    const selectOptions = entries => entries.map(({ id, name }) =>
      `<option value="${safe(id)}">${safe(name)}</option>`).join('');
    const weights = rules.children.map(node => `
      <label class="field">${safe(node.name)}（%）
        <input type="number" step="any" min="0" max="100" required name="weight" value="${safe(node.weight)}">
      </label>`).join('');
    return `<div class="two-col">
      <section class="card">
        <h2>查漏录</h2>
        <p class="hint">按电脑已收到的记录，逐人列出未录、缺考、待补测和免测项目。</p>
        <form data-teacher="missing" class="stack">
          <div class="row">
            <label class="field">考核项目<select name="itemId"><option value="">全部项目</option>${selectOptions(items)}</select></label>
            <label class="field">班级<select name="classId"><option value="">全部班级</option>${selectOptions(classes)}</select></label>
          </div>
          <div><button class="button" type="submit" ${disabled}>本机核对记录</button></div>
        </form>
      </section>
      <section class="card">
        <h2>试算总评权重</h2>
        ${rules.pendingWeights ? '<p class="hint">请先在「评分规则」设好总评权重。</p>' : `
          <p class="hint">输入一组合计为 100% 的权重，在本机预览各班总评变化。</p>
          <form data-teacher="trial" class="stack">
            <div class="row">${weights}</div>
            <div><button class="button" type="submit" ${disabled}>本机试算</button></div>
          </form>`}
      </section>
    </div>`;
  }

  window.teacherView = () => {
    const chat = session();
    const disabled = chat.task ? 'disabled' : '';
    const configured = state.data.assistantReady !== false;
    const result = chat.result?.revision === state.data.revision ? chat.result : null;
    return `<div id="teacher-panel">
      ${heading('教师助手', safe(project().name || '当前课程') + (browserDemo ? ' · 浏览器内核对登记情况和试算成绩。演示站未连接在线 AI。' : ' · 备课、核对登记情况或试算成绩'))}
      ${browserDemo ? '' : `<section class="card">
        <div class="section-title">
          <h2>问 DeepSeek</h2>
          <button type="button" class="button small" data-teacher="clear" ${disabled}>清空对话</button>
        </div>
        ${configured ? '' : '<p class="hint">启用在线问答需在电脑配置 DEEPSEEK_API_KEY，并重新启动登分台。下面的本机工具可直接使用。</p>'}
        <div class="stack" id="teacher-history" style="max-height:340px;overflow:auto" aria-live="polite">${history(chat.messages)}</div>
        <form data-teacher="ask" class="stack">
          <label class="field">问题
            <textarea name="question" maxlength="4000" rows="3" required placeholder="例如，帮我设计一节 45 分钟的网球反手练习课。" ${disabled}>${safe(chat.draft)}</textarea>
          </label>
          <label class="checkbox"><input type="checkbox" name="includeSummary" ${chat.summary ? 'checked' : ''} ${disabled}>
            附上当前课程的汇总人数和登记进度
          </label>
          <div class="actions">
            <button type="submit" class="button primary" ${configured ? disabled : 'disabled'}>发送问题</button>
            <span class="hint">发送问题和最近 6 轮对话给 DeepSeek，自动遮盖当前名单中的姓名和学号。</span>
          </div>
        </form>
      </section>`}
      ${tools(disabled)}
      <p id="teacher-status" role="status" class="${chat.error ? 'import-error' : 'hint'}">${safe(chat.error || chat.task)}</p>
      <div id="teacher-output">${localOutput(result)}</div>
    </div>`;
  };

  function redraw(chat, focus) {
    const panel = document.getElementById('teacher-panel');
    if (!panel || session() !== chat) return;
    panel.outerHTML = window.teacherView();
    const log = document.getElementById('teacher-history');
    if (log) log.scrollTop = log.scrollHeight;
    if (focus) document.getElementById(focus).scrollIntoView({ block: 'nearest' });
  }

  document.addEventListener('input', event => {
    if (!event.target.closest('#teacher-panel form[data-teacher="ask"]')) return;
    const chat = session();
    if (event.target.name === 'question') chat.draft = event.target.value;
    if (event.target.name === 'includeSummary') chat.summary = event.target.checked;
  });

  document.addEventListener('click', event => {
    const button = event.target.closest('#teacher-panel button[data-teacher]');
    if (!button) return;
    const chat = session();
    if (button.dataset.teacher === 'clear') {
      chat.messages = [];
      chat.error = '';
      chat.draft = '';
      chat.summary = false;
    } else if (button.dataset.teacher === 'close') {
      chat.result = null;
    }
    redraw(chat);
  });

  document.addEventListener('submit', async event => {
    const form = event.target.closest('#teacher-panel form[data-teacher]');
    if (!form) return;
    event.preventDefault();
    const chat = session();
    if (chat.task) return;
    const revision = state.data.revision;
    const data = new FormData(form);
    const action = form.dataset.teacher;
    const payload = { action };
    if (action === 'ask') {
      payload.question = data.get('question').trim();
      payload.history = chat.messages.slice(-12);
      payload.includeSummary = data.has('includeSummary');
    } else if (action === 'missing') {
      payload.classId = data.get('classId');
      payload.itemId = data.get('itemId');
    } else if (action === 'trial') {
      payload.weights = data.getAll('weight').map(Number);
    }
    chat.task = action === 'ask' ? '等待 DeepSeek 回复…' : '正在本机处理…';
    chat.error = '';
    document.getElementById('teacher-status').textContent = chat.task;
    const panel = form.closest('#teacher-panel');
    const controls = panel.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled');
    controls.forEach(control => { control.disabled = true; });
    try {
      const reply = await request('/api/assistant', payload);
      if (action === 'ask') {
        chat.messages.push({role: 'user', content: payload.question}, {role: 'assistant', content: reply.message});
        chat.draft = '';
      } else {
        chat.result = {...reply, revision, title: action === 'trial' ? '试算结果' : '核对结果'};
      }
    } catch (error) {
      chat.error = error.message;
    } finally {
      chat.task = '';
      if (action !== 'ask' && panel.isConnected && revision === state.data.revision) {
        controls.forEach(control => { control.disabled = false; });
        const status = document.getElementById('teacher-status');
        status.textContent = chat.error;
        status.classList.toggle('import-error', Boolean(chat.error));
        if (chat.error) chat.result = null;
        const output = document.getElementById('teacher-output');
        output.innerHTML = localOutput(chat.result);
        (chat.error ? status : output).scrollIntoView({ block: 'nearest' });
      } else {
        redraw(chat, chat.error ? 'teacher-status' : 'teacher-history');
      }
    }
  });
})();

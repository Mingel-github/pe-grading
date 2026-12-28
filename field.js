"use strict";

    const browserDemo = window.peWeb;
    const callApi = browserDemo?.request || window.fetch.bind(window);
    const localKey = (browserDemo?.scope || "") + "pe-grading:field:v1";
    const statuses = new Map([
      ["entered", "已录"], ["absent", "缺考"], ["makeup", "待补测"], ["exempt", "免测"],
    ]);
    const itemKinds = new Set(["number", "count", "time", "hits"]);
    const element = (id) => document.getElementById(id);
    const ui = Object.fromEntries([
      "subtitle", "courseSelect", "switchMode", "syncNow", "syncState", "emptyTitle", "emptyText",
      "conflict", "conflictMessage", "keepLocal", "keepRemote", "classNotes", "notesText",
      "openKit", "emptyOpen", "kitFile", "exportRecords", "exportOld", "storageStatus", "fileStatus",
      "empty", "mainPanel", "classSelect", "itemSelect", "studentSearch", "progress",
      "roster", "studentName", "studentId", "entrySummary", "entryForm", "numberFields",
      "valueLabel", "value", "secondsLabel", "seconds", "hint", "saveNext", "entryMessage",
    ].map((id) => [id, element(id)]));

    let kit = null;
    let records = new Map();
    let classId = "";
    let itemId = "";
    let studentId = "";
    let storageIssue = "";
    let unreadableDraft = false;
    let dirty = false;

    // File drafts and paired records are deliberately kept in separate stores.
    const canSync = location.protocol === "http:" || location.protocol === "https:";
    const query = new URLSearchParams(location.search);
    const preview = query.has("preview") && window.parent !== window;
    const syncKey = (browserDemo?.scope || "") + (preview ? "pe-grading:preview:v1" : "pe-grading:paired:v1");
    if (browserDemo && !preview) {
      const back = document.createElement('a');
      back.href = './';
      back.style.cssText = 'color:var(--blue-dark);font-size:14px;display:inline-block;margin-bottom:8px';
      back.textContent = '← 返回登分台';
      document.querySelector('.shell').prepend(back);
    }
    let simulatedOffline = false;
    let initialCourse = query.get("course");
    let token = browserDemo ? null : new URLSearchParams(location.hash.slice(1)).get("pair");
    const freshLink = Boolean(token);
    if (freshLink) history.replaceState(null, "", location.pathname + location.search);
    const synced = canSync && (freshLink || !new URLSearchParams(location.search).has("file"));
    let serverId = "";
    let courses = [];
    let courseId = "";
    let pending = new Map();
    let busy = false;
    let syncRequested = false;
    let connected = false;
    let syncNotice = "";
    let conflictKey = "";

    function cleanText(value) {
      return typeof value === "string" && value.trim().length > 0;
    }

    function validateKit(value) {
      if (value?.kind !== "pe-field-kit" || value.version !== 1 ||
          !Array.isArray(value.classes) || !value.classes.length ||
          !Array.isArray(value.items) || !value.items.length) {
        throw new Error("请使用电脑管理端导出的名单包。名单包需要至少一个有学生的班级和一个项目。");
      }

      const classIds = new Set();
      const classes = value.classes.map((group) => {
        if (!cleanText(group?.id) || !cleanText(group.name) || classIds.has(group.id) ||
            !Array.isArray(group.students)) {
          throw new Error("名单包里有班级缺少信息或编号重复。");
        }
        classIds.add(group.id);
        const studentIds = new Set();
        const students = group.students.map((student) => {
          if (!cleanText(student?.id) || !cleanText(student.name) || studentIds.has(student.id)) {
            throw new Error(`「${group.name}」里有缺少姓名或学号的学生，或学号重复。`);
          }
          studentIds.add(student.id);
          return { id: student.id, name: student.name };
        });
        return { id: group.id, name: group.name, students, notes: cleanText(group.notes) ? group.notes : "" };
      });
      if (!classes.some((group) => group.students.length)) {
        throw new Error("名单包至少需要一个有学生的班级。");
      }

      const itemIds = new Set();
      const items = value.items.map((item) => {
        if (!cleanText(item?.id) || !cleanText(item.name) || itemIds.has(item.id) ||
            !itemKinds.has(item.kind) ||
            (item.max != null && (!Number.isFinite(item.max) || item.max < 0)) ||
            (item.kind === "hits" && (!Number.isSafeInteger(item.max) || item.max < 1))) {
          throw new Error("名单包里有无效的项目、成绩上限或重复项目编号。");
        }
        itemIds.add(item.id);
        return {
          id: item.id, name: item.name, kind: item.kind,
          unit: cleanText(item.unit) ? item.unit : undefined,
          max: item.max ?? undefined,
        };
      });
      return { kind: value.kind, version: 1, classes, items, courseId: value.courseId,
        courseName: cleanText(value.courseName) ? value.courseName : "名单包课程" };
    }

    function recordKey(group, student, item) {
      return JSON.stringify([group, student, item]);
    }

    function restoreDraft(key = localKey) {
      try {
        const saved = localStorage.getItem(key);
        if (!saved) return;
        const draft = JSON.parse(saved);
        const savedKit = validateKit(draft.kit);
        if (!Array.isArray(draft.records)) throw new Error("缺少成绩记录。");
        const savedRecords = new Map();
        for (const record of draft.records) {
          const validValue = record?.status === "entered"
            ? Number.isFinite(record.value) && record.value >= 0
            : record?.value === null;
          if (!cleanText(record?.classId) || !cleanText(record.studentId) ||
              !cleanText(record.itemId) || !statuses.has(record.status) ||
              !validValue || !cleanText(record.updatedAt) || !Number.isFinite(Date.parse(record.updatedAt))) {
            throw new Error("有一条成绩记录格式不正确。");
          }
          savedRecords.set(recordKey(record.classId, record.studentId, record.itemId), record);
        }
        kit = savedKit;
        records = savedRecords;
        classId = draft.classId;
        itemId = draft.itemId;
        studentId = draft.studentId;
      } catch {
        unreadableDraft = true;
        storageIssue = "无法读取设备草稿。当前页面仍可登记，请及时导出，关闭页面会失去新记录。";
      }
    }

    function saveDraft() {
      if (synced) return savePaired();
      if (!kit || unreadableDraft) return false;
      try {
        localStorage.setItem(localKey, JSON.stringify({
          kit, records: Array.from(records.values()), classId, itemId, studentId,
        }));
        storageIssue = "";
        return true;
      } catch {
        storageIssue = "设备草稿保存失败，当前记录仅在此页面中。请立即导出，再关闭页面。";
        return false;
      }
    }

    function pairedKey(record) {
      return JSON.stringify([courseId, record.classId, record.studentId, record.itemId]);
    }

    function savePaired() {
      if (!serverId || unreadableDraft) return false;
      try {
        localStorage.setItem(syncKey + ":" + serverId, JSON.stringify({
          courses, courseId, classId, itemId, studentId, pending: [...pending],
        }));
        localStorage.setItem(syncKey, serverId);
        storageIssue = "";
        return true;
      } catch {
        storageIssue = "本机存储不可用。请保持页面打开，确认上传成功或先导出记录。";
        return false;
      }
    }

    function selectCourse(id) {
      const course = courses.find(entry => entry.id === id) || courses[0];
      courseId = course?.id || "";
      kit = course?.kit || null;
      records = new Map();
      if (!course) return;
      for (const row of course.records) {
        records.set(recordKey(row.classId, row.studentId, row.itemId), row);
      }
      for (const change of pending.values()) {
        if (change.courseId !== courseId) continue;
        const row = change.record;
        records.set(recordKey(row.classId, row.studentId, row.itemId), row);
      }
    }

    function restorePaired(id) {
      serverId = id;
      try {
        const saved = JSON.parse(localStorage.getItem(syncKey + ":" + id));
        if (!saved) return;
        pending = new Map(saved.pending);
        courses = saved.courses;
        classId = saved.classId;
        itemId = saved.itemId;
        studentId = saved.studentId;
        selectCourse(saved.courseId);
      } catch {
        unreadableDraft = true;
        storageIssue = "无法读取同步草稿。请先核对电脑已有记录，本页新记录请及时导出。";
      }
    }

    function rememberConnection() {
      try {
        if (freshLink) localStorage.setItem(syncKey + ":token", token);
        else token = localStorage.getItem(syncKey + ":token");
        const previous = localStorage.getItem(syncKey);
        if (previous && !freshLink) restorePaired(previous);
      } catch {
        storageIssue = "此浏览器无法读取本机草稿。请保持页面打开，确认成绩已同步。";
      }
    }

    function isSameKey(row, target) {
      return row.classId === target.classId && row.itemId === target.itemId && row.studentId === target.studentId;
    }

    function queueRecord(record) {
      const key = pairedKey(record);
      const previous = pending.get(key);
      const course = courses.find(entry => entry.id === courseId);
      const base = previous ? previous.base : course.records.find(row => isSameKey(row, record)) || null;
      const student = currentClass().students.find(entry => entry.id === record.studentId);
      const label = [course.name, currentClass().name, currentItem().name, student.name, student.id].join(" · ");
      const change = { courseId, record, base, label, item: currentItem() };
      if (previous && "conflict" in previous) change.conflict = previous.conflict;
      pending.set(key, change);
    }

    function renderSync() {
      ui.syncNow.hidden = !synced;
      ui.syncNow.disabled = busy;
      ui.switchMode.hidden = !canSync || preview;
      ui.switchMode.textContent = synced ? "文件录入" : browserDemo ? "返回试录" : "连接电脑";
      ui.openKit.hidden = synced;
      ui.emptyOpen.hidden = synced;
      ui.conflict.hidden = true;
      ui.subtitle.textContent = synced ? "保存后自动上传，断网可继续登记。" : "文件模式 · 录完后导出记录交回电脑。";
      if (browserDemo && synced) {
        ui.subtitle.textContent = "网页演示 · 仅与当前浏览器的登分台同步。";
        ui.keepRemote.textContent = "采用登分台记录";
      }
      if (!synced) {
        ui.syncState.textContent = "";
        return;
      }
      ui.emptyTitle.textContent = !serverId ? "连接电脑获取名单" : "还没有可登记的班级";
      ui.emptyText.textContent = !serverId ? "使用电脑端提供的配对链接打开，或切换到文件录入。" :
        "请在电脑端导入登分表或建立名单，再点「刷新同步」。";
      const rejected = [...pending.values()].find(change => change.error);
      const label = busy ? "同步中…" : syncNotice ||
        (!connected ? "等待连接" : pending.size ? "已连接" : "已同步");
      ui.syncState.classList.toggle("warning", Boolean(syncNotice || pending.size));
      ui.syncState.textContent = [label, pending.size ? (browserDemo ? "待同步 " : "待上传 ") + pending.size + " 条" : "",
        rejected ? rejected.label + " · " + rejected.error : ""].filter(Boolean).join(" · ");
      for (const [key, change] of pending) {
        if (!("conflict" in change)) continue;
        conflictKey = key;
        ui.conflict.hidden = false;
        const local = describeRecord(change.item, change.record);
        const remote = describeRecord(change.item, change.conflict);
        ui.conflictMessage.textContent = change.label + " 有不同记录。本机为 " + local + "，电脑为 " + remote + "。";
        break;
      }
    }

    function setRemote(change, record) {
      const course = courses.find(entry => entry.id === change.courseId);
      if (!course) return;
      course.records = course.records.filter(row => !isSameKey(row, change.record));
      if (record) course.records.push(record);
    }

    function resolveConflict(keepLocal) {
      const change = pending.get(conflictKey);
      if (!change || !("conflict" in change) || !mayNavigate()) return;
      setRemote(change, change.conflict);
      if (keepLocal) {
        change.base = change.conflict;
        delete change.conflict;
      } else {
        pending.delete(conflictKey);
      }
      selectCourse(courseId);
      savePaired();
      render();
      synchronize(!keepLocal);
    }

    async function fieldRequest(payload) {
      if (simulatedOffline) throw new Error("模拟断网中，恢复连接后自动同步");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 9000);
      const headers = {};
      if (token) headers.Authorization = "Bearer " + token;
      if (payload) headers["Content-Type"] = "application/json";
      try {
        const response = await callApi("/api/field", {
          method: payload ? "POST" : "GET", headers, cache: "no-store",
          body: payload ? JSON.stringify(payload) : undefined, signal: controller.signal,
        });
        if ([401, 403].includes(response.status)) {
          if (!token && !serverId && !new URLSearchParams(location.search).has("connect")) {
            location.replace(location.pathname + "?file=1");
          }
          throw new Error("请用电脑上最新的配对链接重新打开");
        }
        const data = await response.json();
        if (response.ok || (payload && [400, 409].includes(response.status))) {
          return { status: response.status, data };
        }
        throw new Error(data.error || "电脑暂时无法接收记录");
      } catch (error) {
        if (error instanceof TypeError || error instanceof SyntaxError || error.name === "AbortError") {
          throw new Error("暂时连不上电脑，连接恢复后自动重试");
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }

    async function refreshFromOffice() {
      const { data } = await fieldRequest();
      if (!cleanText(data.serverId) || !Array.isArray(data.courses)) throw new Error("电脑没有返回有效名单");
      if (serverId && serverId !== data.serverId) throw new Error("电脑数据库已切换，请用新配对链接打开");
      if (!serverId) restorePaired(data.serverId);
      // Do not change the grading context underneath an unfinished edit.
      if (dirty) return;
      courses = data.courses
        .filter(course => course.kit.classes.some(group => group.students.length) && course.kit.items.length)
        .map(course => ({id: course.id, name: course.name, kit: validateKit(course.kit), records: course.records}));
      for (const [key, change] of pending) {
        if (!("conflict" in change)) continue;
        const course = courses.find(entry => entry.id === change.courseId);
        if (!course) continue;
        const current = course.records.find(row => isSameKey(row, change.record));
        if (current?.status === change.record.status && current.value === change.record.value) {
          pending.delete(key);
        } else {
          change.conflict = current || null;
        }
      }
      if (initialCourse && courses.some(course => course.id === initialCourse)) {
        if (courseId !== initialCourse || classId !== query.get("class")) studentId = "";
        courseId = initialCourse;
        classId = query.get("class") || "";
      }
      initialCourse = null;
      selectCourse(courseId);
      render();
      savePaired();
    }

    async function sendChange(key, sent) {
      const { status, data } = await fieldRequest({
        serverId, courseId: sent.courseId, record: sent.record, base: sent.base,
      });
      const latest = pending.get(key);
      if (!latest) return;
      if (status === 409 && "current" in data) {
        latest.conflict = data.current;
      } else if (status >= 400) {
        latest.error = data.error || "请更正本条记录并重试";
      } else {
        if (!data.record || !isSameKey(data.record, sent.record)) throw new Error("请核对电脑端接收结果");
        setRemote(sent, data.record);
        // A second local save may already be queued while the first request is in flight.
        if (latest === sent) pending.delete(key);
        else latest.base = data.record;
      }
      savePaired();
      renderSync();
    }

    async function synchronize(refresh = false) {
      if (!synced) return;
      if (busy) {
        syncRequested = true;
        return;
      }
      busy = true;
      syncNotice = "";
      renderSync();
      try {
        if (!connected || refresh) await refreshFromOffice();
        connected = true;
        for (const [key, change] of [...pending]) {
          if (pending.get(key) !== change || "conflict" in change) continue;
          if (change.error && !refresh) continue;
          const course = courses.find(entry => entry.id === change.courseId);
          const item = course?.kit.items.find(entry => entry.id === change.record.itemId);
          if (!item || item.kind !== change.item.kind || item.max !== change.item.max || item.unit !== change.item.unit) {
            change.error = "电脑上的课程或项目已变更，请核对后重试";
            continue;
          }
          await sendChange(key, change);
        }
      } catch (error) {
        connected = false;
        syncNotice = error.message;
      } finally {
        busy = false;
        if (kit) renderRoster();
        refreshStorageStatus();
        if (syncRequested) {
          syncRequested = false;
          synchronize(true);
        }
      }
    }

    function currentClass() {
      return kit.classes.find((group) => group.id === classId);
    }

    function currentItem() {
      return kit.items.find((item) => item.id === itemId);
    }

    function recordFor(id) {
      return records.get(recordKey(classId, id, itemId));
    }

    function availableStudents() {
      const query = ui.studentSearch.value.trim().toLocaleLowerCase();
      return currentClass().students.filter((student) =>
        student.name.toLocaleLowerCase().includes(query) || student.id.toLocaleLowerCase().includes(query));
    }

    function formatValue(item, value) {
      if (item.kind === "time") {
        return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
      }
      if (item.kind === "hits") return `${value}/${item.max}`;
      return item.unit ? `${value} ${item.unit}` : String(value);
    }

    function describeRecord(item, record) {
      if (!record) return "未录";
      return record.status === "entered" ? formatValue(item, record.value) : statuses.get(record.status);
    }

    function bannerMessage(message) {
      ui.fileStatus.textContent = message;
      ui.fileStatus.hidden = message.length === 0;
    }

    function entryMessage(message, error = false) {
      ui.entryMessage.textContent = message;
      ui.entryMessage.classList.toggle("error", error);
    }

    function refreshStorageStatus() {
      renderSync();
      const { active, old } = splitRecords(kit);
      const oldDescription = old.length ? `另有 ${old.length} 条旧记录可单独导出。` : "";
      ui.storageStatus.classList.toggle("warning", Boolean(storageIssue));
      ui.storageStatus.textContent = storageIssue ||
        (kit && !synced ? `本设备已保存 ${active.length} 条当前记录。${oldDescription}` : "");
      ui.exportRecords.disabled = active.length === 0;
      ui.exportOld.hidden = old.length === 0;
    }

    function listOptions(select, entries, value) {
      select.replaceChildren(...entries.map((entry) => new Option(entry.name, entry.id)));
      select.value = value;
    }

    function syncSelection() {
      const selectedClass = currentClass();
      const group = selectedClass?.students.length ? selectedClass :
        kit.classes.find((entry) => entry.students.length);
      classId = group.id;
      itemId = (currentItem() || kit.items[0]).id;
      if (!group.students.some((student) => student.id === studentId)) {
        studentId = group.students[0].id;
      }
    }

    function renderRoster(scrollToCurrent = false) {
      const group = currentClass();
      const item = currentItem();
      const completed = group.students.filter((student) => recordFor(student.id)).length;
      ui.progress.textContent = `${completed} / ${group.students.length} 已登记`;
      const oldScroll = ui.roster.scrollTop;
      ui.roster.replaceChildren();
      for (const student of availableStudents()) {
        const record = recordFor(student.id);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "student";
        button.setAttribute("aria-current", String(student.id === studentId));
        const identity = document.createElement("span");
        const name = document.createElement("strong");
        const id = document.createElement("small");
        name.textContent = student.name;
        id.textContent = student.id;
        identity.append(name, id);
        const result = document.createElement("span");
        result.className = record?.status === "entered" ? "result done" : "result";
        result.textContent = describeRecord(item, record);
        if (synced && record && pending.has(pairedKey(record))) {
          result.className = "result waiting";
          result.textContent += " · 待传";
        }
        button.append(identity, result);
        button.addEventListener("click", () => selectStudent(student.id));
        ui.roster.append(button);
      }
      if (!ui.roster.childElementCount) {
        const message = document.createElement("p");
        message.className = "muted";
        message.textContent = "没有匹配的学生。";
        ui.roster.append(message);
      }
      ui.roster.scrollTop = oldScroll;
      if (scrollToCurrent) {
        const button = ui.roster.querySelector('[aria-current="true"]');
        const row = button?.getBoundingClientRect();
        const scroller = ui.roster.getBoundingClientRect();
        if (row && row.top < scroller.top) {
          ui.roster.scrollTop += row.top - scroller.top;
        } else if (row && row.bottom > scroller.bottom) {
          ui.roster.scrollTop += row.bottom - scroller.bottom;
        }
      }
    }

    function toggleNumberFields() {
      ui.numberFields.hidden = ui.entryForm.elements.status.value !== "entered";
    }

    function renderEntry() {
      const student = currentClass().students.find((entry) => entry.id === studentId);
      const item = currentItem();
      const record = recordFor(studentId);
      const hasValue = record?.status === "entered";
      const isTime = item.kind === "time";
      ui.studentName.textContent = student.name;
      ui.studentId.textContent = `学号 ${student.id} · ${item.name}`;
      ui.entrySummary.textContent = describeRecord(item, record);
      ui.entryForm.elements.status.value = record?.status ?? "entered";
      ui.value.value = hasValue ? String(isTime ? Math.floor(record.value / 60) : record.value) : "";
      ui.seconds.value = hasValue && isTime ? String(record.value % 60) : "";
      ui.secondsLabel.hidden = !isTime;
      ui.value.step = item.kind === "number" ? "any" : "1";
      ui.value.inputMode = item.kind === "number" ? "decimal" : "numeric";
      ui.value.max = !isTime && item.max != null ? String(item.max) : "";
      ui.valueLabel.textContent = isTime ? "分" : item.kind === "hits" ? "命中球数" : item.unit ? `原始成绩（${item.unit}）` : "原始成绩";
      ui.hint.textContent = isTime ? "秒填写 0 到 59。整分成绩的秒数填 0。" :
        item.kind === "hits" ? `本项目试球数为 ${item.max} 球，命中 0 球填 0。` :
          item.max != null ? `可录范围为 0 到 ${item.max}。` : "";
      toggleNumberFields();
      dirty = false;
    }

    function render() {
      ui.empty.hidden = Boolean(kit);
      ui.mainPanel.hidden = !kit;
      refreshStorageStatus();
      if (!kit) return;
      syncSelection();
      const options = synced ? courses : [{id: "", name: kit.courseName}];
      listOptions(ui.courseSelect, options, synced ? courseId : "");
      ui.courseSelect.disabled = !synced;
      listOptions(ui.itemSelect, kit.items, itemId);
      listOptions(ui.classSelect, kit.classes.filter((group) => group.students.length), classId);
      ui.notesText.textContent = currentClass().notes;
      ui.classNotes.hidden = !currentClass().notes;
      renderRoster();
      renderEntry();
    }

    function mayNavigate() {
      return !dirty || window.confirm("当前录入还未保存。放弃这次编辑并继续？");
    }

    function selectStudent(id) {
      if (id === studentId || !mayNavigate()) return;
      studentId = id;
      renderRoster();
      renderEntry();
      entryMessage("");
      saveDraft();
      refreshStorageStatus();
    }

    function changeSelection(event) {
      const select = event.target;
      if (!mayNavigate()) {
        if (select === ui.courseSelect) select.value = courseId;
        else select.value = select === ui.classSelect ? classId : itemId;
        return;
      }
      if (select === ui.courseSelect) {
        selectCourse(select.value);
        classId = "";
        itemId = "";
        studentId = "";
        ui.studentSearch.value = "";
      } else if (select === ui.classSelect) {
        classId = select.value;
        studentId = "";
        ui.studentSearch.value = "";
      } else {
        itemId = select.value;
      }
      render();
      entryMessage("");
      saveDraft();
      refreshStorageStatus();
    }

    function parseInput(item) {
      const rawValue = ui.value.value;
      const input = ui.value.valueAsNumber;
      if (rawValue === "" || !Number.isFinite(input) || input < 0) {
        throw new Error("请输入大于或等于 0 的原始成绩。");
      }
      if (item.kind !== "number" && !Number.isSafeInteger(input)) {
        throw new Error("该项目需要填写整数。");
      }
      let value = input;
      if (item.kind === "time") {
        const seconds = ui.seconds.valueAsNumber;
        if (!Number.isInteger(seconds) || seconds < 0 || seconds > 59) {
          throw new Error("请输入 0 到 59 之间的整数秒。");
        }
        value = input * 60 + seconds;
        if (!Number.isSafeInteger(value)) throw new Error("时间超出可录范围。");
      }
      if (item.max != null && value > item.max) {
        const limit = item.kind === "time" ? formatValue(item, item.max) : String(item.max);
        throw new Error(`成绩不能超过 ${limit}。`);
      }
      return value;
    }

    function saveEntry(event) {
      event.preventDefault();
      const item = currentItem();
      const status = ui.entryForm.elements.status.value;
      let value = null;
      try {
        if (status === "entered") value = parseInput(item);
      } catch (error) {
        entryMessage(error.message, true);
        return;
      }

      const group = currentClass();
      const student = group.students.find((entry) => entry.id === studentId);
      const record = {
        classId, studentId, itemId, status, value, updatedAt: new Date().toISOString(),
      };
      if (synced) queueRecord(record);
      records.set(recordKey(classId, studentId, itemId), record);
      const advance = event.submitter === ui.saveNext;
      const filtered = availableStudents();
      const list = filtered.some((entry) => entry.id === studentId) ? filtered : group.students;
      const next = advance ? list[list.findIndex((entry) => entry.id === studentId) + 1] : null;
      if (next) studentId = next.id;
      const persisted = saveDraft();
      renderRoster(advance);
      renderEntry();
      refreshStorageStatus();
      const suffix = advance && !next ? "，已到名单末尾。" : "。";
      entryMessage(`${student.name}${persisted ? "已保存" : "已记入当前页面，请导出备份"}${suffix}`, !persisted);
      if (next && status === "entered") ui.value.focus({ preventScroll: true });
      if (synced) synchronize();
    }

    function splitRecords(value) {
      const active = [];
      const old = [];
      if (!value) return { active, old };
      const classStudents = new Map(value.classes.map((group) => [
        group.id, new Set(group.students.map((student) => student.id)),
      ]));
      const items = new Map(value.items.map((item) => [item.id, item]));
      for (const record of records.values()) {
        const item = items.get(record.itemId);
        const fitsItem = item && (record.status !== "entered" ||
          ((item.max == null || record.value <= item.max) &&
            (item.kind === "number" || Number.isSafeInteger(record.value))));
        const fitsRoster = classStudents.get(record.classId)?.has(record.studentId);
        (fitsItem && fitsRoster ? active : old).push(record);
      }
      return { active, old };
    }

    async function importKit(event) {
      const file = event.target.files[0];
      event.target.value = "";
      if (!file || synced || !mayNavigate()) return;
      try {
        const nextKit = validateKit(JSON.parse((await file.text()).replace(/^\uFEFF/, "")));
        const differentCourse = kit && nextKit.courseId !== kit.courseId;
        if (differentCourse) {
          if (!saveDraft()) {
            bannerMessage("当前课程草稿无法保存。请先导出记录，再换课程。");
            return;
          }
          const previousKey = localKey + ":" + (kit.courseId || "legacy");
          localStorage.setItem(previousKey, localStorage.getItem(localKey));
          kit = null;
          records = new Map();
          classId = itemId = studentId = "";
          restoreDraft(localKey + ":" + (nextKit.courseId || "legacy"));
        }
        const unmatched = splitRecords(nextKit).old.length;
        if (!differentCourse && unmatched && !window.confirm(
          `有 ${unmatched} 条记录与新名单包不匹配。它们会保留，之后可用“导出旧记录”单独下载。继续导入？`
        )) return;
        kit = nextKit;
        ui.studentSearch.value = "";
        syncSelection();
        saveDraft();
        bannerMessage(unmatched ? `已保留 ${unmatched} 条与当前名单包不匹配的旧记录。` : "");
        render();
        entryMessage("名单包已打开。");
      } catch (error) {
        bannerMessage(error instanceof SyntaxError ? "无法读取名单包。请选择电脑管理端导出的 JSON 文件。" : error.message);
      }
    }

    function exportRecords(previous = false) {
      const { active, old } = splitRecords(kit);
      const selected = previous ? old : active;
      if (!selected.length) return;
      if (dirty && !window.confirm("当前编辑还未保存。只导出已登记的记录？")) return;
      const payload = {
        kind: "pe-field-records",
        version: 1,
        courseId: synced ? courseId : kit.courseId,
        records: selected,
      };
      const file = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      const timestamp = new Date();
      const day = [timestamp.getFullYear(), timestamp.getMonth() + 1, timestamp.getDate()]
        .map((part) => String(part).padStart(2, "0")).join("-");
      const clock = [timestamp.getHours(), timestamp.getMinutes(), timestamp.getSeconds()]
        .map((part) => String(part).padStart(2, "0")).join("");
      link.download = `${previous ? "体育旧记录" : "体育原始记录"}-${day}-${clock}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      entryMessage(`已请求下载 ${selected.length} 条原始记录。请在下载目录核对文件。`);
    }

    ui.openKit.addEventListener("click", () => ui.kitFile.click());
    ui.emptyOpen.addEventListener("click", () => ui.kitFile.click());
    ui.kitFile.addEventListener("change", importKit);
    ui.exportRecords.addEventListener("click", () => exportRecords());
    ui.exportOld.addEventListener("click", () => exportRecords(true));
    ui.courseSelect.addEventListener("change", changeSelection);
    ui.classSelect.addEventListener("change", changeSelection);
    ui.itemSelect.addEventListener("change", changeSelection);
    ui.studentSearch.addEventListener("input", () => renderRoster());
    ui.entryForm.addEventListener("input", () => {
      dirty = true;
      toggleNumberFields();
    });
    ui.entryForm.addEventListener("submit", saveEntry);
    window.addEventListener("beforeunload", (event) => {
      if (dirty || (storageIssue && records.size)) event.preventDefault();
    });
    ui.keepLocal.addEventListener("click", () => resolveConflict(true));
    ui.keepRemote.addEventListener("click", () => resolveConflict(false));
    ui.switchMode.addEventListener("click", () => {
      const next = new URL(location.href);
      if (synced) {
        next.searchParams.delete("connect");
        next.searchParams.set("file", "1");
      } else {
        next.searchParams.delete("file");
        next.searchParams.set("connect", "1");
      }
      location.assign(next);
    });
    ui.syncNow.addEventListener("click", () => synchronize(true));
    if (synced) {
      if (preview) {
        window.addEventListener("message", event => {
          if (event.origin !== location.origin || event.source !== window.parent ||
              typeof event.data?.offline !== "boolean") return;
          simulatedOffline = event.data.offline;
          synchronize(true);
        });
      }
      rememberConnection();
      window.addEventListener("online", () => synchronize(true));
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) synchronize(true);
      });
      window.setInterval(() => {
        if (!busy && !document.hidden && (!dirty || pending.size)) synchronize(true);
      }, 15000);
    } else {
      restoreDraft();
    }
    render();
    if (synced) synchronize(true);

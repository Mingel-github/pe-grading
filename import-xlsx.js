// Read XLSX files entirely inside this tab. The returned shape matches roster.py.
(() => {
  'use strict';
  const MB = 1024 * 1024;
  const malformed = '无法读取 Excel 文件，请选择未加密的 .xlsx 工作簿。';
  const tooLarge = 'Excel 工作簿内容过多，请将需要的名单另存为较小的工作簿。';
  class SheetError extends Error {}
  function fail(message = malformed) { throw new SheetError(message); }

  // Damaged workbook data must not silently change a name, ID or item.
  const crcTable = Uint32Array.from({length:256}, (_, n) => {
    for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  function crc32(bytes) {
    let sum = -1;
    for (const byte of bytes) sum = crcTable[(sum ^ byte) & 255] ^ (sum >>> 8);
    return (~sum) >>> 0;
  }

  // Read only the XML members referenced by the workbook. Use the central directory
  // so files containing data descriptors (streaming Excel writers) also work.
  function openArchive(data) {
    if (!data?.byteLength || data.byteLength > 8 * MB) fail('请上传 8 MB 以内的 Excel（.xlsx）文件。');
    const bytes = new Uint8Array(data);
    const view = new DataView(bytes.buffer);
    const u16 = at => view.getUint16(at, true);
    const u32 = at => view.getUint32(at, true);
    let end = bytes.length - 22;
    const min = Math.max(0, end - 65535);
    while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end+20) !== bytes.length)) end--;
    if (end < min || u32(end+4) !== 0 || u16(end+8) !== u16(end+10)) fail();
    const files = new Map(), decoder = new TextDecoder();
    let offset = u32(end+16), consumed = 0;
    for (let i = 0; i < u16(end+10); i++) {
      if (offset+46 > end || u32(offset) !== 0x02014b50) fail();
      const last = offset + 46 + u16(offset+28);
      const path = decoder.decode(bytes.subarray(offset+46, last));
      if (files.has(path)) fail();
      files.set(path, offset);
      offset = last + u16(offset+30) + u16(offset+32);
    }
    if (offset !== end) fail();

    return async path => {
      const file = files.get(path);
      if (file == null || u16(file+8) & 1) fail();
      const method = u16(file+10), length = u32(file+20), size = u32(file+24), local = u32(file+42);
      consumed += size;
      if (size > 12 * MB || consumed > 40 * MB) fail(tooLarge);
      if (local+30 > end || u32(local) !== 0x04034b50) fail();
      const start = local + 30 + u16(local+26) + u16(local+28);
      if (start + length > u32(end+16)) fail();
      let raw = bytes.subarray(start, start + length);
      if (method === 8) {
        let inflate;
        try { inflate = new DecompressionStream('deflate-raw'); }
        catch { fail('浏览器不支持读取压缩工作簿，请更新浏览器再试。'); }
        const reader = new Blob([raw]).stream().pipeThrough(inflate).getReader();
        raw = new Uint8Array(size);
        let written = 0;
        while (true) {
          const {value, done} = await reader.read();
          if (done) break;
          if (written + value.length > size) { await reader.cancel(); fail(); }
          raw.set(value, written);
          written += value.length;
        }
        if (written !== size) fail();
      } else if (method !== 0 || length !== size) fail();
      if (crc32(raw) !== u32(file+16)) fail('Excel 文件已损坏，请重新保存工作簿。');

      const encoding = raw[0] === 255 ? 'utf-16le' : raw[0] === 254 ? 'utf-16be' : 'utf-8';
      const xml = new TextDecoder(encoding, {fatal: true}).decode(raw);
      if (xml.includes('<!DOCTYPE')) fail('Excel 文件包含无法读取的 XML 声明。');
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      if (doc.getElementsByTagNameNS('*', 'parsererror').length) fail();
      return doc.documentElement;
    };
  }

  const children = (node, tag) => Array.from(node?.children || []).filter(child => child.localName === tag);
  const first = (node, tag) => children(node, tag)[0];
  const richText = node => [...children(node, 't'), ...children(node, 'r').flatMap(run => children(run, 't'))]
    .map(t => t.textContent).join('');

  function decodeCell(cell, strings) {
    const type = cell.getAttribute('t') || 'n';
    let value = type === 'inlineStr' ? richText(first(cell, 'is')) : first(cell, 'v')?.textContent || '';
    if (type === 's') {
      if (!/^\d+$/.test(value) || +value >= strings.length) fail('Excel 文本索引无效，请重新保存工作簿。');
      value = strings[+value];
    }
    const text = value.replace(/_x([\da-fA-F]{4})_/g, (_,hex) => String.fromCharCode(parseInt(hex,16))).trim();
    return {text, type, style: cell.getAttribute('s'), formula: !!first(cell, 'f')};
  }

  function zeroWidths(styles) {
    const formats = new Map();
    for (const fmt of children(first(styles,'numFmts'), 'numFmt')) {
      const code = fmt.getAttribute('formatCode') || '';
      if (/^0{1,160}$/.test(code)) formats.set(fmt.getAttribute('numFmtId'), code.length);
    }
    return children(first(styles,'cellXfs'),'xf').map(xf => formats.get(xf.getAttribute('numFmtId')) || 0);
  }

  function numericId(raw, width, row) {
    if (!/^\+?\d+(?:\.\d*)?(?:e[+-]?\d+)?$/i.test(raw)) fail('第 ' + row + ' 行学号格式有误。');
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) fail('第 ' + row + ' 行学号请填写整数或文本。');
    if (n >= 1e15) fail('第 ' + row + ' 行学号超过 15 位，请用文本格式保存原始学号。');
    return String(n).padStart(width || 0, '0');
  }

  const note = /^(?:注(?:意事项|意)?[：:]|备注|说明|填表|评分(?:办法|标准|说明)|登记说明|填写说明|任课教师|教师签字|教师签名|签名|制表人|负责人|合计|统计|平均分)/;
  const classLabel = /^(?:教学班名称|教学班级|教学班|班级名称|班级)$/;
  const courseLabel = /^(?:课程名称|课程名|课程)$/;
  const metadata = /(?:^|[\s，,；;|])(课程名称|课程名|课程|教学班名称|教学班级|教学班|班级名称|班级|任课教师|授课教师|教师|学期|学年|星期|时间|地点|上课时间|上课地点|课程代码|课程编号|课号)\s*(?:[:：]\s*|\s+|$)/g;
  const excluded = /^(?:序号|编号|序|性别|年龄|班级(?:名称)?|教学班(?:级|名称)?|行政班|院系|院校|学院|年级|系别|专业|学期|学年|学分|课程(?:名|名称|代码|编号)?|课号|学号|姓名|证件号|身份证号|联系方式|手机号|上课时间|上课地点|任课教师|授课教师|.*签名|.*签字|备注.*|说明|状态|登记状态|成绩状态|排名|名次|等级|合计|小计|总评.*|总分.*|总成绩.*|综合成绩|最终成绩|加权.*|.*(?:组分|总评|总成绩|总分|小计|合计)|核对备注)$/;
  const percent = /(?<![.\d])(\d{1,3}(?:\.\d+)?)[%％]/g;
  const unit = /[(（](?:分钟|分秒|分[：:.．]秒|秒|分|次|个|球|米|厘米|cm|m|%|％|(?:共|满|每人)?\d+球|\d+(?:\.\d+)?[%％])[)）]/gi;
  const control = /[\x00-\x1f\ud800-\udfff]/u;

  function itemFromHeader(header) {
    const label = header.replace(/\s+/g,'');
    if (!label || label.includes('｜')) return;
    const name = label.replace(unit,'').replace(percent,'').replace(/^[，,、·-]+|[，,、·-]+$/g,'');
    if (!name || excluded.test(name)) return;
    const item = {name, kind:'number', unit:'分', selected:true};
    const weights = [...label.matchAll(percent)];
    if (weights.length === 1 && +weights[0][1] <= 100) item.weight = +weights[0][1];
    if (/\d分(?:[)）]|$)/.test(label) && !/秒|计时|用时/.test(label)) item.needsRule = true;
    const attempts = label.match(/(\d{1,4})球/);
    if (attempts && +attempts[1]) Object.assign(item, {kind:'hits', unit:'球', max:+attempts[1]});
    else if (/命中|投中|击中|进球|[（(]球[）)]/.test(label)) Object.assign(item,{kind:'count',unit:'球'});
    else if (/用时|计时|分秒|秒|千米跑|长跑|短跑|\d+米(?:跑)?$|\d+米跑|跑步/.test(name) || label.includes('秒')) Object.assign(item,{kind:'time',unit:'秒'});
    else if (/引体|俯卧撑|跳绳|仰卧起坐|单杠|次数|[（(][次个][）)]/.test(label)) Object.assign(item,{kind:'count',unit:'次'});
    else if (/厘米|[（(]cm[）)]/i.test(label)) item.unit = '厘米';
    else if (/[（(](?:米|m)[）)]/i.test(label)) item.unit = '米';
    else if (!/考勤|出勤|课堂|平时|参与|纪律|表现|体能|技术|专项|得分|成绩|分$|[（(]分[）)]/.test(label)) item.selected = false;
    return item;
  }

  function details(lines, classes, courses) {
    const result = {notes:lines.join('\n'), courseName:'', className:''};
    if (result.notes.length > 32767 || control.test(result.notes.replace(/[\n\r\t]/g,''))) fail('登分说明过长或含特殊控制符，请检查表头和表尾。');
    for (const line of lines) {
      const matches = [...line.matchAll(metadata)];
      matches.forEach((match, index) => {
        const value = line.slice(match.index + match[0].length, matches[index+1]?.index)
          .split(' | ')[0].replace(/^[ ：:，,；;|]+|[ ：:，,；;|]+$/g,'');
        if (value && classLabel.test(match[1])) result.className = value;
        if (value && courseLabel.test(match[1])) result.courseName = value;
      });
    }
    if (classes.size > 1 || courses.size > 1) fail('同一张工作表包含多个课程或班级，请按课程和教学班分别放在独立工作表。');
    result.className ||= [...classes][0] || '';
    result.courseName ||= [...courses][0] || '';
    return result;
  }

  function readSheet(xml, strings, widths, scoresheet) {
    const students = [], notes = [], items = [];
    const seen = new Set(), classes = new Set(), courses = new Set();
    const headers = new Map(), filled = new Map();
    let idColumn, nameColumn, index = 0;
    for (const row of children(first(xml,'sheetData'),'row')) {
      const n = row.getAttribute('r') || String(index+1);
      const cells = new Map();
      index++;
      let col = 0;
      for (const cell of children(row,'c')) {
        const address = cell.getAttribute('r');
        if (address) {
          const letters = /^([A-Z]{1,3})[1-9]\d*$/.exec(address);
          if (!letters) fail('单元格位置格式有误。');
          col = [...letters[1]].reduce((v,l) => v * 26 + l.charCodeAt(0) - 64, 0);
        } else col++;
        cells.set(col, decodeCell(cell, strings));
      }
      const line = () => [...cells.values()].map(x=>x.text).filter(Boolean).join(' | ');
      if (!idColumn) {
        const ids = [], names = [];
        for (const [k, cell] of cells) {
          const label = cell.text.replace(/\s+/g,'');
          if (/^(?:学号|学生学号|学籍号)$/.test(label)) ids.push(k);
          if (/^(?:姓名|学生姓名)$/.test(label)) names.push(k);
        }
        if (ids.length && names.length) {
          if (ids.length !== 1 || names.length !== 1) fail('找到重复的学号或姓名列，请保留一列学号和一列姓名。');
          idColumn = ids[0]; nameColumn = names[0];
          for (const [k, cell] of cells) if (k !== idColumn && k !== nameColumn && cell.text) headers.set(k,cell.text);
        } else if (scoresheet && line()) notes.push(line());
        continue;
      }

      const idCell = cells.get(idColumn), nameCell = cells.get(nameColumn);
      let id = idCell?.text || '';
      const name = nameCell?.text || '';
      if (scoresheet && (!id || !name)) {
        const text = line();
        if (note.test(text)) { notes.push(text); continue; }
        if (!id && !name && text) {
          if (!students.length && ![...cells.values()].some(c=>c.formula)) {
            const parents = [];
            for (const [k,cell] of cells) {
              if (!cell.text) continue;
              if (headers.has(k) && headers.get(k) !== cell.text) parents.push(headers.get(k));
              headers.set(k,cell.text);
            }
            if (parents.length) notes.push('上层表头 | ' + parents.join(' | '));
          } else notes.push(text);
          continue;
        }
      }
      for (const cell of [idCell, nameCell]) {
        if (cell && (['e','b','d'].includes(cell.type) || (!cell.text && cell.formula))) fail('第 ' + n + ' 行的学号或姓名需要有效的单元格值。');
      }
      if (!id && !name) continue;
      if (!id || !name) fail('第 ' + n + ' 行缺少' + (id ? '姓名' : '学号') + '。');
      if (idCell.type === 'n') id = numericId(id, widths[idCell.style], n);
      if ([id,name].some(s=>s.length > 160 || control.test(s))) fail('第 ' + n + ' 行的学号或姓名过长，或含换行、制表符等控制字符。');
      if (seen.has(id)) fail('第 ' + n + ' 行的学号 ' + id + ' 重复。');
      seen.add(id);
      students.push({id,name});
      if (scoresheet) for (const [k,cell] of cells) {
        if (!headers.has(k)) continue;
        if ((cell.text || cell.formula) && !filled.has(k)) filled.set(k,n);
        if (cell.text && classLabel.test(headers.get(k))) classes.add(cell.text);
        if (cell.text && courseLabel.test(headers.get(k))) courses.add(cell.text);
      }
    }
    if (!idColumn) fail('请在同一行填写“学号”和“姓名”表头。');
    if (!scoresheet) {
      if (!students.length) fail('表头下面没有学生记录。');
      return {students};
    }
    for (const [col,header] of [...headers].sort((a,b)=>a[0]-b[0])) {
      const item = itemFromHeader(header);
      if (!item) continue;
      if (filled.has(col)) {
        if (item.selected) fail('第 ' + filled.get(col) + ' 行「' + header + '」已有成绩或公式，请选用原始成绩列为空的登分表。');
        notes.push('「' + header + '」列已有内容，未作为空白登分项目导入。');
      } else items.push(item);
    }
    if (!students.length && !items.length) fail('没有找到学生或考核项目，请检查选中的工作表。');
    return {students, items, ...details(notes,classes,courses)};
  }

  window.readExcelSheets = async function(data, scoresheet = true) {
    try {
      const readXml = openArchive(data);
      const workbook = await readXml('xl/workbook.xml');
      const rels = await readXml('xl/_rels/workbook.xml.rels');
      const sheets = [], paths = new Map();
      let widths = [], strings = [];
      for (const rel of children(rels,'Relationship')) {
        if (rel.getAttribute('TargetMode') === 'External') continue;
        // Resolve paths only; no workbook URL is ever requested.
        const target = new URL(rel.getAttribute('Target'), 'https://workbook.invalid/xl/workbook.xml');
        if (target.origin !== 'https://workbook.invalid' || !target.pathname.startsWith('/xl/')) continue;
        const path = decodeURIComponent(target.pathname.slice(1));
        const type = rel.getAttribute('Type')?.split('/').pop();
        if (type === 'worksheet') paths.set(rel.getAttribute('Id'),path);
        else if (type === 'sharedStrings') strings = children(await readXml(path), 'si').map(richText);
        else if (type === 'styles') widths = zeroWidths(await readXml(path));
      }
      for (const sheet of children(first(workbook,'sheets'),'sheet')) {
        const id = [...sheet.attributes].find(a=>a.localName === 'id')?.value;
        const path = paths.get(id);
        if (!path) continue;
        const entry = {name:sheet.getAttribute('name') || '工作表', students:[]};
        if (scoresheet) Object.assign(entry,{items:[], courseName:'', className:'', notes:''});
        try {
          Object.assign(entry,readSheet(await readXml(path),strings,widths,scoresheet));
        } catch (error) {
          entry.error = error instanceof SheetError ? error.message : '这个工作表无法读取，请在 Excel 中重新保存后再试。';
        }
        sheets.push(entry);
      }
      if (!sheets.length) fail('这个 Excel 文件没有可读取的工作表。');
      return sheets;
    } catch (error) {
      if (error instanceof SheetError) throw error;
      fail();
    }
  };
})();

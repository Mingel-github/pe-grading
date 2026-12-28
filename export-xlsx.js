// Standalone Excel export for the Pages demo. Keep column order and styles in sync with workbook.py.
(() => {
  'use strict';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const statuses = { entered: '已录', absent: '缺考', makeup: '待补测', exempt: '免测' };
  const kinds = { number: '数值', count: '计数', time: '用时', hits: '命中' };
  const methods = { direct: '直接计分', percent: '按命中率', gte: '达到门槛', lte: '不超过门槛', pending: '待设评分标准' };

  // Standard ZIP storage, without compression. No spreadsheet data leaves the browser.
  const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
    return n;
  });

  function zip(files) {
    const encoder = new TextEncoder();
    const parts = [], directory = [];
    let offset = 0, size = 0;
    for (const [path, content] of files) {
      const file = encoder.encode(path);
      const data = encoder.encode(content);
      let crc = 0xffffffff;
      for (const b of data) crc = (crc >>> 8) ^ crcTable[(crc ^ b) & 255];
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(12, 33, true); // DOS date, 1980-01-01
      local.setUint32(14, crc ^ 0xffffffff, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, file.length, true);
      parts.push(local.buffer, file, data);

      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      new Uint8Array(entry.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
      entry.setUint32(42, offset, true);
      directory.push(entry.buffer, file);
      offset += 30 + file.length + data.length;
      size += 46 + file.length;
      if (offset + size >= 2 ** 32) throw new Error('工作簿过大，请缩小导出范围。');
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...directory, end.buffer], { type: mime });
  }

  function cell(ref, value, style) {
    if (value == null) return '';
    const begin = `<c r="${ref}" s="${style}"`;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error(`Excel 单元格 ${ref} 的值不是有限数。`);
      return `${begin}><v>${value}</v></c>`;
    }
    // Inline strings preserve leading zeros, and never turn "=..." text into formulas.
    const text = String(value).slice(0, 32767)
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/gu, '\ufffd')
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return `${begin} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
  }

  function column(n) {
    let name = '';
    while (n > 0) {
      n--;
      name = String.fromCharCode(65 + n % 26) + name;
      n = Math.floor(n / 26);
    }
    return name;
  }

  function sheet(headers, widths, headStyles, styles, rows, freeze = 0) {
    if (rows.length >= 1048576 || headers.length > 16384) {
      throw new Error('导出内容超出单个 Excel 工作表支持的行列范围。');
    }
    const names = headers.map((_, i) => column(i + 1));
    const area = `A1:${column(headers.length)}${rows.length + 1}`;
    const pane = freeze ? 'bottomRight' : 'bottomLeft';
    const split = freeze ? `xSplit="${freeze}"` : '';
    const first = names[freeze] + '2';
    const cols = widths.map((w, i) =>
      `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const xml = [`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <dimension ref="${area}"/>
        <sheetViews><sheetView workbookViewId="0">
          <pane ${split} ySplit="1" topLeftCell="${first}" activePane="${pane}" state="frozen"/>
          <selection pane="${pane}" activeCell="${first}" sqref="${first}"/>
        </sheetView></sheetViews>
        <sheetFormatPr defaultRowHeight="21"/><cols>${cols}</cols><sheetData>`];
    function row(n, values, height, formats) {
      const size = height ? ` ht="${height}" customHeight="1"` : '';
      xml.push(`<row r="${n}"${size}>`);
      values.forEach((v, i) => xml.push(cell(names[i] + n, v, formats[i])));
      xml.push('</row>');
    }
    row(1, headers, 38, headStyles);
    rows.forEach(([values, height], i) => row(i + 2, values, height, styles));
    xml.push(`</sheetData><autoFilter ref="${area}"/></worksheet>`);
    return xml.join('');
  }

  function flatten(root, names = []) {
    return (root.children || []).flatMap(node => {
      const path = [...names, node.name];
      return [{ node, title: path.join(' / '), top: !names.length }, ...flatten(node, path)];
    });
  }

  function unit(item) {
    if (item.kind === 'time') return '秒';
    if (item.kind === 'hits') return item.max ? `球，满 ${item.max} 球` : '球';
    return item.unit || (item.kind === 'count' ? '次' : '分');
  }

  function grades(project, results, items) {
    const headers = ['班级', '学号', '姓名', '总分', '核对备注'];
    const widths = [19, 17, 16, 12, 38], headStyles = [1, 1, 1, 3, 1], styles = [0, 6, 0, 4, 5];
    for (const {node, title} of items) {
      const w = Math.min(43, Math.max(17, title.length * 2));
      if (node.children) {
        headers.push(title + '｜组分');
        widths.push(w);
        headStyles.push(3);
        styles.push(4);
      } else {
        headers.push(`${title}｜原始值（${unit(node)}）`, title + '｜状态', title + '｜单项分');
        widths.push(w + 4, w, w);
        headStyles.push(2, 2, 3);
        styles.push(0, 7, 4);
      }
    }
    const key = (...ids) => JSON.stringify(ids);
    const records = new Map(project.records.map(r => [key(r.classId, r.studentId, r.itemId), r]));
    const rows = [];
    for (const group of project.classes) {
      for (const student of group.students) {
        const result = results[group.id][student.id];
        const notes = result.issues.join('、');
        const values = [group.name, String(student.id), student.name, result.total, notes || null];
        for (const {node} of items) {
          if (!node.children) {
            const raw = records.get(key(group.id, student.id, node.id));
            values.push(raw?.value, raw ? statuses[raw.status] : '未录');
          }
          values.push(result.scores[node.id]);
        }
        rows.push([values, Math.min(400, Math.max(21, (Math.floor(notes.length / 17) + 1) * 16))]);
      }
    }
    return sheet(headers, widths, headStyles, styles, rows, 3);
  }

  function rules(items, pendingWeights) {
    const headers = ['项目路径', '项目类型', '组内权重（%）', '原始值单位', '计分方式',
      '测量值门槛', '达到门槛的分数', '未达档分数', '缺考分数', '免测分数', '录入上限'];
    const rows = [];
    for (const {node, title, top} of items) {
      const weight = top && pendingWeights ? '待设置' : node.weight;
      if (node.children) {
        rows.push([[title, '分组', weight], 0]);
        continue;
      }
      const rule = node.scoring;
      const bands = ['gte', 'lte'].includes(rule.type) ? rule.bands : [{}];
      const max = node.max ?? (rule.type === 'direct' ? 100 : null);
      for (const band of bands) {
        rows.push([[title, kinds[node.kind], weight, unit(node), methods[rule.type],
          band.threshold, band.score, rule.fallback, node.absentScore, node.exemptScore, max],
          Math.min(400, Math.max(21, (Math.floor(title.length / 20) + 1) * 17))]);
      }
    }
    return sheet(headers, [42, 15, 17, 20, 19, 17, 20, 16, 16, 16, 16],
      headers.map(() => 1), [5, 0, 0, 0, 0, 0, 4, 4, 4, 4, 0], rows);
  }

  function classNotes(project) {
    const rows = project.classes.map(group => {
      const notes = group.notes || '';
      const lines = notes.split(/\r\n?|\n/).reduce((n, line) => n + 1 + Math.floor(line.length / 35), 0);
      return [[project.name, group.name, group.sheetName, notes], Math.min(400, Math.max(24, lines * 18))];
    });
    return sheet(['课程', '班级', '来源工作表', '登分说明'], [28, 26, 28, 80], [1, 1, 1, 1], [5, 5, 5, 5], rows);
  }

  window.exportExcel = (project, results) => zip([
    ['[Content_Types].xml', contentTypes],
    ['_rels/.rels', rootLinks],
    ['xl/workbook.xml', workbook],
    ['xl/_rels/workbook.xml.rels', bookLinks],
    ['xl/styles.xml', styleSheet],
    ...worksheets(project, results)
  ]);

  function worksheets(project, results) {
    const items = flatten(project.rules);
    return [
      ['xl/worksheets/sheet1.xml', grades(project, results, items)],
      ['xl/worksheets/sheet2.xml', rules(items, project.rules.pendingWeights)],
      ['xl/worksheets/sheet3.xml', classNotes(project)]
    ];
  }

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootLinks = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <bookViews><workbookView/></bookViews>
  <sheets><sheet name="成绩与小分" sheetId="1" r:id="rId1"/>
  <sheet name="评分规则" sheetId="2" r:id="rId2"/>
  <sheet name="班级说明" sheetId="3" r:id="rId3"/></sheets>
</workbook>`;

  const bookLinks = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const styleSheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="0.00##"/></numFmts>
  <fonts count="2">
    <font><sz val="11"/><color rgb="FF20323A"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF223644"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF415564"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0A675C"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="8">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="4" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
})();

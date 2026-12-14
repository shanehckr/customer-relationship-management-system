// DownloadExport.js  -  "Export Excel" and "Download PDF" for EVERY Reports page
//
// Load order in the page shell (Navbar.html):
//   ExcelJS library  ->  pages.js  ->  DownloadExport.js
//
// ONE file is downloaded, SEPARATED PER TAB:
//   Excel : one sheet per tab  (Customer | Sales | Ticket | Activity)
//   PDF   : one section per tab, each tab starts on a NEW page
// A tab = every .tab-pane[data-report-type] inside #reportsPage.
// A report page without tabs still works (it exports as one report).
//
// It does not know anything about leads or tickets. It exports whatever
// crmReportData(pane) (in pages.js) finds in each tab: summary cards, every chart,
// and the table (if the tab has one, with its Total row).
//
// CHARTS look the same as on the page:
//   - a chart drawn horizontally on the page (class "rp-hchart") is also horizontal
//     in the PDF and in the Excel picture
//   - the layout adjusts itself automatically (no empty space on the side):
//       1 chart in a row  -> full width, chart on the left + its count table on the right
//       2 charts in a row -> side by side, each count table under its chart
//     (an odd last chart, e.g. the 3rd of 3, is the "1 chart in a row" case)
//
// Each Excel sheet, top to bottom:
//   business name + report title
//   SUMMARY cards
//   charts (two per row) with their count tables
//     - a chart that is ALONE in its row gets its count table on the RIGHT side
//   the table (with a Total row when it has a footer or an "Amount" column)
//   REPORT INFORMATION (Period, Report date, Download date, Download time)
// If ExcelJS is not loaded, a plain CSV with the same data is downloaded instead.
//
// Each PDF page:
//   first page of a tab        : business name + report title + "Period (Date Added): THIS MONTH", cards, charts, table
//   footer of EVERY page       : "Generated <date, time> · by <user>"   and   "Page X of Y"
//
// Needs from pages.js: crmReportData, crmSum, crmSlug, crmEscape, crmChartHTML,
//                      crmHChartHTML, CRM_REPORT_COLORS

const CRM_BUSINESS_NAME = "Espinosilla's Kainan";
const CRM_PDF_CSS = 'all-pages-css/download-export.css';

// "Leads by Stage" -> "Stage", "Tickets by Priority" -> "Priority"
const crmKeyLabel = title => (String(title).split(/ by /i)[1] || 'Stage').trim();
const crmFileName = (d, ext) => crmSlug(d.title + ' ' + d.range) + '-' + new Date().toISOString().slice(0, 10) + '.' + ext;

// Time of the download / print, from the user's own computer clock, e.g. "3:45:12 PM"
// (remove  second: '2-digit'  if you do not want seconds)
const crmNowTime = () => new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });

// Is this chart drawn horizontally on the page? (box class "rp-hchart")
function crmIsHChart(chart) {
  const el = chart && chart.id ? document.getElementById(chart.id) : null;
  return !!(el && el.classList.contains('rp-hchart'));
}

function crmSaveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}

// ---- the reports to export: one per tab ----
function crmAllReports() {
  const panes = Array.from(document.querySelectorAll('#reportsPage .tab-pane[data-report-type]'));
  return panes.length ? panes.map(p => crmReportData(p)) : [crmReportData()];
}
// "Customer Report" -> "Customer" (sheet name)
const crmTabName = d => String(d.title).replace(/\s*report$/i, '').trim() || 'Report';
// FILE NAME of the download (Excel AND PDF), made from the report page itself:
//   <main id="reportsPage" data-report-title="Sales Staff Report">  ->  sales-staff-report-this-year-2026-10-25.xlsx / .pdf
// If the page has no data-report-title, the name comes from the logged-in ROLE (see crmCurrentRole below),
// and only if no role is found: "Reports" when there are several tabs, else the report's own title.
//
// ROLE -> REPORT NAME. The first row whose keyword is found inside the role text wins.
// Add / rename rows here (the left part is matched in lower case, "_" and "-" count as spaces).
const CRM_ROLE_REPORT_NAMES = [
  ['customer service', 'Customer Service Staff Report'],
  ['service',          'Customer Service Staff Report'],
  ['sales',            'Sales Staff Report'],
  ['manager',          'Manager Report'],
  ['admin',            'Admin Report']
];
// Where the role can be saved at login (localStorage / sessionStorage). Add your own key here if it is not listed.
const CRM_ROLE_KEYS = ['userRole', 'role', 'user_role', 'userType', 'user_type', 'accountType', 'position'];

function crmCurrentRole() {
  const clean = v => String(v == null ? '' : v).toLowerCase().replace(/[_\-]+/g, ' ').trim();
  const pick = text => {
    const t = clean(text);
    const hit = t && CRM_ROLE_REPORT_NAMES.find(r => t.includes(r[0]));
    return hit ? hit[1] : '';
  };
  for (const store of [localStorage, sessionStorage]) {
    for (const key of CRM_ROLE_KEYS) {
      try { const name = pick(store.getItem(key)); if (name) return name; } catch (err) { /* storage blocked */ }
    }
  }
  return pick(document.body && document.body.dataset.role) || pick(location.pathname);
}
window.crmCurrentRole = crmCurrentRole;     // test in the console (F12):  crmCurrentRole()

const crmPackTitle = list => {
  const page = document.getElementById('reportsPage');
  return (page && page.dataset.reportTitle) || crmCurrentRole() || (list.length > 1 ? 'Reports' : list[0].title);
};
const crmPackName = list => ({ title: crmPackTitle(list), range: list[0].range });
// "Period (Date Added)": which date the period filter uses. Used by the PDF AND the Excel.
// Order: the tab's own data-date-label  ->  the page's data-date-label  ->  CRM_DEFAULT_DATE_LABEL.
// So a page without tabs (e.g. the Sales Staff report) also prints "(Date Added)".
const crmPeriodField = d => {
  const page = document.getElementById('reportsPage');
  const pane = Array.from(document.querySelectorAll('#reportsPage .tab-pane[data-report-type]')).find(p => p.dataset.reportType === d.type && p.dataset.reportTitle === d.title);
  return d.dateLabel || (pane && pane.dataset.dateLabel) || (page && page.dataset.dateLabel) || (d.type === 'customer' ? 'Date Added' : 'Date Submitted');
};
// "Monthly" + the dates shown on the page  ->  "Monthly (Dec 1, 2026 \u2013 Dec 31, 2026)"
const crmPeriodText = d => {
  const base = String(d.range || '').trim(), dates = String(d.rangeDates || '').trim();
  return dates && !base.includes(dates) ? (base ? base + ' (' + dates + ')' : dates) : base;
};
const crmPeriodLabel = d => {
  return 'Period (' + crmPeriodField(d) + ')';
};

// Export one conventional CSV per report so each file can use its own record columns.
async function crmExportReportCSV() {
  const list = crmAllReports();
  const sheets = [];   // one { d, out } per report tab
  const csvCell = value => {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    let s = value == null ? '' : String(value);
    // Protect text fields while leaving genuine numeric values (including negatives) numeric.
    if (/^[\s\u0000-\u001f]*[=+@\-]/.test(s) && !/^\s*-?\d+(?:\.\d+)?\s*$/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const numericValue = value => {
    const s = String(value == null ? '' : value).trim();
    if (!s || /^[-\u2014\u2013]+$/.test(s)) return value;
    const ratio = s.match(/(-?\d+(?:\.\d+)?)\s*\/\s*\d+/);
    if (ratio) return Number(ratio[1]);
    const parenthesized = /^\(.*\)$/.test(s);
    const number = Number(s.replace(/[(),\s$₱%]/g, '').replace(/[^\d.\-]/g, ''));
    return Number.isFinite(number) ? (parenthesized ? -Math.abs(number) : number) : value;
  };
  const unitFor = label => /%|percent|rate/i.test(String(label)) ? 'Percent'
    : /amount|revenue|balance|price|value|payment|collection/i.test(String(label)) ? 'PHP'
      : /rating|star/i.test(String(label)) ? 'Rating' : '';

  list.forEach(d => {
    const table = d.table || { title: '', headers: [], rows: [], foot: null };
    const hasRecordColumns = table.headers.length > 0 && !/financial summary/i.test(table.title || '');
    const columns = ['Period', 'Period Field', 'Section', 'Row Type', 'Metric/Category', 'Value', 'Unit', 'Details', ...(hasRecordColumns ? table.headers : [])];
    const out = [columns];
    const addRow = (section, rowType, metric, value, unit, details = '', record = []) => {
      out.push([crmPeriodText(d), crmPeriodField(d), section, rowType, metric, value, unit, details, ...(hasRecordColumns ? record : [])]);
    };

    d.stats.forEach(([label, value]) => {
      const unit = unitFor(label);
      let parsed = unit ? numericValue(value) : (/^\s*-?\d+(?:\.\d+)?\s*$/.test(String(value)) ? Number(value) : value);
      if (unit === 'Percent' && typeof parsed === 'number' && parsed > 0 && parsed <= 1) parsed *= 100;
      addRow('Summary', 'Metric', label, parsed, unit, String(value) !== String(parsed) ? 'Displayed: ' + value : '');
    });
    (d.perf || []).forEach(p => p.items.forEach(i => {
      const percent = i.value == null ? numericValue(i.pct) : Number(i.value) * 100;
      addRow(p.title || 'Performance', 'Performance', i.label, percent, 'Percent', i.note || '');
    }));
    d.charts.forEach(c => c.items.forEach(i => {
      if (Array.isArray(i.segments) && i.segments.length) {
        i.segments.forEach(segment => addRow(c.title, 'Breakdown', i.label + ' — ' + segment.label, numericValue(segment.count), 'Count'));
        return;
      }
      const display = i.display != null ? i.display : i.count;
      const percentDisplay = typeof display === 'string' && /%/.test(display);
      const unit = percentDisplay ? 'Percent' : (/rating|star/i.test(c.title) ? 'Rating' : 'Count');
      addRow(c.title, 'Breakdown', i.label, numericValue(display), unit);
    }));
    if (table.headers.length && /financial summary/i.test(table.title || '')) {
      table.rows.forEach(record => {
        const metric = record[0] || '';
        const value = numericValue(record[1]);
        addRow(table.title, 'Metric', metric, value, 'PHP');
      });
      if (table.foot) addRow(table.title, 'Total', 'Total', numericValue(table.foot[1]), 'PHP');
    } else if (hasRecordColumns) {
      table.rows.forEach(record => addRow(table.title || 'Records', 'Record', '', '', '', '', record));
      if (table.foot) addRow(table.title || 'Records', 'Total', 'Total', '', '', '', table.foot);
      if (!table.rows.length) addRow(table.title || 'Records', 'Empty', 'Records', 0, 'Count', 'No records for this period.');
    }

    sheets.push({ d, out });
  });

  // ---- formatted workbook: header band, auto-fit columns, frozen header, filter ----
  if (await crmLoadExcelJS()) {
    const GREEN = 'FF165C43', LINE = 'FFD9DEE3', ZEBRA = 'FFF6F8F7';
    const line = { style: 'thin', color: { argb: LINE } };
    const box = { top: line, left: line, bottom: line, right: line };
    const wb = new ExcelJS.Workbook();
    const used = {};
    sheets.forEach(({ d, out }) => {
      let name = crmTabName(d).replace(/[\\\/\?\*\[\]:]/g, '').slice(0, 31) || 'Report';
      let n = 2;
      while (used[name.toLowerCase()]) name = name.slice(0, 28) + ' ' + (n++);
      used[name.toLowerCase()] = true;
      const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1, showGridLines: false }] });
      const headers = out[0];
      // keep long text from being cut off by turning it into text cells; numbers stay numbers
      out.forEach(row => ws.addRow(row.map(v => v == null ? '' : v)));
      // AUTO-FIT: width of every column = its longest line (min 10, max 48; long text wraps beyond that)
      const MIN_W = 10, MAX_W = 48;
      headers.forEach((h, ci) => {
        let longest = 0;
        out.forEach(row => {
          const cell = row[ci];
          const lines = String(cell == null ? '' : cell).split(/\r?\n/);
          lines.forEach(l => { longest = Math.max(longest, l.length); });
        });
        ws.getColumn(ci + 1).width = Math.min(MAX_W, Math.max(MIN_W, longest + 3));
      });
      // header row
      const head = ws.getRow(1);
      head.height = 24;
      head.eachCell(c => {
        c.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } };
        c.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
        c.border = box;
      });
      // body rows: borders, light zebra, wrap long text, numbers right-aligned
      for (let r = 2; r <= out.length; r++) {
        const row = ws.getRow(r);
        for (let c = 1; c <= headers.length; c++) {
          const cell = row.getCell(c);
          const isNum = typeof cell.value === 'number';
          cell.font = { name: 'Calibri', size: 11 };
          cell.border = box;
          cell.alignment = { vertical: 'top', horizontal: isNum ? 'right' : 'left', wrapText: true };
          if (r % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
        }
      }
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
      ws.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    });
    const buf = await wb.xlsx.writeBuffer();
    crmSaveBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      crmFileName(crmPackName(sheets.map(s => s.d)), 'xlsx'));
    return;
  }

  // ExcelJS could not be loaded (offline?) -> plain CSV, one file per report
  sheets.forEach(({ d, out }) => {
    const csv = '\ufeff' + out.map(r => r.map(csvCell).join(',')).join('\r\n');
    crmSaveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), crmFileName(d, 'csv'));
  });
}

// EXCEL
// Draws one VERTICAL bar chart on a canvas (same colors / Y axis / value labels as the page) and returns a PNG
function crmChartPNG(items, w, h) {
  const s = 2, c = document.createElement('canvas');
  c.width = w * s; c.height = h * s;
  const g = c.getContext('2d');
  g.scale(s, s);
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);

  const L = 44, R = 10, T = 22, B = 48, pw = w - L - R, ph = h - T - B;
  const top = Math.max(4, ...items.map(i => Number(i.count) || 0));
  const step = Math.ceil(top / 4), max = step * 4;

  g.font = '11px Arial'; g.textAlign = 'right'; g.fillStyle = '#555555'; g.strokeStyle = '#e3e5e4'; g.lineWidth = 1;
  for (let k = 0; k <= 4; k++) {
    const y = T + ph - (k * step / max) * ph;
    g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke();
    g.fillText(String(k * step), L - 8, y + 4);
  }
  g.save(); g.translate(12, T + ph / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText('Count', 0, 0); g.restore();

  const n = Math.max(items.length, 1), slot = pw / n, bw = Math.min(slot * 0.62, 52);
  items.forEach((it, i) => {
    const v = Number(it.count) || 0, bh = v / max * ph, x = L + i * slot + (slot - bw) / 2, y = T + ph - bh;
    g.fillStyle = it.color || CRM_REPORT_COLORS[String(it.label).toLowerCase()] || '#6B7280';
    g.fillRect(x, y, bw, bh);
    g.strokeStyle = 'rgba(0,0,0,0.15)'; g.strokeRect(x, y, bw, bh);
    g.fillStyle = '#111111'; g.font = 'bold 12px Arial'; g.textAlign = 'center';
    g.fillText(String(v), x + bw / 2, y - 5);

    g.font = '10px Arial'; g.fillStyle = '#222222';
    let line = '', ly = T + ph + 14;
    String(it.label).split(' ').forEach(word => {
      const test = line ? line + ' ' + word : word;
      if (g.measureText(test).width > slot - 4 && line) { g.fillText(line, L + i * slot + slot / 2, ly); ly += 12; line = word; }
      else line = test;
    });
    g.fillText(line, L + i * slot + slot / 2, ly);
  });
  return c.toDataURL('image/png');
}

// Draws one HORIZONTAL bar chart (like "Tickets by Assigned Staff" on the page) and returns a PNG:
// names on the left, the number at the end of each bar, 0 / step / ... scale at the bottom
function crmHChartPNG(items, w, h) {
  const s = 2, c = document.createElement('canvas');
  c.width = w * s; c.height = h * s;
  const g = c.getContext('2d');
  g.scale(s, s);
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);

  const L = 100, R = 36, T = 14, B = 30, pw = w - L - R, ph = h - T - B;
  const top = Math.max(4, ...items.map(i => Number(i.count) || 0));
  const step = Math.ceil(top / 4), max = step * 4;

  // vertical grid lines + the scale under them
  g.font = '11px Arial'; g.textAlign = 'center'; g.fillStyle = '#555555'; g.strokeStyle = '#e3e5e4'; g.lineWidth = 1;
  for (let k = 0; k <= 4; k++) {
    const x = L + (k * step / max) * pw;
    g.beginPath(); g.moveTo(x, T); g.lineTo(x, T + ph); g.stroke();
    g.fillText(String(k * step), x, T + ph + 17);
  }

  const n = Math.max(items.length, 1), slot = ph / n, bh = Math.min(slot * 0.62, 32);
  items.forEach((it, i) => {
    const v = Number(it.count) || 0, bw = v / max * pw, y = T + i * slot + (slot - bh) / 2;
    g.fillStyle = it.color || CRM_REPORT_COLORS[String(it.label).toLowerCase()] || '#48B68E';
    g.fillRect(L, y, bw, bh);
    g.strokeStyle = 'rgba(0,0,0,0.15)'; g.strokeRect(L, y, bw, bh);

    g.fillStyle = '#111111'; g.font = 'bold 12px Arial'; g.textAlign = 'left';
    g.fillText(String(v), L + bw + 6, y + bh / 2 + 4);

    // the name, right aligned next to the bars (two lines if it is long)
    g.font = '10px Arial'; g.fillStyle = '#222222'; g.textAlign = 'right';
    const lines = [];
    let line = '';
    String(it.label).split(' ').forEach(word => {
      const test = line ? line + ' ' + word : word;
      if (g.measureText(test).width > L - 12 && line) { lines.push(line); line = word; }
      else line = test;
    });
    lines.push(line);
    const first = y + bh / 2 + 3 - (lines.length - 1) * 6;
    lines.forEach((t, k) => g.fillText(t, L - 8, first + k * 12));
  });
  return c.toDataURL('image/png');
}

// ADMIN / MANAGER REPORT CHARTS  (line / donut / meter / stack / plain bars)
// The page draws these with pages.js (CRM_RP_RENDERERS). Here they are drawn again for the files:
//   Excel : canvas -> PNG pictures      PDF : vector SVG / HTML (see crmPdfChartHTML)
// Same colours, same shapes, same numbers as the page.
const crmChartBox = c => (c && c.id ? document.getElementById(c.id) : null);
const crmChartStyle = c => { const b = crmChartBox(c); return (b && b.getAttribute('data-chart-style')) || ''; };
const crmIsSd = c => { const b = crmChartBox(c); return !!(b && b.closest('.sd-dashboard')); };
const crmHasDisplay = c => c.items.some(i => i.display != null);          // e.g. "22.1h": a total of these makes no sense
// "Leads by Stage" -> "Stage"; a trend chart -> "Week"; "Customers by Sales Staff" -> "Sales Staff"
const crmChartKeyLabel = c => (crmChartStyle(c) === 'line' || crmHasDisplay(c)) ? 'Week' : (String(c.title).split(/ by /i)[1] || 'Type').trim();
const crmN = v => Number(v) || 0;
const crmFmtN = v => Number.isInteger(v) ? String(v) : String(Math.round(v * 10) / 10);

function crmCanvas(w, h) {
  const s = 2, c = document.createElement('canvas');
  c.width = w * s; c.height = h * s;
  const g = c.getContext('2d');
  g.scale(s, s); g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
  return { c, g };
}
function crmRR(g, x, y, w, h, r) {            // rounded rectangle path
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath(); g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
const crmSplitWeek = l => { const m = String(l).match(/^(.*?)\s*(\(.*\))$/); return m ? [m[1], m[2]] : [String(l), '']; };
const CRM_GREEN = '#165c43';

function crmLinePNG(items, w, h) {
  const { c, g } = crmCanvas(w, h);
  const pad = { l: 38, r: 18, t: 34, b: 46 };
  const vals = items.map(i => crmN(i.count)), top = Math.max(1, ...vals), n = Math.max(items.length, 1);
  const slot = (w - pad.l - pad.r) / n, base = h - pad.b;
  const xOf = i => pad.l + slot * (i + 0.5), yOf = v => base - v / top * (base - pad.t);
  g.font = '500 10.5px Arial'; g.textAlign = 'right'; g.lineWidth = 1;
  [top, top / 2, 0].forEach(v => {
    g.strokeStyle = v === 0 ? '#cbd5e1' : '#e2e8f0'; g.setLineDash(v === 0 ? [] : [3, 4]);
    g.beginPath(); g.moveTo(pad.l, yOf(v)); g.lineTo(w - pad.r, yOf(v)); g.stroke();
    g.fillStyle = '#64748b'; g.fillText(crmFmtN(v), pad.l - 8, yOf(v) + 4);
  });
  g.setLineDash([]);
  const pts = vals.map((v, i) => [xOf(i), yOf(v)]), segs = crmRpMonotone(pts);
  if (pts.length > 1) {
    const path = () => { g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); segs.forEach(s => g.bezierCurveTo(s[0], s[1], s[2], s[3], s[4], s[5])); };
    path(); g.lineTo(pts[pts.length - 1][0], base); g.lineTo(pts[0][0], base); g.closePath();
    const grad = g.createLinearGradient(0, pad.t, 0, base);
    grad.addColorStop(0, 'rgba(22,92,67,0.26)'); grad.addColorStop(1, 'rgba(22,92,67,0)');
    g.fillStyle = grad; g.fill();
    path(); g.strokeStyle = CRM_GREEN; g.lineWidth = 2.5; g.lineJoin = 'round'; g.lineCap = 'round'; g.stroke();
  }
  const peak = vals.indexOf(Math.max(...vals));
  items.forEach((it, i) => {
    const [x, y] = pts[i], v = vals[i], l = crmSplitWeek(it.label);
    if (i === peak && v > 0) { g.fillStyle = 'rgba(22,92,67,0.14)'; g.beginPath(); g.arc(x, y, 10, 0, 7); g.fill(); }
    g.fillStyle = '#ffffff'; g.strokeStyle = CRM_GREEN; g.lineWidth = 2.5;
    g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fill(); g.stroke();
    g.textAlign = 'center'; g.font = '700 11.5px Arial'; g.fillStyle = v === 0 ? '#94a3b8' : '#111827';
    g.fillText(crmFmtN(v), x, y - 13);
    g.font = '600 10.5px Arial'; g.fillStyle = '#111827'; g.fillText(l[0], x, h - 26);
    g.font = '500 9.5px Arial'; g.fillStyle = '#64748b'; g.fillText(l[1], x, h - 12);
  });
  return c.toDataURL('image/png');
}

function crmDonutPNG(items, w, h, caption) {
  const { c, g } = crmCanvas(w, h);
  const total = items.reduce((s, i) => s + crmN(i.count), 0);
  const R = Math.min(h * 0.3, 62), cx = R + 26, cy = h / 2, lw = R * 0.3;
  g.lineWidth = lw; g.lineCap = 'butt';
  if (!total) { g.strokeStyle = '#e2e8f0'; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.stroke(); }
  let a = -Math.PI / 2;
  items.filter(i => crmN(i.count) > 0).forEach(it => {
    const sweep = crmN(it.count) / total * Math.PI * 2;
    g.strokeStyle = it.color || '#94a3b8'; g.beginPath(); g.arc(cx, cy, R, a, a + sweep); g.stroke(); a += sweep;
  });
  g.textAlign = 'center'; g.fillStyle = '#111827'; g.font = '800 22px Arial'; g.fillText(String(total), cx, cy + 4);
  g.fillStyle = '#64748b'; g.font = '700 8px Arial'; g.fillText(String(caption || '').toUpperCase(), cx, cy + 18);
  const x0 = cx + R + lw / 2 + 22, rowH = 26, y0 = cy - items.length * rowH / 2;
  items.forEach((it, i) => {
    const y = y0 + i * rowH, v = crmN(it.count);
    g.fillStyle = '#f1f5f9'; crmRR(g, x0, y, w - x0 - 16, rowH - 5, 6); g.fill();
    g.fillStyle = it.color || '#94a3b8'; g.beginPath(); g.arc(x0 + 12, y + (rowH - 5) / 2, 4, 0, 7); g.fill();
    g.textAlign = 'left'; g.fillStyle = '#111827'; g.font = '600 10.5px Arial'; g.fillText(it.label, x0 + 24, y + 14);
    const pct = '(' + (total ? Math.round(v / total * 100) : 0) + '%)';
    g.textAlign = 'right'; g.fillStyle = '#64748b'; g.font = '500 9.5px Arial'; g.fillText(pct, w - 26, y + 14);
    g.fillStyle = '#111827'; g.font = '700 10.5px Arial'; g.fillText(String(v), w - 26 - g.measureText(pct).width - 6 - 8, y + 14);
  });
  return c.toDataURL('image/png');
}

function crmMeterPNG(items, w, h) {
  const { c, g } = crmCanvas(w, h);
  const max = Math.max(1, ...items.map(i => crmN(i.count))), pad = 16, n = Math.max(items.length, 1);
  const rowH = Math.min(58, (h - pad * 2) / n), y0 = pad + ((h - pad * 2) - rowH * n) / 2;
  items.forEach((it, i) => {
    const y = y0 + i * rowH, v = crmN(it.count);
    g.textAlign = 'left'; g.fillStyle = '#111827'; g.font = '600 11px Arial'; g.fillText(it.label, pad, y + 12);
    g.textAlign = 'right'; g.font = '700 11px Arial'; g.fillText(String(v), w - pad, y + 12);
    g.fillStyle = '#e8edf3'; crmRR(g, pad, y + 20, w - pad * 2, 10, 5); g.fill();
    if (v > 0) { g.fillStyle = it.color || CRM_GREEN; crmRR(g, pad, y + 20, (w - pad * 2) * v / max, 10, 5); g.fill(); }
  });
  return c.toDataURL('image/png');
}

function crmStackPNG(items, w, h) {
  const { c, g } = crmCanvas(w, h);
  const pad = 16, segs0 = (items[0] && items[0].segments) || [];
  let lx = pad;
  g.font = '500 10px Arial'; g.textAlign = 'left';
  segs0.forEach(s => {
    g.fillStyle = s.color; g.beginPath(); g.arc(lx + 4, 14, 4, 0, 7); g.fill();
    g.fillStyle = '#111827'; g.fillText(s.label, lx + 12, 18); lx += 12 + g.measureText(s.label).width + 14;
  });
  const n = Math.max(items.length, 1), top = 32, rowH = Math.min(66, (h - top - 6) / n);
  items.forEach((it, i) => {
    const y = top + i * rowH, segs = it.segments || [], total = segs.reduce((s, x) => s + crmN(x.count), 0);
    g.textAlign = 'left'; g.fillStyle = '#111827'; g.font = '600 11px Arial'; g.fillText(it.label, pad, y + 11);
    g.textAlign = 'right'; g.font = '700 11px Arial'; g.fillText('Total: ' + total, w - pad, y + 11);
    g.save(); crmRR(g, pad, y + 18, w - pad * 2, 10, 5); g.clip();
    g.fillStyle = '#e8edf3'; g.fillRect(pad, y + 18, w - pad * 2, 10);
    let x = pad;
    segs.filter(s => crmN(s.count) > 0).forEach(s => { const sw = (w - pad * 2) * crmN(s.count) / total; g.fillStyle = s.color; g.fillRect(x, y + 18, sw, 10); x += sw; });
    g.restore();
    g.textAlign = 'left'; g.fillStyle = '#64748b'; g.font = '500 9.5px Arial';
    g.fillText(segs.map(s => s.label + ': ' + crmN(s.count)).join('  \u2022  '), pad, y + 42);
  });
  return c.toDataURL('image/png');
}

// plain bars (Admin / Manager): no y axis, rounded bars, grey stub for 0, tallest bar fills the chart
function crmPlainBarsPNG(items, w, h) {
  const { c, g } = crmCanvas(w, h);
  const T = 26, B = 40, L = 12, R = 12, ph = h - T - B, pw = w - L - R;
  const top = Math.max(1, ...items.map(i => crmN(i.count))), n = Math.max(items.length, 1), slot = pw / n, bw = Math.min(slot * 0.5, 46);
  g.strokeStyle = '#cbd5e1'; g.lineWidth = 1; g.beginPath(); g.moveTo(L, T + ph + 0.5); g.lineTo(w - R, T + ph + 0.5); g.stroke();
  items.forEach((it, i) => {
    const v = crmN(it.count), bh = v > 0 ? Math.max(4, v / top * ph) : 5, x = L + i * slot + (slot - bw) / 2, y = T + ph - bh;
    g.fillStyle = v > 0 ? (it.color || CRM_GREEN) : '#e2e8f0';
    crmRR(g, x, y, bw, bh + 6, 7); g.save(); g.beginPath(); g.rect(x - 1, y - 1, bw + 2, bh + 1); g.clip(); crmRR(g, x, y, bw, bh + 8, 7); g.fill(); g.restore();
    g.textAlign = 'center'; g.fillStyle = v > 0 ? '#111827' : '#94a3b8'; g.font = '700 11px Arial';
    g.fillText(it.display != null ? it.display : crmFmtN(v), x + bw / 2, y - 6);
    g.font = '600 10px Arial'; g.fillStyle = '#222222';
    let line = '', ly = T + ph + 17;
    String(it.label).split(' ').forEach(word => {
      const test = line ? line + ' ' + word : word;
      if (g.measureText(test).width > slot - 6 && line) { g.fillText(line, L + i * slot + slot / 2, ly); ly += 12; line = word; } else line = test;
    });
    g.fillText(line, L + i * slot + slot / 2, ly);
  });
  return c.toDataURL('image/png');
}

// which picture for which chart (same choice the page makes)
function crmChartImage(c, w, h) {
  const style = crmChartStyle(c);
  if (style === 'line')  return crmLinePNG(c.items, w, h);
  if (style === 'donut') return crmDonutPNG(c.items, w, h, (crmChartBox(c) || document.body).getAttribute('data-donut-caption'));
  if (style === 'meter') return crmMeterPNG(c.items, w, h);
  if (style === 'stack') return crmStackPNG(c.items, w, h);
  if (crmIsSd(c))        return crmPlainBarsPNG(c.items, w, h);
  return crmIsHChart(c) ? crmHChartPNG(c.items, w, h) : crmChartPNG(c.items, w, h);
}

// Builds ONE sheet (one tab) of the workbook.
// Every Excel table starts with a "#" column (row number), like the Customer Service report.
// A table that already starts with "#" is left as it is. The footer / amount column move one place to the right.
function crmNumberedTable(T) {
  if (!T.headers.length || T.headers[0] === '#') return T;
  return {
    title: T.title,
    headers: ['#'].concat(T.headers),
    rows: T.rows.map((row, i) => [i + 1].concat(row)),
    foot: T.foot ? [''].concat(T.foot) : T.foot,
    amountCol: T.amountCol >= 0 ? T.amountCol + 1 : T.amountCol
  };
}

function crmBuildSheet(wb, d, usedNames) {
  const T = crmNumberedTable(d.table);
  const hasTable = T.headers.length > 0;            // Ticket / Activity tabs have no table
  const ncols = Math.max(6, T.headers.length);      // the sheet is as wide as the table
  const GREEN = 'FF165C43', LIGHT = 'FFE8F3EE', GREY = 'FFF6F8F7', LINE = 'FFD9DEE3';
  const fill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
  const line = { style: 'thin', color: { argb: LINE } };
  const box = { top: line, left: line, bottom: line, right: line };

  // sheet name: tab name, max 31 characters, no  \ / ? * [ ] :
  let name = crmTabName(d).replace(/[\\\/\?\*\[\]:]/g, '').slice(0, 31) || 'Report';
  let n = 2;
  while (usedNames[name.toLowerCase()]) name = name.slice(0, 28) + ' ' + (n++);
  usedNames[name.toLowerCase()] = true;

  const ws = wb.addWorksheet(name, {
    views: [{ showGridLines: false }],
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  });
  const colW = Array.from({ length: ncols }, (_, i) => [6, 34, 26, 24, 24, 18][i] || 20);
  ws.columns = colW.map(width => ({ width }));

  // ---- header: business name + report title ----
  ws.mergeCells(1, 2, 2, ncols);
  ws.getCell(1, 2).value = CRM_BUSINESS_NAME.toUpperCase();
  ws.getCell(1, 2).font = { name: 'Georgia', size: 24, bold: true, color: { argb: 'FF1A1A1A' } };
  ws.getCell(1, 2).alignment = { horizontal: 'center', vertical: 'middle' };
  ws.mergeCells(3, 2, 3, ncols);
  ws.getCell(3, 2).value = d.title.toUpperCase();
  ws.getCell(3, 2).font = { name: 'Calibri', size: 15, bold: true, color: { argb: GREEN } };
  ws.getCell(3, 2).alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 28; ws.getRow(2).height = 28; ws.getRow(3).height = 26;
  for (let c = 1; c <= ncols; c++) ws.getCell(4, c).border = { top: { style: 'medium', color: { argb: GREEN } } };
  // Downloaded by: right under the report title (top of the sheet)
  ws.mergeCells(4, 2, 4, ncols);
  ws.getCell(4, 2).value = 'Downloaded by: ' + d.user.toUpperCase();
  ws.getCell(4, 2).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF555555' } };
  ws.getCell(4, 2).alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(4).height = 22;

  let r = 5;
  const heading = text => {
    r++;                                            // one empty row before every section
    ws.mergeCells(r, 1, r, ncols);
    const cell = ws.getCell(r, 1);
    cell.value = text; cell.fill = fill(GREEN);
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { vertical: 'middle', indent: 1 };
    ws.getRow(r).height = 22;
    r++;
  };

  // ---- summary cards (wrap to a second row if there are many) ----
  heading('SUMMARY');
  const perRow = ncols - 1;
  d.stats.forEach((s, i) => {
    const col = 2 + (i % perRow), base = r + Math.floor(i / perRow) * 2;
    const lab = ws.getCell(base, col), val = ws.getCell(base + 1, col);
    const isMoney = /amount/i.test(s[0]);
    lab.value = s[0]; lab.font = { size: 10, color: { argb: 'FF555555' } }; lab.fill = fill(GREY);
    val.value = isMoney ? d.num(s[1]) : (Number(s[1]) || s[1]);
    if (isMoney) val.numFmt = '"₱"#,##0.00';
    val.font = { size: 18, bold: true }; val.fill = fill(GREY);
    [lab, val].forEach(c => { c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; });
    lab.border = { top: line, left: line, right: line };
    val.border = { bottom: line, left: line, right: line };
    ws.getRow(base + 1).height = 32;
  });
  r += Math.ceil(d.stats.length / perRow) * 2;

  // ---- rate bars (e.g. Customer Engagement: Returning rate / New customer share) ----
  const writePerf = after => (d.perf || []).filter(p => !!p.after === after).forEach(p => {
    heading(p.title.toUpperCase());
    if (p.subtitle) {
      ws.mergeCells(r, 1, r, ncols);
      ws.getCell(r, 1).value = p.subtitle;
      ws.getCell(r, 1).font = { italic: true, color: { argb: 'FF555555' } };
      r++;
    }
    ws.mergeCells(r, 1, r, 2); ws.mergeCells(r, 4, r, ncols);
    [[1, 'Measure'], [3, 'Rate'], [4, 'Detail']].forEach(h => { ws.getCell(r, h[0]).value = h[1]; });
    for (let c = 1; c <= ncols; c++) { const cell = ws.getCell(r, c); cell.fill = fill(LIGHT); cell.font = { bold: true }; cell.border = box; }
    r++;
    p.items.forEach(i => {
      ws.mergeCells(r, 1, r, 2); ws.mergeCells(r, 4, r, ncols);
      ws.getCell(r, 1).value = i.label;
      const rate = ws.getCell(r, 3);
      rate.value = i.value === null ? '\u2014' : i.value;
      if (i.value !== null) rate.numFmt = '0%';
      rate.alignment = { horizontal: 'right' }; rate.font = { bold: true };
      ws.getCell(r, 4).value = i.note;
      ws.getCell(r, 4).alignment = { wrapText: true, vertical: 'middle' };
      for (let c = 1; c <= ncols; c++) ws.getCell(r, c).border = box;
      r++;
    });
  });
  writePerf(false);

  // ---- charts, two per row, each with its count table ----
  // The count table is written starting at row `startRow`, in column `col` (1 = A).
  // Returns the first free row under the table.
  const stageTable = (chart, col, startRow) => {
    let rr = startRow;
    const noTotal = crmHasDisplay(chart);          // "22.1h" averages: a Total would be wrong
    [[crmChartKeyLabel(chart), noTotal ? 'Hours' : 'Count']]
      .concat(chart.items.map(i => [i.label, Number(i.count) || 0]))
      .concat(noTotal ? [] : [['Total', crmSum(chart.items)]])
      .forEach((row, idx, all) => {
        const a = ws.getCell(rr, col), b = ws.getCell(rr, col + 1);
        a.value = row[0]; b.value = row[1]; b.alignment = { horizontal: 'right' };
        const isHead = idx === 0, isTot = !noTotal && idx === all.length - 1;
        [a, b].forEach(c => {
          c.border = box;
          if (isHead) { c.fill = fill(LIGHT); c.font = { bold: true }; }
          if (isTot) { c.fill = fill(GREY); c.font = { bold: true }; }
        });
        rr++;
      });
    return rr;
  };

  for (let i = 0; i < d.charts.length; i += 2) {
    const pair = d.charts.slice(i, i + 2);
    heading(pair.map(c => c.title.toUpperCase()).join('  |  '));
    pair.forEach((c, k) => {
      const w = k === 0 ? 410 : 440;
      // horizontal on the page = horizontal picture in the Excel
      const png = crmChartImage(c, w, 240);
      const img = wb.addImage({ base64: png, extension: 'png' });
      ws.addImage(img, { tl: { col: k === 0 ? 1 : 3, row: r - 1 }, ext: { width: w, height: 240 } });
    });

    if (pair.length === 1) {
      // Only ONE chart in this row: use the free space, its count table goes to the RIGHT of the chart,
      // vertically in the MIDDLE of the chart (the 240 px chart is about 12 rows tall)
      const tableRows = pair[0].items.length + 2;                      // header + items + Total
      const offset = Math.max(0, Math.floor((12 - tableRows) / 2));    // empty rows above the table
      const end = stageTable(pair[0], 4, r + offset);
      r = Math.max(r + 13, end);
    } else {
      // Two charts: each count table sits under its own chart
      r += 13;
      let end = r;
      pair.forEach((c, k) => { end = Math.max(end, stageTable(c, k === 0 ? 2 : 4, r)); });
      r = end;
    }
  }

  writePerf(true);   // card that is BELOW the charts on the page

  // ---- the table (only when this tab has one) ----
  if (hasTable) {
    heading(T.title.toUpperCase());
    T.headers.forEach((t, i) => {
      const c = ws.getCell(r, i + 1);
      c.value = t; c.fill = fill(LIGHT); c.font = { bold: true }; c.border = box;
      c.alignment = { vertical: 'middle', horizontal: i === T.amountCol ? 'right' : 'left', wrapText: true };
    });
    ws.getRow(r).height = 22;
    r++;
    if (!T.rows.length) {
      ws.mergeCells(r, 1, r, T.headers.length || ncols);
      ws.getCell(r, 1).value = 'No records for this period.';
      ws.getCell(r, 1).alignment = { horizontal: 'center' };
      ws.getCell(r, 1).font = { italic: true, color: { argb: 'FF777777' } };
      r++;
    }
    T.rows.forEach(row => {
      T.headers.forEach((h, i) => {
        let v = row[i] === undefined ? '' : row[i];
        if (i === T.amountCol) v = d.num(v);
        else if (h === '#') v = Number(v) || v;       // real number: no green "text number" warning
        const c = ws.getCell(r, i + 1);
        c.value = v; c.border = box;
        c.alignment = { vertical: 'middle', horizontal: i === T.amountCol ? 'right' : 'left', wrapText: true };
        if (i === T.amountCol) c.numFmt = '"₱"#,##0.00';
      });
      r++;
    });
    if (T.foot && T.rows.length) {                    // table footer, e.g. the Customer "Total" row
      T.headers.forEach((h, i) => {
        const v = T.foot[i] === undefined ? '' : T.foot[i];
        const num = Number(v);
        const c = ws.getCell(r, i + 1);
        c.value = (v !== '' && !isNaN(num)) ? num : v;
        c.fill = fill(GREY); c.border = box; c.font = { bold: true };
        c.alignment = { vertical: 'middle', horizontal: i >= 2 ? 'right' : 'left' };
      });
      r++;
    }
    if (T.amountCol > 0 && T.rows.length) {           // Total row only when the table has an Amount column
      ws.mergeCells(r, 1, r, T.amountCol);
      ws.getCell(r, 1).value = 'Total';
      ws.getCell(r, T.amountCol + 1).value = T.rows.reduce((s, row) => s + d.num(row[T.amountCol]), 0);
      ws.getCell(r, T.amountCol + 1).numFmt = '"₱"#,##0.00';
      for (let c = 1; c <= T.headers.length; c++) {
        const cell = ws.getCell(r, c);
        cell.fill = fill(GREY); cell.border = box; cell.font = { bold: true };
        if (c === T.amountCol + 1) cell.alignment = { horizontal: 'right' };
      }
      r++;
    }
  }

  // ---- report information (at the BOTTOM of the sheet) ----
  heading('REPORT INFORMATION');
  [[crmPeriodLabel(d), crmPeriodText(d)], ['Report date', d.today], ['Download date', d.today], ['Download time', crmNowTime()]].forEach(row => {
    ws.mergeCells(r, 1, r, 2); ws.mergeCells(r, 3, r, ncols);
    ws.getCell(r, 1).value = row[0]; ws.getCell(r, 1).font = { bold: true, color: { argb: 'FF555555' } };
    ws.getCell(r, 3).value = row[1]; ws.getCell(r, 3).font = { bold: true };
    ws.getCell(r, 3).alignment = { horizontal: 'left' };
    r++;
  });
}

// ExcelJS is normally loaded by the page shell (app-layout.php). If it is not there, load it now,
// so "Export Excel" gives a real .xlsx file instead of silently falling back to CSV.
const CRM_EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
function crmLoadExcelJS() {
  return new Promise(resolve => {
    if (typeof ExcelJS !== 'undefined') return resolve(true);
    const s = document.createElement('script');
    s.src = CRM_EXCELJS_URL;
    s.onload = () => resolve(typeof ExcelJS !== 'undefined');
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}

async function crmExportReportExcel() {
  if (!(await crmLoadExcelJS())) {                  // library could not be loaded (offline?) -> plain CSV
    console.warn('ExcelJS could not be loaded, downloading CSV instead.');
    return crmExportReportCSV();
  }
  const list = crmAllReports();
  const wb = new ExcelJS.Workbook();

  const used = {};
  list.forEach(d => crmBuildSheet(wb, d, used));   // one sheet per tab

  const buf = await wb.xlsx.writeBuffer();
  crmSaveBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), crmFileName(crmPackName(list), 'xlsx'));
}

// PDF  (opens the browser print window: choose "Save as PDF")
//
// Layout:
//   - Every tab is its own <table class="page sec"> and starts on a NEW page.
//   - No running header text. The <thead> of that table is only an empty spacer, so every
//     page of the tab gets white space at the top.
//   - The page TOP margin is 0, so the browser has no room to print its own date / title line.
//     White space comes from the spacer row + the side padding of the cells.
//   - Footer on every page:  "Generated <date, time> · by <user>"  and  "Page X of Y".
//     These two use the @page bottom margin boxes (Chrome / Edge; Firefox ignores them).
// FIT ON ONE PAGE: a tab whose content is only slightly taller than one A4 page (and whose table is small)
// is scaled down a little so it fits on ONE page. Bigger tabs flow to the next page as before.
// A small table is never split: it moves to the next page whole, so a lone "Total" row is never left behind.
function crmFitSections(doc) {
  const mm = 96 / 25.4;                               // CSS px per mm
  const avail = (297 - 14 - 12) * mm * 0.97;          // A4 height - bottom margin - top gap (small safety)
  doc.querySelectorAll('.fit[data-fit="1"]').forEach(box => {
    const h = box.offsetHeight;
    if (h > avail && avail / h >= 0.72) box.style.zoom = String(avail / h);
  });
}
function crmPrintHTML(html, fileName) {
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;visibility:hidden;';   // real A4 width, so the layout can be measured
  document.body.appendChild(f);
  const doc = f.contentWindow.document;
  doc.open(); doc.write(html); doc.close();
  const waits = Array.from(doc.images).map(i => i.complete ? 1 : new Promise(r => { i.onload = i.onerror = r; }));
  Promise.all(waits).then(() => setTimeout(() => {
    // The browser names the saved PDF after the title of the MAIN page (e.g. "Admin Dashboard"),
    // not the title of this hidden print window. So the main page gets the report name while
    // the print window is open, then its own title comes back.
    crmFitSections(doc);
    const oldTitle = document.title;
    if (fileName) document.title = fileName;
    const restore = () => { document.title = oldTitle; };
    f.contentWindow.addEventListener('afterprint', restore, { once: true });
    f.contentWindow.focus();
    f.contentWindow.print();
    setTimeout(() => { restore(); f.remove(); }, 1500);
  }, 200));
}

// ---- PDF drawings for the Admin / Manager charts (vector, no dependence on download-export.css) ----
function crmPdfBarSVG(items) {
  const W = 420, H = 200, L = 10, R = 10, T = 28, B = 44, ph = H - T - B, pw = W - L - R;
  const top = Math.max(1, ...items.map(i => crmN(i.count))), n = Math.max(items.length, 1), slot = pw / n, bw = Math.min(slot * 0.5, 52);
  const F = 'font-family="Arial,Helvetica,sans-serif" text-anchor="middle"';
  let out = '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + (T + ph) + '" y2="' + (T + ph) + '" stroke="#cbd5e1"/>';
  items.forEach((it, i) => {
    const v = crmN(it.count), bh = v > 0 ? Math.max(4, v / top * ph) : 5, x = L + i * slot + (slot - bw) / 2, y = T + ph - bh, cx = x + bw / 2;
    out += '<path d="M' + x + ' ' + (T + ph) + 'V' + (y + 7) + 'a7 7 0 0 1 7 -7h' + (bw - 14) + 'a7 7 0 0 1 7 7V' + (T + ph) + 'z" fill="' + (v > 0 ? (it.color || CRM_GREEN) : '#e2e8f0') + '"/>' +
           '<text ' + F + ' x="' + cx + '" y="' + (y - 7) + '" font-size="12" font-weight="700" fill="' + (v > 0 ? '#111827' : '#94a3b8') + '">' + crmEscape(it.display != null ? it.display : crmFmtN(v)) + '</text>';
    const words = String(it.label).split(' '), lines = []; let cur = '';
    words.forEach(wd => { const t = cur ? cur + ' ' + wd : wd; if (t.length * 5.6 > slot - 6 && cur) { lines.push(cur); cur = wd; } else cur = t; });
    lines.push(cur);
    lines.forEach((t, k) => { out += '<text ' + F + ' x="' + (L + i * slot + slot / 2) + '" y="' + (T + ph + 17 + k * 12) + '" font-size="10.5" font-weight="600" fill="#222">' + crmEscape(t) + '</text>'; });
  });
  return '<svg viewBox="0 0 ' + W + ' ' + H + '">' + out + '</svg>';
}

function crmPdfChartHTML(c) {
  const style = crmChartStyle(c), box = crmChartBox(c);
  const fake = { id: c.id, getAttribute: k => (box ? box.getAttribute(k) : null), clientWidth: 420 };
  if (style && typeof CRM_RP_RENDERERS !== 'undefined' && CRM_RP_RENDERERS[style])
    return '<div class="sdx">' + CRM_RP_RENDERERS[style](c.items, fake, { width: 420, height: 220, noLegend: true }) + '</div>';
  if (crmIsSd(c)) return '<div class="sdx">' + crmPdfBarSVG(c.items) + '</div>';
  return crmIsHChart(c) ? '<div class="rp-hchart">' + crmHChartHTML(c.items) + '</div>' : '<div class="rp-chart">' + crmChartHTML(c.items) + '</div>';
}

// extra PDF styles for the Admin / Manager charts (added after download-export.css, concrete colours only)
const CRM_PDF_EXTRA_CSS = `
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
.sdx{width:100%}
.sdx svg{display:block;width:100%;height:auto}
.sdx .sd-grid{stroke:#e2e8f0;stroke-width:1}
.sdx .rp-dash{stroke-dasharray:3 4}
.sdx .sd-axis{fill:#64748b;font:500 10px Arial,Helvetica,sans-serif}
.sdx .sd-line{fill:none;stroke:#165c43;stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}
.sdx .rp-dot{fill:#fff;stroke:#165c43;stroke-width:2.5}
.sdx .rp-halo{fill:#165c43;fill-opacity:.14}
.sdx .rp-line-val{fill:#111827;font:700 12px Arial,Helvetica,sans-serif}
.sdx .rp-line-val.is-zero{fill:#94a3b8}
.sdx .rp-xlab{fill:#111827;font:600 11px Arial,Helvetica,sans-serif}
.sdx .rp-xlab2{fill:#64748b;font:500 10px Arial,Helvetica,sans-serif}
.sdx .ops-donut-wrap{display:flex;justify-content:center;padding:6px 0}
.sdx .ops-donut{width:160px;height:160px}
.sdx .ops-donut-num{fill:#111827;font:800 20px Arial,Helvetica,sans-serif}
.sdx .ops-donut-cap{fill:#64748b;font:700 7px Arial,Helvetica,sans-serif;letter-spacing:.08em}
.sdx .rp-meter-row{margin-bottom:12px}
.sdx .rp-meter-head{display:flex;justify-content:space-between;gap:8px;font:600 11px Arial,Helvetica,sans-serif;color:#111827;margin-bottom:4px}
.sdx .rp-meter-head small{font:500 9.5px Arial,Helvetica,sans-serif;color:#64748b}
.sdx .rp-meter-head small b{color:#111827}
.sdx .rp-meter-track{display:flex;height:10px;border-radius:99px;overflow:hidden;background:#e8edf3}
.sdx .rp-fill{display:block;height:100%}
.sdx .rp-meter-track:not(.rp-stack) .rp-fill{border-radius:99px}
.sdx .rp-legend{display:flex;flex-wrap:wrap;gap:4px 14px;margin-bottom:10px;font:10px Arial,Helvetica,sans-serif;color:#111827}
.sdx .ops-swatch{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px}
.sdx .sd-empty{padding:30px 0;text-align:center;font:12px Arial,sans-serif;color:#64748b}
`;

// rate bars (e.g. Customer Engagement) as one card
function crmPdfPerfHTML(d, after) {
  const e = crmEscape;
  return (d.perf || []).filter(p => !!p.after === after).map(p =>
    '<div class="perf"><h3>' + e(p.title) + '</h3>' + (p.subtitle ? '<p class="perf-sub">' + e(p.subtitle) + '</p>' : '') +
    '<div class="perf-grid">' + p.items.map(i => {
      const w = i.value === null ? 0 : Math.min(100, Math.round(i.value * 100));
      return '<div class="perf-item"><div class="perf-top"><span>' + e(i.label) + '</span><b>' + e(i.pct) + '</b></div>' +
        '<div class="perf-track"><i style="width:' + w + '%"></i></div><div class="perf-note">' + e(i.note) + '</div></div>';
    }).join('') + '</div></div>').join('');
}

// Tables for the print-ready report. Every displayed analytical value is retained as data.
function crmPdfTable(headers, rows) {
  const e = crmEscape;
  const keep = headers.map((_, col) => rows.some(row => String(row[col] == null ? '' : row[col]).trim() !== ''));
  const selectedHeaders = headers.filter((_, col) => keep[col]);
  if (!selectedHeaders.length) return '<p class="none">No records for this period.</p>';
  const cls = selectedHeaders.map((h, index) => {
    const values = rows.map(row => row[headers.findIndex(original => original === h)]).filter(value => value != null && String(value).trim() !== '');
    const numericHeader = /^(rate|percent|value|amount|result|count|rating|photos|quantity|total|balance|revenue)$/i.test(h);
    const numericValues = values.length && values.every(value => /^\s*[($₱-]?\s*\d[\d,]*(?:\.\d+)?\s*%?\)?\s*$/.test(String(value)) || /^\s*\d+(?:\.\d+)?\s*\/\s*\d+\s*$/.test(String(value)));
    return numericHeader || numericValues ? 'numeric' : /^(details|comment|description|comparison)$/i.test(h) ? 'wide' : 'text';
  });
  const wideAt = cls.findIndex(c => c === 'wide');
  const feedbackWidths = { date: 11, booking: 11, customer: 14, event: 11, rating: 8, comment: 25, photos: 8, 'sales staff': 12 };
  const isFeedbackTable = selectedHeaders.length > 5 && selectedHeaders.every(h => feedbackWidths[String(h).toLowerCase()] != null);
  const widths = isFeedbackTable ? selectedHeaders.map(h => feedbackWidths[String(h).toLowerCase()])
    : selectedHeaders.length === 1 ? [100]
    : selectedHeaders.length === 2 ? [66, 34]
        : selectedHeaders.length === 3 ? (wideAt >= 0 ? [34, 16, 50] : [44, 28, 28])
        : cls.some(c => c === 'wide')
          ? selectedHeaders.map((_, i) => cls[i] === 'wide' ? 34 : (66 / (selectedHeaders.length - 1)))
          : selectedHeaders.map(() => 100 / selectedHeaders.length);
  const body = rows.length
    ? rows.map(row => '<tr>' + row.filter((_, col) => keep[col]).map((value, i) => '<td class="' + cls[i] + '">' + e(value == null ? '' : value) + '</td>').join('') + '</tr>').join('')
    : '<tr><td colspan="' + selectedHeaders.length + '" class="none">No records for this period.</td></tr>';
  const keepTogether = rows.length <= 8 ? ' keep-together' : '';
  return '<table class="data' + keepTogether + '"><colgroup>' + cls.map((c, i) => '<col class="' + c + '" style="width:' + widths[i] + '%">').join('') + '</colgroup><thead><tr>' + selectedHeaders.map((h, i) => '<th class="' + cls[i] + '">' + e(h) + '</th>').join('') +
    '</tr></thead><tbody>' + body + '</tbody></table>';
}

function crmPdfSection(d, index, generated) {
  const T = d.table, e = crmEscape, sections = [];
  let sectionNo = 1;
  const heading = title => '<h3 class="section-title">' + (sectionNo++) + '. ' + e(title) + '</h3>';
  sections.push(heading('Summary'), crmPdfTable(['Metric', 'Result'], d.stats.map(s => [s[0], s[1]])));

  // Place the short financial table beside the summary so it does not become an isolated last-page section.
  if (T.headers && T.headers.length && /financial summary/i.test(T.title || '')) {
    const rows = T.rows.map(r => T.headers.map((_, i) => r[i] == null ? '' : r[i]));
    if (T.foot) rows.push(T.headers.map((_, i) => T.foot[i] == null ? '' : T.foot[i]));
    sections.push(heading(T.title), crmPdfTable(T.headers, rows));
  }

  if (d.perf && d.perf.length) {
    const rows = [];
    d.perf.forEach(p => p.items.forEach(i => rows.push([p.title + ' - ' + i.label, i.pct, i.note || ''])));
    sections.push(heading('Performance indicators'), crmPdfTable(['Measure', 'Rate', 'Comparison'], rows));
  }
  if (d.charts && d.charts.length) {
    sections.push(heading('Analytical breakdowns'));
    d.charts.forEach(c => {
      const segmented = c.items.some(i => Array.isArray(i.segments) && i.segments.length);
      const rows = c.items.flatMap(i => Array.isArray(i.segments) && i.segments.length
        ? i.segments.map(segment => [i.label + ' — ' + segment.label, segment.count])
        : [[i.label, i.display != null ? i.display : i.count]]);
      sections.push('<h4>' + e(c.title) + '</h4>' + crmPdfTable(['Category', segmented ? 'Count' : 'Value'], rows));
    });
  }
  if (T.headers && T.headers.length && !/financial summary/i.test(T.title || '')) {
    const rows = T.rows.map(r => T.headers.map((_, i) => r[i] == null ? '' : r[i]));
    if (T.foot) rows.push(T.headers.map((_, i) => T.foot[i] == null ? '' : T.foot[i]));
    sections.push(heading(T.title || 'Records'), crmPdfTable(T.headers, rows));
  }

  return '<article class="report' + (index ? ' report-next' : '') + '">' +
    '<header class="report-header"><h1>' + e(CRM_BUSINESS_NAME.toUpperCase()) + '</h1><h2>' + e(d.title) + '</h2>' +
    '<p class="period"><b>' + e(crmPeriodLabel(d)) + ':</b> ' + e(crmPeriodText(d)) + '</p>' +
    '<p class="generated">Generated by ' + e(d.user) + ' | ' + e(generated) + '</p></header>' + sections.join('') + '</article>';
}
// Load the print layout; the generated timestamp and user are shown in the report header.
async function crmLoadPdfStylesheet() {
  const response = await fetch(new URL(CRM_PDF_CSS, document.baseURI), { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load PDF CSS (' + response.status + ').');
  return response.text();
}
async function crmDownloadReportPDF() {
  const list = crmAllReports(), e = crmEscape;
  const first = list[0];

  const generatedAt = first.today + ', ' + crmNowTime();
  let pdfCss;
  try {
    pdfCss = await crmLoadPdfStylesheet();
  } catch (error) {
    console.error('Unable to load PDF stylesheet:', error);
    if (window.crmToast) window.crmToast('Could not load the PDF stylesheet. Check that DownloadExport.css is in all-pages-css and try again.', 'error');
    return;
  }
  const title = crmFileName(crmPackName(list), 'pdf').replace(/\.pdf$/, '');

  const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + e(title) + '</title><style>' + pdfCss + CRM_PDF_EXTRA_CSS + '</style></head><body>' +
    list.map((d, i) => crmPdfSection(d, i, generatedAt)).join('') +
    '</body></html>';

  crmPrintHTML(html, title);
}

// BUTTONS (work on every Reports page; the id of the Excel button is still "exportCsvBtn")
if (!window.__crmDownloadExportBound) {
  window.__crmDownloadExportBound = true;
  document.addEventListener('click', function (e) {
    if (e.target.closest('#exportCsvBtn')) crmExportReportCSV();
    if (e.target.closest('#downloadPdfBtn')) crmDownloadReportPDF();
  });
}
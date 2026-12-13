// KAN-70: a month's payouts as a PDF (A4), from the same data as the CSV export (lib/payouts.js people()).
// One section per person: their routes delivered and sorted, adjustments, paid or not, and the total before taxes;
// a total per route owner and for the month at the end.
const PDFDocument = require('pdfkit');
const { eur } = require('./payouts');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = m => `${MONTHS[m.month - 1]} ${m.year}`;

// The built-in PDF fonts only have Latin characters (WinAnsi): keep accents (ä, ö, é), turn anything else into "?"
const safe = v => String(v ?? '').normalize('NFC').replace(/[−–—]/g, '-')
  .replace(/[^\x20-\x7E -ÿ€‘’“”•…]/g, ch => ch.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, '') || '?');

// 1234.5 -> "1 234,50 €"; null -> "No price set"
const money = n => {
  if (n == null) return 'No price set';
  const v = eur(n), [i, d] = Math.abs(v).toFixed(2).split('.');
  return `${v < 0 ? '-' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')},${d} €`;
};
const fiDate = t => t ? new Date(t).toLocaleDateString('fi-FI', { timeZone: 'Europe/Helsinki' }) : '';
const fiDateTime = t => `${fiDate(t)} ${new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Europe/Helsinki', hour: '2-digit', minute: '2-digit' })}`;

const GREY = '#666666', LINE = '#dddddd', AMBER = '#b45309', GREEN = '#15803d';
// columns: x and width on an A4 page with 40 pt margins (515 pt wide)
const COL = { date: [40, 62], week: [104, 34], text: [140, 225], type: [367, 78], amount: [447, 108] };

// month: { year, month }; owners: [{ owner_name, people }]; title: e.g. "Payouts"; subtitle: who it is for.
// Resolves to the PDF as a Buffer.
function payoutsPdf(month, owners, { title = 'Payouts', subtitle = '', now = new Date() } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true,
      info: { Title: `${title} - ${monthName(month)}`, Author: 'Kangodrop' } });
    const chunks = [];
    doc.on('data', c => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
    const bottom = () => doc.page.height - doc.page.margins.bottom - 30;   // room for the page number
    // a new page when h more points don't fit; true when it added one
    const room = h => { if (doc.y + h <= bottom()) return false; doc.addPage(); return true; };

    // text cut to one line of the column, ending in "…" when it is too long
    const fit = (text, w) => {
      let t = safe(text);
      if (doc.widthOfString(t) <= w) return t;
      while (t && doc.widthOfString(t + '…') > w) t = t.slice(0, -1);
      return t.trimEnd() + '…';
    };
    const cell = (text, [x, w], y, opts = {}) => doc.text(fit(text, w), x, y, { width: w, lineBreak: false, ...opts });
    const rule = (y, color = LINE) => doc.moveTo(40, y).lineTo(555, y).lineWidth(0.5).strokeColor(color).stroke();

    // heading
    doc.font('Helvetica-Bold').fontSize(18).fillColor('black').text(safe(`${title} - ${monthName(month)}`), 40, 40);
    doc.font('Helvetica').fontSize(10).fillColor(GREY);
    if (subtitle) doc.text(safe(subtitle));
    doc.text(`Made ${fiDateTime(now)} · Amounts in euros, before taxes`);
    doc.moveDown(1);

    const tableHead = () => {
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(8).fillColor(GREY);
      cell('Date', COL.date, y); cell('Week', COL.week, y); cell('Route / note', COL.text, y); cell('Type', COL.type, y);
      cell('Amount', COL.amount, y, { align: 'right' });
      doc.y = y + 12; rule(doc.y - 2);
    };
    const row = (cols, { color = 'black', bold = false } = {}) => {
      if (room(14)) tableHead();
      const y = doc.y;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('black');
      cell(cols.date, COL.date, y); cell(cols.week, COL.week, y); cell(cols.text, COL.text, y); cell(cols.type, COL.type, y);
      doc.fillColor(color); cell(cols.amount, COL.amount, y, { align: 'right' });
      doc.y = y + 14;
    };

    const person = p => {
      room(60);
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(12).fillColor('black').text(fit(p.name, 330), 40, y, { width: 330, lineBreak: false });
      doc.font('Helvetica-Bold').fontSize(9).fillColor(p.paid ? GREEN : GREY)
        .text(p.paid ? `Paid ${fiDate(p.paid.paid_at)}` : 'Not paid', 375, y + 2, { width: 180, align: 'right' });
      doc.font('Helvetica').fontSize(9).fillColor(GREY)
        .text(`${p.deliveries} delivered · ${p.sortings} sorted${p.missing_prices ? ` · ${p.missing_prices} without a price` : ''}`, 40, y + 16);
      doc.y = y + 32;
      tableHead();
      for (const l of p.lines) row({ date: fiDate(l.at), week: l.iso_week, text: l.route_name, type: l.kind === 'delivery' ? 'Delivered' : 'Sorted',
        amount: money(l.price) }, { color: l.price == null ? AMBER : 'black' });
      for (const a of p.adjustments) row({ date: fiDate(a.created_at), week: '', text: a.note, type: 'Adjustment', amount: money(a.amount) });
      if (!p.lines.length && !p.adjustments.length) row({ date: '', week: '', text: 'Nothing this month', type: '', amount: '' }, { color: GREY });
      room(20);
      rule(doc.y);
      doc.y += 4;
      row({ date: '', week: '', text: 'Total (before taxes)', type: '', amount: money(p.total) }, { bold: true });
      doc.y += 14;
    };

    const totalLine = (label, amount) => {
      room(24);
      rule(doc.y, '#999999');
      doc.y += 6;
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(11).fillColor('black');
      doc.text(safe(label), 40, y, { width: 360 });
      doc.text(money(amount), 400, y, { width: 155, align: 'right' });
      doc.y = y + 22;
    };

    const people = owners.flatMap(o => o.people);
    if (!people.length) doc.font('Helvetica').fontSize(11).fillColor(GREY).text('No routes delivered or sorted this month.');
    for (const o of owners) {
      if (!o.people.length) continue;
      if (owners.length > 1) {
        room(80);
        doc.font('Helvetica-Bold').fontSize(14).fillColor('black').text(safe(o.owner_name), 40, doc.y);
        doc.y += 8;
      }
      o.people.forEach(person);
      if (owners.length > 1) { totalLine(`Total ${o.owner_name}`, o.people.reduce((s, p) => s + p.total, 0)); doc.y += 10; }
    }
    if (people.length > 1) totalLine(`Total ${monthName(month)} (before taxes)`, people.reduce((s, p) => s + p.total, 0));

    // page numbers
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const b = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8).fillColor(GREY)
        .text(`Kangodrop · ${safe(title)} ${monthName(month)} · Page ${i + 1} of ${range.count}`, 40, doc.page.height - 30, { width: 515, align: 'center', lineBreak: false });
      doc.page.margins.bottom = b;
    }
    doc.end();
  });
}

module.exports = { payoutsPdf, safe, money };

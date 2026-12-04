'use strict';
/**
 * Official AFASSS result sheet renderer (PDF).
 * Shared by every route that exports or previews a result as a PDF so that the
 * PDF, the printed page and the online sheet stay identical.
 */
const path = require('node:path');
const PDFDocument = require('pdfkit');
const { setting, GRADE_SCALE } = require('../db');

const LOGO = path.join(__dirname, '..', '..', 'public', 'assets', 'Sec-Sch-logo.jpg');

const NAVY = '#0b2545';
const GOLD = '#a67c1f';
const INK = '#16202c';
const MUTED = '#4a5b70';
const LINE = '#9fb0c4';
const ZEBRA = '#f2f6fb';
const HEAD_BG = '#eaf0f8';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

function longDate(value) {
  if (!value) return '—';
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(value);
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

function ordinal(n) {
  if (!n) return '—';
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function drawSheet(doc, sheet) {
  const pageW = doc.page.width;
  const left = 34;
  const right = pageW - 34;
  const innerW = right - left;
  const cx = pageW / 2;

  doc.rect(0, 0, pageW, doc.page.height).fill('#ffffff');

  // ---- school crest watermark behind the whole sheet ------------------
  // Laid down before any content so it always sits behind the text.
  const wmW = 92;
  const wmCols = 4;
  const wmRows = 5;
  const wmStepX = pageW / wmCols;
  const wmStepY = doc.page.height / wmRows;
  try {
    doc.save();
    doc.opacity(0.055);
    for (let r = 0; r < wmRows; r += 1) {
      for (let c = 0; c < wmCols; c += 1) {
        const wx = c * wmStepX + (wmStepX - wmW) / 2 + (r % 2 ? 8 : 0);
        const wy = r * wmStepY + (wmStepY - wmW) / 2;
        doc.image(LOGO, wx, wy, { width: wmW, height: wmW });
      }
    }
    doc.restore();
    doc.opacity(1);
  } catch (_) { /* watermark is decorative */ }

  // ---- outer frames -------------------------------------------------
  doc.lineWidth(1.6).strokeColor(NAVY).rect(left - 12, 20, innerW + 24, doc.page.height - 40).stroke();
  doc.lineWidth(0.7).strokeColor(GOLD).rect(left - 8, 24, innerW + 16, doc.page.height - 48).stroke();

  // ---- A. school header ---------------------------------------------
  const headerTop = 36;
  const LOGO_W = 54;
  try { doc.image(LOGO, left + 1, headerTop, { width: LOGO_W, height: LOGO_W }); } catch (_) { /* logo optional */ }
  try { doc.image(LOGO, right - LOGO_W - 1, headerTop, { width: LOGO_W, height: LOGO_W }); } catch (_) { /* logo optional */ }

  const headTextX = left + LOGO_W + 8;
  const headTextW = innerW - (LOGO_W + 8) * 2;
  doc.fillColor(NAVY).font('Times-Bold').fontSize(13.6)
    .text(setting('school_name'), headTextX, headerTop + 3, { width: headTextW, align: 'center', lineGap: -1 });

  let y = doc.y + 3;
  doc.font('Times-Roman').fontSize(8.8).fillColor('#222')
    .text(setting('school_address'), headTextX, y, { width: headTextW, align: 'center' });
  y = doc.y + 1;
  doc.fontSize(8.6).fillColor('#222')
    .text(`Tel: ${setting('school_phone')}   •   Email: ${setting('school_email')}`,
      headTextX, y, { width: headTextW, align: 'center' });
  y = doc.y + 2;
  doc.font('Helvetica-Bold').fontSize(7.4).fillColor(GOLD)
    .text(String(setting('school_motto')).toUpperCase(), headTextX, y, { width: headTextW, align: 'center', characterSpacing: 1.2 });
  y = doc.y + 8;

  doc.lineWidth(0.9).strokeColor(NAVY).moveTo(left, y).lineTo(right, y).stroke();
  doc.lineWidth(0.6).strokeColor(GOLD).moveTo(left, y + 2.4).lineTo(right, y + 2.4).stroke();
  y += 12;

  doc.font('Helvetica-Bold').fontSize(9.6).fillColor(NAVY)
    .text('STUDENT TERMINAL RESULT REPORT', left, y, { width: innerW, align: 'center', characterSpacing: 2 });
  y = doc.y + 1;
  doc.font('Helvetica-Bold').fontSize(7.4).fillColor(GOLD)
    .text(`${sheet.term.session_name} ACADEMIC SESSION  ·  ${String(sheet.term.name).toUpperCase()}`,
      left, y, { width: innerW, align: 'center', characterSpacing: 1 });
  y = doc.y + 10;
  if (sheet.isSample) {
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#a3282c')
      .text('SAMPLE', left, y, { width: innerW, align: 'right', characterSpacing: 1.2 });
    y = doc.y + 6;
  }

  // ---- B. student information ---------------------------------------
  const boxW = innerW;
  const rowsLeft = [
    ['STUDENT NAME', sheet.student.full_name],
    ['REGISTRATION NO.', sheet.student.reg_no],
    ['CLASS', sheet.student.class_name],
  ];
  const rowsRight = [
    ['TERM', sheet.term.name],
    ['ACADEMIC SESSION', sheet.term.session_name],
    ['CLASS SIZE', sheet.classSize ? `${sheet.classSize} students` : '—'],
  ];
  const boxH = 52;
  doc.roundedRect(left, y, boxW, boxH, 3).fillAndStroke('#f6f8fc', '#a9b7c8');
  const colW = boxW / 2;
  let ry = y + 7;
  for (let i = 0; i < 3; i += 1) {
    doc.font('Helvetica-Bold').fontSize(7.2).fillColor(MUTED)
      .text(rowsLeft[i][0], left + 10, ry, { width: 86 });
    doc.font('Times-Bold').fontSize(9).fillColor('#101c2b')
      .text(String(rowsLeft[i][1]), left + 98, ry - 0.6, { width: colW - 112 });
    doc.font('Helvetica-Bold').fontSize(7.2).fillColor(MUTED)
      .text(rowsRight[i][0], left + colW + 6, ry, { width: 86 });
    doc.font('Times-Bold').fontSize(9).fillColor('#101c2b')
      .text(String(rowsRight[i][1]), left + colW + 94, ry - 0.6, { width: colW - 108 });
    ry += 15;
  }
  y += boxH + 12;

  // ---- C. academic result table -------------------------------------
  const cols = [
    { key: 'sn', label: '#', w: 20, align: 'left' },
    { key: 'subject', label: 'SUBJECT', w: 0, align: 'left' },
    { key: 'ca1', label: '1ST CA', w: 38, align: 'right' },
    { key: 'ca2', label: '2ND CA', w: 38, align: 'right' },
    { key: 'ca3', label: '3RD CA', w: 38, align: 'right' },
    { key: 'exam', label: 'EXAM', w: 40, align: 'right' },
    { key: 'total', label: 'TOTAL', w: 40, align: 'right' },
    { key: 'grade', label: 'GRADE', w: 38, align: 'center' },
    { key: 'remark', label: 'REMARK', w: 74, align: 'left' },
  ];
  const fixed = cols.reduce((s, c) => s + c.w, 0);
  cols[1].w = innerW - fixed;

  const rowH = 15.5;
  const headH = 20;

  function drawHead(top) {
    doc.rect(left, top, innerW, headH).fill(NAVY);
    let x = left;
    doc.font('Helvetica-Bold').fontSize(6.9).fillColor('#ffffff');
    for (const c of cols) {
      doc.text(c.label, x + 3, top + 6.5, { width: c.w - 6, align: c.align });
      x += c.w;
    }
    return top + headH;
  }

  y = drawHead(y);
  doc.lineWidth(0.5).strokeColor(LINE);
  const rows = sheet.rows.length ? sheet.rows : [];
  if (!rows.length) {
    doc.rect(left, y, innerW, 34).fillAndStroke('#ffffff', LINE);
    doc.font('Times-Italic').fontSize(8.5).fillColor(MUTED)
      .text(sheet.isSample ? 'Sample copy — no student results recorded.' : 'No results recorded yet.',
        left, y + 12, { width: innerW, align: 'center' });
    y += 34;
  } else {
    rows.forEach((r, i) => {
      const values = {
        sn: String(i + 1),
        subject: r.subject_name,
        ca1: String(Number(r.ca1).toFixed(0)),
        ca2: String(Number(r.ca2).toFixed(0)),
        ca3: String(Number(r.ca3).toFixed(0)),
        exam: String(Number(r.exam).toFixed(0)),
        total: String(Number(r.total).toFixed(0)),
        grade: r.grade || '—',
        remark: r.grade_remark || '—',
      };
      if (i % 2 === 1) doc.rect(left, y, innerW, rowH).fill(ZEBRA);
      doc.rect(left, y, innerW, rowH).stroke(LINE);
      let x = left;
      for (const c of cols) {
        const isNum = ['ca1', 'ca2', 'ca3', 'exam', 'total', 'grade'].includes(c.key);
        doc.font(c.key === 'subject' ? 'Times-Bold' : (isNum ? 'Helvetica-Bold' : 'Times-Roman'))
          .fontSize(c.key === 'remark' ? 7.4 : 8.4)
          .fillColor(r.grade === 'F9' && c.key === 'grade' ? '#a3282c' : INK);
        doc.text(values[c.key], x + 3, y + 4.4, { width: c.w - 6, align: c.align, lineBreak: false, ellipsis: true });
        x += c.w;
      }
      y += rowH;
    });

    // totals row (aligned with the columns above it)
    doc.rect(left, y, innerW, 17).fillAndStroke(HEAD_BG, NAVY);
    let tx = left;
    const totals = {
      subject: `${sheet.totalMarks} of ${sheet.obtainable} marks  ·  ${sheet.subjectsOffered} subject${sheet.subjectsOffered === 1 ? '' : 's'} offered`,
      total: String(sheet.totalMarks),
      grade: `${sheet.average}%`,
    };
    doc.font('Helvetica-Bold').fontSize(7.9).fillColor(NAVY);
    for (const c of cols) {
      if (c.key === 'sn') {
        doc.fontSize(6.8).text('TOT', tx + 2, y + 5.4, { width: c.w - 4, lineBreak: false });
      } else if (c.key === 'subject') {
        doc.text(totals.subject, tx + 4, y + 4.8, { width: c.w + 100, lineBreak: false });
      } else if (c.key === 'total') {
        doc.text(totals.total, tx + 3, y + 4.8, { width: c.w - 6, align: 'right' });
      } else if (c.key === 'grade') {
        doc.fontSize(7.2).text(totals.grade, tx + 3, y + 4.8, { width: c.w - 6, align: 'center' });
      }
      tx += c.w;
    }
    y += 17;
  }
  y += 10;

  // ---- D. summary + grading legend ----------------------------------
  const gap = 8;
  const sumW = (innerW - gap) * 0.56;
  const legendW = innerW - gap - sumW;
  const summary = [
    ['Total Marks Obtained', sheet.subjectsOffered ? `${sheet.totalMarks} / ${sheet.obtainable}` : '—'],
    ['Overall Average', sheet.subjectsOffered ? `${sheet.average}%` : '—'],
    ['Number of Subjects Offered', sheet.subjectsOffered ? String(sheet.subjectsOffered) : '—'],
    ['Class Position', sheet.position ? `${ordinal(sheet.position)} of ${sheet.classSize}` : '—'],
    ['Class Average', sheet.classAverage ? `${sheet.classAverage}%` : '—'],
    ['Date of Publication', sheet.publishedAt ? longDate(sheet.publishedAt) : '—'],
  ];
  const sumH = 14 + summary.length * 13 + 4;

  doc.roundedRect(left, y, sumW, sumH, 3).fillAndStroke('#ffffff', '#a9b7c8');
  doc.rect(left, y, sumW, 14).fill(NAVY);
  doc.font('Helvetica-Bold').fontSize(6.9).fillColor('#ffffff')
    .text('PERFORMANCE SUMMARY', left + 5, y + 4.4, { characterSpacing: 0.8 });
  let sy = y + 19;
  for (const [k, v] of summary) {
    doc.font('Helvetica').fontSize(7.6).fillColor('#33445a').text(k, left + 6, sy, { width: sumW - 90 });
    doc.font('Helvetica-Bold').fontSize(8.4).fillColor(NAVY).text(v, left + sumW - 88, sy - 0.6, { width: 82, align: 'right' });
    sy += 13;
  }

  const legendX = left + sumW + gap;
  const legendRows = Math.ceil(GRADE_SCALE.length / 2);
  const legendH = Math.max(sumH, 14 + legendRows * 12 + 5);
  doc.roundedRect(legendX, y, legendW, legendH, 3).fillAndStroke('#ffffff', '#a9b7c8');
  doc.rect(legendX, y, legendW, 14).fill(NAVY);
  doc.font('Helvetica-Bold').fontSize(6.9).fillColor('#ffffff')
    .text('GRADING SYSTEM', legendX + 5, y + 4.4, { characterSpacing: 0.8 });
  const cellW = legendW / 2;
  GRADE_SCALE.forEach((g, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const gx = legendX + col * cellW + 5;
    const gy = y + 19 + row * 12;
    doc.font('Helvetica-Bold').fontSize(7.2).fillColor(NAVY).text(g.grade, gx, gy, { width: 17 });
    doc.font('Helvetica').fontSize(6.9).fillColor('#33445a')
      .text(`${g.min}-${g.min === 70 ? 100 : g.min + 9}: ${g.remark}`, gx + 17, gy + 0.3,
        { width: cellW - 22, lineBreak: false, ellipsis: true });
  });
  y += Math.max(sumH, legendH) + 10;

  // ---- principal's remark -------------------------------------------
  const remarkH = 34;
  doc.roundedRect(left, y, innerW, remarkH, 3).fillAndStroke('#fffdf6', '#a9b7c8');
  doc.rect(left, y, 2.6, remarkH).fill(GOLD);
  doc.font('Helvetica-Bold').fontSize(6.9).fillColor(GOLD)
    .text("PRINCIPAL'S GENERAL REMARK", left + 9, y + 5, { characterSpacing: 0.8 });
  doc.font('Times-Italic').fontSize(9).fillColor('#1a2637')
    .text(String(sheet.remark || ''), left + 9, y + 14, { width: innerW - 20, height: 18, ellipsis: true });
  y += remarkH + 22;

  // ---- notes panel fills the space above the signatures ---------------
  const sigY = Math.max(y + 30, doc.page.height - 128);
  const notesH = 60;
  const notesTop = sigY - notesH - 12;
  if (notesTop > y + 8) {
    doc.roundedRect(left, notesTop, innerW, notesH, 3).fillAndStroke('#ffffff', '#c2cedd');
    doc.font('Helvetica-Bold').fontSize(6.9).fillColor(MUTED)
      .text('NOTES', left + 8, notesTop + 6, { characterSpacing: 0.9 });
    const noteLines = [
      'This report sheet is issued only after the Principal has approved and published the results for the term.',
      'Scores comprise three continuous assessment components and one examination; grades are assigned from the total score.',
      'This result remains the property of the school and is valid only with the official school stamp.',
      'Any erasure, alteration or unauthorised reproduction renders this document invalid.',
    ];
    noteLines.forEach((line, i) => {
      const ly = notesTop + 16 + i * 9;
      doc.font('Helvetica').fontSize(6.4).fillColor('#7a8899').text('\u2022', left + 9, ly, { width: 6 });
      doc.font('Helvetica').fontSize(6.9).fillColor('#55647a')
        .text(line, left + 16, ly - 0.4, { width: innerW - 26, lineBreak: false, ellipsis: true });
    });
  }

  // ---- E. signatures ------------------------------------------------
  const sigW = innerW / 4;
  const sigs = [
    ['Student', sheet.student.full_name],
    ['Form Master / Mistress', 'Class Teacher'],
    [`${setting('principal_title')} & Signature`, setting('principal_name')],
    ['School Seal', 'Official School Stamp'],
  ];
  sigs.forEach((s, i) => {
    const sx = left + i * sigW;
    doc.lineWidth(0.7).strokeColor('#33445a')
      .moveTo(sx + 18, sigY + 16).lineTo(sx + sigW - 18, sigY + 16).stroke();
    doc.font('Helvetica-Bold').fontSize(8.2).fillColor(NAVY)
      .text(s[1], sx, sigY + 21, { width: sigW, align: 'center' });
    doc.font('Helvetica').fontSize(6.8).fillColor(MUTED)
      .text(String(s[0]).toUpperCase(), sx, sigY + 32, { width: sigW, align: 'center', characterSpacing: 0.6 });
  });

  // footer
  const footY = doc.page.height - 52;
  doc.lineWidth(0.5).strokeColor('#a9b7c8').moveTo(left, footY).lineTo(right, footY).stroke();
  doc.font('Helvetica').fontSize(6.7).fillColor('#55647a')
    .text(`Issued: ${sheet.publishedAt ? longDate(sheet.publishedAt) : '—'}   •   Reference: ${sheet.student.reg_no}`,
      left, footY + 4, { width: innerW * 0.6 });
  doc.text(`Verify: ${setting('school_email')} • ${setting('school_phone')}`, left + innerW * 0.6, footY + 4,
    { width: innerW * 0.4, align: 'right' });
}

function sendPdf(res, sheet, filename) {
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: {
    Title: `${sheet.student.full_name} — ${sheet.term.session_name} ${sheet.term.name} Result`,
    Author: setting('school_name'),
    Subject: 'Official student terminal result report',
    Keywords: 'AFASSS, result, report sheet',
  } });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  doc.pipe(res);
  drawSheet(doc, sheet);
  doc.end();
}

function safeName(s) {
  return String(s).replace(/[^A-Za-z0-9._-]+/g, '_');
}


module.exports = { drawSheet, sendPdf, safeName };

// PDFs for field jobs: the contract-style job sheet for the person in charge to sign,
// and the monthly summary for Admin, Boss and Finance. Same First Choice look as the other reports.

import { fieldMoney, FIELD_GROUPS, fieldJobLabel, fieldLinesByPiece, fieldPieceName, PAY_METHODS, purchaseMoney, sqmDate, type FieldJob, type Purchase } from '@fca/core';
import { loadLogo, type Logo } from './specialPdf';

type RGB = [number, number, number];
type Doc = import('jspdf').jsPDF;
const INK: RGB = [27, 35, 33],
  MUT: RGB = [107, 119, 116],
  ORANGE: RGB = [213, 80, 43],
  PURPLE: RGB = [89, 37, 84],
  WARM: RGB = [251, 242, 237],
  GREEN: RGB = [30, 128, 72],
  RED: RGB = [190, 40, 40],
  BAND: RGB[] = [
    [236, 178, 46],
    [227, 134, 46],
    [213, 80, 43],
    [189, 34, 82],
    [105, 40, 97],
    [89, 37, 84],
  ];
const rwf = (n: number) => Math.round(n).toLocaleString('en-US');
const today = () => sqmDate(new Date().toISOString().slice(0, 10));
const endDay = (j: FieldJob) => {
  const d = new Date(`${j.start_date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + j.days - 1);
  return d.toISOString().slice(0, 10);
};

async function setup(orientation: 'portrait' | 'landscape') {
  const [{ jsPDF }, autoTableMod, MARK, WORD] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
    loadLogo('/sqm-mark.png', 449 / 425),
    loadLogo('/sqm-wordmark.png', 1033 / 270),
  ]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation });
  const PW = orientation === 'portrait' ? 210 : 297,
    PH = orientation === 'portrait' ? 297 : 210,
    M = 14;
  const band = (y: number, h: number, x0 = 0, x1 = PW) => {
    const w = (x1 - x0) / BAND.length;
    BAND.forEach((c, i) => {
      doc.setFillColor(...c);
      doc.rect(x0 + i * w, y, w + 0.05, h, 'F');
    });
  };
  const img = (L: Logo, x: number, y: number, h: number) => {
    if (L.src)
      try {
        doc.addImage(L.src, 'PNG', x, y, h * L.r, h);
      } catch {
        /* logo missing: carry on */
      }
    return h * L.r;
  };
  const header = (title: string, sub: string) => {
    band(0, 3);
    const mw = img(MARK, M, 8, 15);
    img(WORD, M + mw + 3, 11, 9);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(...PURPLE);
    doc.text(title, PW - M, 15, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(...ORANGE);
    doc.text(sub, PW - M, 21, { align: 'right' });
    band(27, 0.7, M, PW - M);
  };
  const footer = (madeBy: string) => {
    const pages = doc.getNumberOfPages();
    for (let p = 1; p <= pages; p++) {
      doc.setPage(p);
      doc.setFontSize(7.5);
      doc.setTextColor(...MUT);
      doc.text(`First Choice Africa Ltd · made by ${madeBy} on ${today()}`, M, PH - 7);
      doc.text(`Page ${p} of ${pages}`, PW - M, PH - 7, { align: 'right' });
      band(PH - 3, 3);
    }
  };
  const lastY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  const heading = (text: string, y: number) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...PURPLE);
    doc.text(text, M, y);
    doc.setFont('helvetica', 'normal');
  };
  const tableStyle = {
    theme: 'plain' as const,
    styles: { font: 'helvetica', fontSize: 8.4, textColor: INK, cellPadding: { top: 1.5, bottom: 1.5, left: 1.6, right: 1.6 }, lineColor: [232, 226, 229] as RGB, valign: 'top' as const },
    headStyles: { fontStyle: 'bold' as const, textColor: PURPLE, lineWidth: { bottom: 0.5 }, lineColor: PURPLE },
    bodyStyles: { lineWidth: { bottom: 0.15 } },
  };
  return { doc, autoTable: autoTableMod.default, PW, PH, M, header, footer, lastY, heading, tableStyle };
}

async function loadPic(url: string): Promise<Logo | null> {
  const l = await loadLogo(url, 1);
  return l.src ? l : null;
}

/** The job sheet: details, costs, payments, EBM, the person in charge's signature, then every picture. */
export async function buildFieldContract(j: FieldJob, madeBy: string, photoUrl: (path: string) => Promise<string>): Promise<Blob> {
  const { doc, autoTable, PW, PH, M, header, footer, lastY, heading, tableStyle } = await setup('portrait');
  const m = fieldMoney(j);
  header('Field job agreement', `${j.job_no} · ${sqmDate(j.created_at.slice(0, 10))}`);

  autoTable(doc, {
    ...tableStyle,
    startY: 32,
    margin: { left: M, right: M },
    body: [
      ['Client', j.client],
      ['Type of job', fieldJobLabel(j)],
      ['Person in charge', `${j.in_charge}${j.in_charge_phone ? ` · ${j.in_charge_phone}` : ''}`],
      ['Made by (FCA)', j.created_by_name],
      ['Days of the job', `${j.days} day${j.days > 1 ? 's' : ''} · ${sqmDate(j.start_date)}${j.days > 1 ? ` to ${sqmDate(endDay(j))}` : ''}`],
      ...(j.site ? [['Site', j.site]] : []),
      ...(j.so_number ? [['SO number', j.so_number]] : []),
      ...(j.details ? [['Job details', j.details]] : []),
      ['Approval', j.status === 'approved' || j.status === 'done' ? `Approved by ${j.decided_by_name}${j.decided_at ? ` on ${sqmDate(j.decided_at.slice(0, 10))}` : ''}` : j.status === 'rejected' ? 'Sent back' : 'Waiting for approval'],
    ],
    columnStyles: { 0: { cellWidth: 38, textColor: MUT }, 1: { fontStyle: 'bold' } },
  });

  let y = lastY() + 8;
  heading('Cost breakdown', y);
  autoTable(doc, {
    ...tableStyle,
    startY: y + 2,
    margin: { left: M, right: M },
    head: [['#', 'Line', 'Qty / sqm / days', 'Price', 'Total', 'EBM']],
    body: [
      ...(() => {
        const row = (l: FieldJob['lines'][number], i: number) => [String(i + 1), `${FIELD_GROUPS[l.group]}: ${l.what}`, `${l.qty}${l.group === 'pasting' ? ' sqm' : ''}`, rwf(l.unit_price), rwf(l.qty * l.unit_price), l.ebm === 'needed' ? 'Needed' : '–'];
        if (!(j.pieces ?? []).length) return j.lines.map(row);
        let i = 0;
        const shade = { fillColor: [238, 240, 244] as [number, number, number], fontStyle: 'bold' as const };
        return fieldLinesByPiece(j).flatMap((part, n) => [
          [{ content: part.piece ? `Piece ${n + 1}: ${fieldPieceName(part.piece)}` : 'For the whole job', colSpan: 4, styles: shade }, { content: rwf(part.total), styles: { ...shade, halign: 'right' as const } }, { content: '', styles: shade }],
          ...part.lines.map((l) => row(l, i++)),
        ]);
      })(),
      [{ content: 'Total (RWF)', colSpan: 4, styles: { fontStyle: 'bold' } }, { content: rwf(m.cost), styles: { fontStyle: 'bold', halign: 'right' } }, ''],
    ],
    columnStyles: { 0: { cellWidth: 8, textColor: MUT }, 2: { halign: 'right', cellWidth: 26 }, 3: { halign: 'right', cellWidth: 24 }, 4: { halign: 'right', cellWidth: 26 }, 5: { cellWidth: 16 } },
  });

  y = lastY() + 8;
  if (y > PH - 70) {
    doc.addPage();
    y = 20;
  }
  heading(`Payments to ${j.in_charge}`, y);
  autoTable(doc, {
    ...tableStyle,
    startY: y + 2,
    margin: { left: M, right: M },
    head: [['Date', 'How', 'Reference', 'Paid by', 'Amount']],
    body: [
      ...(j.payments.length ? j.payments.map((p) => [sqmDate(p.date), PAY_METHODS[p.method], p.ref, p.by, rwf(p.amount)]) : [[{ content: 'No payment yet.', colSpan: 5, styles: { textColor: MUT } }]]),
      [{ content: 'Paid', colSpan: 4, styles: { fontStyle: 'bold' } }, { content: rwf(m.paid), styles: { fontStyle: 'bold', halign: 'right' } }],
      [{ content: 'Balance still to pay', colSpan: 4, styles: { fontStyle: 'bold', textColor: m.toPay ? RED : GREEN } }, { content: rwf(m.toPay), styles: { fontStyle: 'bold', halign: 'right', textColor: m.toPay ? RED : GREEN } }],
    ],
    columnStyles: { 4: { halign: 'right', cellWidth: 28 } },
  });

  y = lastY() + 8;
  if (y > PH - 60) {
    doc.addPage();
    y = 20;
  }
  heading('EBM receipts', y);
  autoTable(doc, {
    ...tableStyle,
    startY: y + 2,
    margin: { left: M, right: M },
    head: [['Date', 'EBM number', 'For', 'Amount']],
    body: [
      ...(j.ebms.length ? j.ebms.map((e) => [sqmDate(e.date), e.number, e.what, rwf(e.amount)]) : [[{ content: 'No EBM yet.', colSpan: 4, styles: { textColor: MUT } }]]),
      [{ content: `EBM received ${rwf(m.ebm)} of ${rwf(m.ebmNeeded)} needed · still to collect`, colSpan: 3, styles: { fontStyle: 'bold', textColor: m.ebmLeft ? RED : GREEN } }, { content: rwf(m.ebmLeft), styles: { fontStyle: 'bold', halign: 'right', textColor: m.ebmLeft ? RED : GREEN } }],
    ],
    columnStyles: { 3: { halign: 'right', cellWidth: 28 } },
  });

  // signature of the person in charge
  y = lastY() + 12;
  if (y > PH - 50) {
    doc.addPage();
    y = 24;
  }
  doc.setFontSize(8.5);
  doc.setTextColor(...INK);
  const said = doc.splitTextToSize(
    `I, ${j.in_charge}, agree to do this job as described above for ${rwf(m.cost)} RWF, and to give First Choice Africa Ltd the EBM receipts for the items marked "Needed".`,
    PW - 2 * M,
  );
  doc.text(said, M, y);
  y += said.length * 4 + 16;
  doc.setDrawColor(...MUT);
  doc.setLineWidth(0.3);
  doc.line(M, y, M + 80, y);
  doc.line(M + 100, y, M + 150, y);
  doc.setFontSize(8);
  doc.setTextColor(...MUT);
  doc.text(`Signature of the person in charge: ${j.in_charge}`, M, y + 4.5);
  doc.text('Date', M + 100, y + 4.5);

  // pictures and screenshots, then the payment proofs
  const sets: [string, string[]][] = [
    ['Pictures and screenshots of the job', j.files.filter((f) => !f.endsWith('.pdf'))],
    ['Proof of payment', j.payments.flatMap((p) => p.proof).filter((f) => !f.endsWith('.pdf'))],
    ['EBM receipts', j.ebms.map((e) => e.file).filter((f) => !f.endsWith('.pdf'))],
  ];
  for (const [title, paths] of sets) {
    if (!paths.length) continue;
    const pics = (await Promise.all(paths.map((p) => photoUrl(p).then(loadPic, () => null)))).filter((x): x is Logo => !!x);
    if (!pics.length) continue;
    doc.addPage();
    let py = 18;
    heading(title, py);
    py += 5;
    let px = M;
    const boxH = 80,
      gap = 5;
    for (const pic of pics) {
      let h = boxH,
        w = h * pic.r;
      if (w > PW - 2 * M) {
        w = PW - 2 * M;
        h = w / pic.r;
      }
      if (px + w > PW - M) {
        px = M;
        py += boxH + gap;
      }
      if (py + h > PH - 14) {
        doc.addPage();
        py = 18;
        px = M;
      }
      try {
        doc.addImage(pic.src, 'JPEG', px, py, w, h);
        doc.setDrawColor(221, 214, 218);
        doc.rect(px, py, w, h);
      } catch {
        /* skip a picture that cannot be drawn */
      }
      px += w + gap;
    }
  }

  footer(madeBy);
  return doc.output('blob');
}

/** Monthly summary: totals, money by person in charge, every job of the month, what is still open. */
export async function buildFieldMonthly(all: FieldJob[], month: string, madeBy: string): Promise<Blob> {
  const { doc, autoTable, PW, PH, M, header, footer, lastY, heading, tableStyle } = await setup('landscape');
  const [yy, mm] = month.split('-').map(Number);
  const label = new Date(Date.UTC(yy, mm - 1, 15)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const live = all.filter((j) => !j.cancelled);
  const ofMonth = all.filter((j) => j.created_at.slice(0, 7) === month || j.start_date.slice(0, 7) === month).sort((a, b) => a.job_no.localeCompare(b.job_no));
  const liveMonth = ofMonth.filter((j) => !j.cancelled);
  const sum = (js: FieldJob[], k: keyof ReturnType<typeof fieldMoney>) => js.reduce((t, j) => t + fieldMoney(j)[k], 0);
  const open = live.filter((j) => j.status === 'approved');
  const paidInMonth = live.flatMap((j) => j.payments).filter((p) => p.date.slice(0, 7) === month).reduce((t, p) => t + p.amount, 0);

  header('Field jobs · monthly report', label);
  const tiles: [string, string, RGB][] = [
    ['Jobs this month', `${liveMonth.length} (${liveMonth.filter((j) => j.status === 'done').length} done)`, PURPLE],
    ['Total cost', rwf(sum(liveMonth, 'cost')), PURPLE],
    ['Paid on these jobs', rwf(sum(liveMonth, 'paid')), GREEN],
    ['Paid during the month', rwf(paidInMonth), GREEN],
    ['Still to pay (all jobs)', rwf(sum(open, 'toPay')), RED],
    ['EBM missing (all jobs)', rwf(sum(open, 'ebmLeft')), RED],
  ];
  const tw = (PW - 2 * M - 5 * 3) / 6;
  tiles.forEach(([l, v, c], i) => {
    const x = M + i * (tw + 3);
    doc.setFillColor(...WARM);
    doc.roundedRect(x, 31, tw, 15, 1.5, 1.5, 'F');
    doc.setFontSize(7.2);
    doc.setTextColor(...MUT);
    doc.text(l.toUpperCase(), x + 3, 36);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(...c);
    doc.text(v, x + 3, 43);
    doc.setFont('helvetica', 'normal');
  });

  heading('By person in charge (jobs of the month)', 54);
  const people = [...liveMonth.reduce((mp, j) => mp.set(j.in_charge, [...(mp.get(j.in_charge) ?? []), j]), new Map<string, FieldJob[]>())].sort((a, b) => a[0].localeCompare(b[0]));
  autoTable(doc, {
    ...tableStyle,
    startY: 56,
    margin: { left: M, right: M, bottom: 16 },
    head: [['Person in charge', 'Jobs', 'Total cost', 'Paid', 'Still to pay', 'EBM received', 'EBM still owed']],
    body: people.length
      ? people.map(([n, js]) => [n, String(js.length), rwf(sum(js, 'cost')), rwf(sum(js, 'paid')), rwf(sum(js.filter((j) => j.status === 'approved'), 'toPay')), rwf(sum(js, 'ebm')), rwf(sum(js.filter((j) => j.status === 'approved'), 'ebmLeft'))])
      : [[{ content: 'No field jobs this month.', colSpan: 7, styles: { textColor: MUT } }]],
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
  });

  let y = lastY() + 8;
  heading('Every job of the month', y);
  const st = (j: FieldJob) => (j.cancelled ? 'Cancelled' : j.status === 'done' ? 'Done' : j.status === 'approved' ? 'Approved' : j.status === 'rejected' ? 'Sent back' : 'Waiting');
  autoTable(doc, {
    ...tableStyle,
    startY: y + 2,
    margin: { left: M, right: M, bottom: 16 },
    head: [['Job no.', 'Date', 'Client · type', 'Person in charge', 'Made by', 'Status', 'Cost', 'Paid', 'To pay', 'EBM missing']],
    body: ofMonth.length
      ? ofMonth.map((j) => {
          const m = fieldMoney(j);
          return [j.job_no, sqmDate(j.start_date), `${j.client} · ${fieldJobLabel(j)}`, j.in_charge, j.created_by_name, st(j), rwf(m.cost), rwf(m.paid), j.cancelled ? '–' : rwf(m.toPay), j.cancelled ? '–' : rwf(m.ebmLeft)];
        })
      : [[{ content: 'No field jobs this month.', colSpan: 10, styles: { textColor: MUT } }]],
    columnStyles: { 0: { fontStyle: 'bold' }, 6: { halign: 'right' }, 7: { halign: 'right' }, 8: { halign: 'right' }, 9: { halign: 'right' } },
    didParseCell: (d) => {
      if (d.section === 'body' && ofMonth.length && ofMonth[d.row.index].cancelled) d.cell.styles.textColor = MUT;
    },
  });

  const lists: [string, FieldJob[], 'toPay' | 'ebmLeft'][] = [
    ['Payment remaining (all approved jobs)', open.filter((j) => fieldMoney(j).toPay > 0), 'toPay'],
    ['EBM remaining (all approved jobs)', open.filter((j) => fieldMoney(j).ebmLeft > 0), 'ebmLeft'],
  ];
  for (const [title, js, k] of lists) {
    y = lastY() + 8;
    if (y > PH - 40) {
      doc.addPage();
      y = 18;
    }
    heading(title, y);
    autoTable(doc, {
      ...tableStyle,
      startY: y + 2,
      margin: { left: M, right: M, bottom: 16 },
      head: [['Job no.', 'Client', 'Person in charge', 'Phone', 'Total cost', 'Paid', k === 'toPay' ? 'Still to pay' : 'EBM still owed']],
      body: js.length
        ? [
            ...js.map((j) => {
              const m = fieldMoney(j);
              return [j.job_no, j.client, j.in_charge, j.in_charge_phone, rwf(m.cost), rwf(m.paid), rwf(m[k])];
            }),
            [{ content: 'Total', colSpan: 6, styles: { fontStyle: 'bold' } }, { content: rwf(sum(js, k)), styles: { fontStyle: 'bold', halign: 'right', textColor: RED } }],
          ]
        : [[{ content: 'Nothing remaining.', colSpan: 7, styles: { textColor: GREEN } }]],
      columnStyles: { 0: { fontStyle: 'bold' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right', fontStyle: 'bold' } },
    });
  }

  footer(madeBy);
  return doc.output('blob');
}

/** Purchase sheet: supplier, items, approval, payments, receiving and EBM. */
export async function buildPurchasePdf(p: Purchase, madeBy: string): Promise<Blob> {
  const { doc, autoTable, M, header, footer, lastY, heading, tableStyle } = await setup('portrait');
  const m = purchaseMoney(p);
  header('Stock purchase', `${p.pr_no} · ${sqmDate(p.created_at.slice(0, 10))}`);
  autoTable(doc, {
    ...tableStyle,
    startY: 32,
    margin: { left: M, right: M },
    body: [
      ['Supplier', `${p.supplier}${p.supplier_phone ? ` · ${p.supplier_phone}` : ''}`],
      ['Asked by', p.created_by_name],
      ['Approval', p.status === 'approved' || p.status === 'received' ? `Approved by ${p.decided_by_name}${p.decided_at ? ` on ${sqmDate(p.decided_at.slice(0, 10))}` : ''}` : p.status === 'rejected' ? 'Sent back' : 'Waiting for approval'],
      ['Received', p.received_at ? `By ${p.received_by_name} on ${sqmDate(p.received_at.slice(0, 10))}` : 'Not yet'],
      ...(p.notes ? [['Notes', p.notes]] : []),
    ],
    columnStyles: { 0: { cellWidth: 34, textColor: MUT }, 1: { fontStyle: 'bold' } },
  });
  let y = lastY() + 8;
  heading('Items', y);
  autoTable(doc, {
    ...tableStyle,
    startY: y + 2,
    margin: { left: M, right: M },
    head: [['#', 'Item', 'GSM', 'Size', 'Qty', 'Received', 'Price', 'Total']],
    body: [
      ...p.lines.map((l, i) => [String(i + 1), l.name, l.gsm || '–', l.size || '–', `${l.qty} ${l.unit}`, l.received == null ? '–' : String(l.received), rwf(l.unit_price), rwf((l.received ?? l.qty) * l.unit_price)]),
      [{ content: 'Total (RWF)', colSpan: 7, styles: { fontStyle: 'bold' } }, { content: rwf(m.cost), styles: { fontStyle: 'bold', halign: 'right' } }],
    ],
    columnStyles: { 0: { cellWidth: 8, textColor: MUT }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' } },
  });
  y = lastY() + 8;
  heading('Payments', y);
  autoTable(doc, {
    ...tableStyle,
    startY: y + 2,
    margin: { left: M, right: M },
    head: [['Date', 'How', 'Reference', 'Paid by', 'Amount']],
    body: [
      ...(p.payments.length ? p.payments.map((x) => [sqmDate(x.date), PAY_METHODS[x.method], x.ref, x.by, rwf(x.amount)]) : [[{ content: 'No payment yet.', colSpan: 5, styles: { textColor: MUT } }]]),
      [{ content: 'Still to pay', colSpan: 4, styles: { fontStyle: 'bold', textColor: m.toPay ? RED : GREEN } }, { content: rwf(m.toPay), styles: { fontStyle: 'bold', halign: 'right', textColor: m.toPay ? RED : GREEN } }],
    ],
    columnStyles: { 4: { halign: 'right' } },
  });
  y = lastY() + 8;
  heading('EBM receipts', y);
  autoTable(doc, {
    ...tableStyle,
    startY: y + 2,
    margin: { left: M, right: M },
    head: [['Date', 'EBM number', 'Added by', 'Amount']],
    body: [
      ...(p.ebms.length ? p.ebms.map((e) => [sqmDate(e.date), e.number, e.by, rwf(e.amount)]) : [[{ content: 'No EBM yet.', colSpan: 4, styles: { textColor: MUT } }]]),
      [{ content: 'EBM still missing', colSpan: 3, styles: { fontStyle: 'bold', textColor: m.ebmLeft ? RED : GREEN } }, { content: rwf(m.ebmLeft), styles: { fontStyle: 'bold', halign: 'right', textColor: m.ebmLeft ? RED : GREEN } }],
    ],
    columnStyles: { 3: { halign: 'right' } },
  });
  footer(madeBy);
  return doc.output('blob');
}

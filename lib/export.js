import ExcelJS from 'exceljs';

const wrapped = { alignment: { wrapText: true, vertical: 'top' } };
const dateStyle = { numFmt: 'dd-mmm-yyyy' };
// Kept as text so Excel doesn't turn the number into 9.88E+09
const textStyle = { numFmt: '@' };

// A real date cell, so it sorts and filters as a date in Excel
const asDate = (iso) => (iso ? new Date(iso + 'T00:00:00Z') : null);

function addSheet(book, name, columns, rows) {
  const sheet = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = columns;
  rows.forEach((row) => sheet.addRow(row));

  const head = sheet.getRow(1);
  head.font = { bold: true };
  head.alignment = { vertical: 'middle' };
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
}

/**
 * Builds the register as an .xlsx file and returns it as a Buffer:
 * one sheet of patients and one sheet with every visit of those patients.
 */
export async function patientsWorkbook(patients, visits) {
  const book = new ExcelJS.Workbook();
  book.creator = 'CarePoint Front Desk';
  book.created = new Date();

  addSheet(book, 'Patients', [
    { header: 'Reg. no.', key: 'id', width: 10 },
    { header: 'Patient', key: 'patientName', width: 28 },
    { header: 'Gender', key: 'gender', width: 10 },
    { header: 'Mobile', key: 'mobile', width: 14, style: textStyle },
    { header: 'Address', key: 'address', width: 40, style: wrapped },
    { header: 'Remarks', key: 'remarks', width: 40, style: wrapped },
    { header: 'First visit', key: 'firstVisit', width: 14, style: dateStyle },
    { header: 'Last visit', key: 'lastVisit', width: 14, style: dateStyle },
    { header: 'Visits', key: 'visitCount', width: 8 },
  ], patients.map((p) => ({ ...p, firstVisit: asDate(p.firstVisit), lastVisit: asDate(p.lastVisit) })));

  addSheet(book, 'Visits', [
    { header: 'Reg. no.', key: 'patientId', width: 10 },
    { header: 'Patient', key: 'patientName', width: 28 },
    { header: 'Visit date', key: 'visitDate', width: 14, style: dateStyle },
    { header: 'Notes', key: 'notes', width: 70, style: wrapped },
    { header: 'Recorded by', key: 'createdBy', width: 16 },
  ], visits.map((v) => ({ ...v, visitDate: asDate(v.visitDate) })));

  return Buffer.from(await book.xlsx.writeBuffer());
}

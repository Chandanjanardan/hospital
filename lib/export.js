import ExcelJS from 'exceljs';

/** Builds the patient register as an .xlsx file and returns it as a Buffer. */
export async function patientsWorkbook(patients) {
  const book = new ExcelJS.Workbook();
  book.creator = 'CarePoint Front Desk';
  book.created = new Date();

  const sheet = book.addWorksheet('Patients', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: 'Reg. no.', key: 'id', width: 10 },
    { header: 'Date', key: 'visitDate', width: 14, style: { numFmt: 'dd-mmm-yyyy' } },
    { header: 'Patient', key: 'patientName', width: 28 },
    { header: 'Gender', key: 'gender', width: 10 },
    // Kept as text so Excel doesn't turn the number into 9.88E+09
    { header: 'Mobile', key: 'mobile', width: 14, style: { numFmt: '@' } },
    { header: 'Address', key: 'address', width: 40, style: { alignment: { wrapText: true, vertical: 'top' } } },
    { header: 'Remarks', key: 'remarks', width: 40, style: { alignment: { wrapText: true, vertical: 'top' } } },
  ];

  patients.forEach((p) => {
    sheet.addRow({
      ...p,
      // A real date cell, so it sorts and filters as a date in Excel
      visitDate: new Date(p.visitDate + 'T00:00:00Z'),
    });
  });

  const head = sheet.getRow(1);
  head.font = { bold: true };
  head.alignment = { vertical: 'middle' };
  sheet.autoFilter = { from: 'A1', to: 'G1' };

  return Buffer.from(await book.xlsx.writeBuffer());
}

import ExcelJS from 'exceljs';
import { generateStudentLoginId, generateTGLoginId, generateTemporaryPassword } from '../utils/idGenerator';

export interface ImportedStudentRow {
  rowNumber: number;
  fullName: string;
  branch: string;
  batchName: string;
  loginId: string;
  temporaryPassword: string;
  isValid: boolean;
  errors: string[];
}

export interface ImportedTGRow {
  rowNumber: number;
  fullName: string;
  loginId: string;
  temporaryPassword: string;
  isValid: boolean;
  errors: string[];
}

export const excelService = {
  /**
   * Parses an Excel buffer for student import
   */
  async parseStudentExcel(
    fileBuffer: ArrayBuffer,
    selectedBatchName: string,
    existingLoginIds: Set<string>
  ): Promise<ImportedStudentRow[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(fileBuffer);
    const worksheet = workbook.worksheets[0];
    
    if (!worksheet) {
      throw new Error('Excel file must contain at least one worksheet');
    }

    const results: ImportedStudentRow[] = [];
    const usedInBatch = new Set<string>(existingLoginIds);

    // Identify header row
    let nameColIndex = 1;
    let branchColIndex = 2;

    const firstRow = worksheet.getRow(1);
    firstRow.eachCell((cell, colNumber) => {
      const header = cell.text.toLowerCase().trim();
      if (header.includes('name')) nameColIndex = colNumber;
      if (header.includes('branch') || header.includes('dept')) branchColIndex = colNumber;
    });

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return; // skip header

      const nameVal = row.getCell(nameColIndex).text?.trim();
      const branchVal = row.getCell(branchColIndex).text?.trim();

      if (!nameVal && !branchVal) return; // skip empty rows

      const errors: string[] = [];
      if (!nameVal || nameVal.length < 2) {
        errors.push('Student name is required (min 2 letters)');
      }
      if (!branchVal) {
        errors.push('Branch is required');
      }

      // Generate unique login ID with collision check loop
      let loginId = '';
      if (nameVal) {
        let attempts = 0;
        do {
          loginId = generateStudentLoginId(nameVal);
          attempts++;
        } while (usedInBatch.has(loginId) && attempts < 100);

        if (usedInBatch.has(loginId)) {
          errors.push('Suffix exhaustion error: duplicate login ID generated');
        } else {
          usedInBatch.add(loginId);
        }
      }

      const temporaryPassword = generateTemporaryPassword();

      results.push({
        rowNumber,
        fullName: nameVal || 'Unknown',
        branch: branchVal || 'General',
        batchName: selectedBatchName,
        loginId,
        temporaryPassword,
        isValid: errors.length === 0,
        errors,
      });
    });

    return results;
  },

  /**
   * Parses an Excel buffer for Teacher Guardian import
   */
  async parseTGExcel(
    fileBuffer: ArrayBuffer,
    existingLoginIds: Set<string>
  ): Promise<ImportedTGRow[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(fileBuffer);
    const worksheet = workbook.worksheets[0];

    if (!worksheet) {
      throw new Error('Excel file must contain at least one worksheet');
    }

    const results: ImportedTGRow[] = [];
    const usedInBatch = new Set<string>(existingLoginIds);
    let nameColIndex = 1;

    const firstRow = worksheet.getRow(1);
    firstRow.eachCell((cell, colNumber) => {
      const header = cell.text.toLowerCase().trim();
      if (header.includes('name')) nameColIndex = colNumber;
    });

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return; // skip header

      const nameVal = row.getCell(nameColIndex).text?.trim();
      if (!nameVal) return;

      const errors: string[] = [];
      if (nameVal.length < 2) {
        errors.push('TG name is required (min 2 letters)');
      }

      let loginId = '';
      let attempts = 0;
      do {
        loginId = generateTGLoginId(nameVal);
        attempts++;
      } while (usedInBatch.has(loginId) && attempts < 100);

      if (usedInBatch.has(loginId)) {
        errors.push('Suffix exhaustion error: duplicate login ID generated');
      } else {
        usedInBatch.add(loginId);
      }

      const temporaryPassword = generateTemporaryPassword();

      results.push({
        rowNumber,
        fullName: nameVal,
        loginId,
        temporaryPassword,
        isValid: errors.length === 0,
        errors,
      });
    });

    return results;
  },

  /**
   * Generates and downloads the credentials export workbook
   */
  async exportCredentialsExcel(
    users: Array<{
      fullName: string;
      loginId: string;
      temporaryPassword: string;
      role: string;
      batchOrScope: string;
    }>,
    filename = 'SISTec_GatePass_Provisioned_Credentials.xlsx'
  ): Promise<void> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'SISTec Digital Gate Pass System';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Provisioned Credentials', {
      views: [{ state: 'frozen', ySplit: 2 }]
    });

    // Warning row
    sheet.mergeCells('A1:E1');
    const warningCell = sheet.getCell('A1');
    warningCell.value = 'CONFIDENTIAL: Contains temporary passwords. Distribute securely to users and delete unnecessary copies.';
    warningCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFFE082' }
    };
    warningCell.font = { bold: true, color: { argb: 'FF8D6E63' }, size: 10 };
    warningCell.alignment = { horizontal: 'center', vertical: 'middle' };

    // Columns
    sheet.columns = [
      { header: 'Full Name', key: 'fullName', width: 26 },
      { header: 'Generated Login ID', key: 'loginId', width: 28 },
      { header: 'Temporary Password', key: 'temporaryPassword', width: 22 },
      { header: 'Role', key: 'role', width: 14 },
      { header: 'Academic Batch / Scope', key: 'batchOrScope', width: 26 }
    ];

    // Style header row (Row 2)
    const headerRow = sheet.getRow(2);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF153462' }
    };

    // Add data
    users.forEach(u => {
      sheet.addRow(u);
    });

    // Generate buffer & trigger browser download
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  }
};

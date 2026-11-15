/**
 * Excel parsing uses SheetJS (xlsx) for reading — universally reliable in browsers.
 * ExcelJS is kept ONLY for the credential export (write-only) function.
 */
import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import {
  generateStudentLoginId,
  generateTGLoginId,
  generateTemporaryPassword,
} from '../utils/idGenerator';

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

export interface ParseSummary {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicatesSkipped: number;
  detectedNameCol: string;
  detectedBranchCol?: string;
}

// ─── Header normalisation helpers ───────────────────────────────────────────

const STUDENT_NAME_HEADERS = [
  'student name', 'studentname', 'name', 'full name', 'fullname',
  'student', 'sname', 's name',
];

const BRANCH_HEADERS = [
  'branch', 'department', 'dept', 'course', 'programme', 'program',
];

const TG_NAME_HEADERS = [
  'tg name', 'tgname', 'name', 'full name', 'fullname',
  'teacher', 'teacher guardian', 'guardian', 'faculty name', 'faculty',
];

function normalize(s: unknown): string {
  return String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function findColIndex(headers: string[], candidates: string[]): number {
  return headers.findIndex((h) => candidates.includes(normalize(h)));
}

/** Read a SheetJS worksheet into an array-of-arrays (AOA). */
function readWorksheet(fileBuffer: ArrayBuffer): string[][] {
  const uint8 = new Uint8Array(fileBuffer);
  const workbook = XLSX.read(uint8, { type: 'array', cellText: true, raw: false });

  if (!workbook.SheetNames.length) {
    throw new Error('The file contains no worksheets. Please upload a valid Excel or CSV file.');
  }

  const wsName = workbook.SheetNames[0];
  const ws = workbook.Sheets[wsName];

  if (!ws || !ws['!ref']) {
    throw new Error('The first worksheet appears to be empty. Please add student data before importing.');
  }

  // Convert to array-of-arrays; defval='' avoids undefined cells
  const aoa: unknown[][] = XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: false,
  });

  return aoa.map((row) => row.map((cell) => String(cell ?? '').trim()));
}

// ─── Student Import ──────────────────────────────────────────────────────────

export const excelService = {
  async parseStudentExcel(
    fileBuffer: ArrayBuffer,
    selectedBatchName: string,
    existingLoginIds: Set<string>
  ): Promise<{ rows: ImportedStudentRow[]; summary: ParseSummary }> {
    const aoa = readWorksheet(fileBuffer);

    if (aoa.length < 2) {
      throw new Error('The file has only a header row with no student data. Please add rows.');
    }

    const headerRow = aoa[0];

    // Detect required columns
    const nameColIdx = findColIndex(headerRow, STUDENT_NAME_HEADERS);
    const branchColIdx = findColIndex(headerRow, BRANCH_HEADERS);

    if (nameColIdx === -1) {
      throw new Error(
        `Missing required column: "Student Name". ` +
        `Detected headers: [${headerRow.filter(Boolean).join(', ')}]. ` +
        `Accepted variations: ${STUDENT_NAME_HEADERS.slice(0, 5).join(', ')}.`
      );
    }

    if (branchColIdx === -1) {
      throw new Error(
        `Missing required column: "Branch". ` +
        `Detected headers: [${headerRow.filter(Boolean).join(', ')}]. ` +
        `Accepted variations: ${BRANCH_HEADERS.slice(0, 4).join(', ')}.`
      );
    }

    const usedInSession = new Set<string>(existingLoginIds);
    const rows: ImportedStudentRow[] = [];
    let totalRows = 0;
    let duplicatesSkipped = 0;

    for (let i = 1; i < aoa.length; i++) {
      const row = aoa[i];
      const rawName = row[nameColIdx] ?? '';
      const rawBranch = row[branchColIdx] ?? '';

      // Skip completely blank rows
      if (!rawName && !rawBranch) continue;
      totalRows++;

      const fullName = rawName.trim();
      const branch = rawBranch.trim();
      const errors: string[] = [];

      if (!fullName || fullName.length < 2) {
        errors.push('Student name is required (minimum 2 characters).');
      }
      if (!branch) {
        errors.push('Branch / Department is required.');
      }

      let loginId = '';
      if (fullName && fullName.length >= 2) {
        let attempts = 0;
        do {
          loginId = generateStudentLoginId(fullName);
          attempts++;
        } while (usedInSession.has(loginId) && attempts < 200);

        if (usedInSession.has(loginId)) {
          errors.push('Could not generate a unique login ID after 200 attempts — suffix space exhausted.');
          duplicatesSkipped++;
        } else {
          usedInSession.add(loginId);
        }
      }

      const temporaryPassword = generateTemporaryPassword();

      rows.push({
        rowNumber: i + 1,
        fullName: fullName || '(missing)',
        branch: branch || '(missing)',
        batchName: selectedBatchName,
        loginId,
        temporaryPassword,
        isValid: errors.length === 0,
        errors,
      });
    }

    const validRows = rows.filter((r) => r.isValid).length;
    const invalidRows = rows.filter((r) => !r.isValid).length;

    return {
      rows,
      summary: {
        totalRows,
        validRows,
        invalidRows,
        duplicatesSkipped,
        detectedNameCol: headerRow[nameColIdx],
        detectedBranchCol: headerRow[branchColIdx],
      },
    };
  },

  // ─── TG Import ─────────────────────────────────────────────────────────────

  async parseTGExcel(
    fileBuffer: ArrayBuffer,
    existingLoginIds: Set<string>
  ): Promise<{ rows: ImportedTGRow[]; summary: ParseSummary }> {
    const aoa = readWorksheet(fileBuffer);

    if (aoa.length < 2) {
      throw new Error('The file has only a header row with no TG data. Please add rows.');
    }

    const headerRow = aoa[0];
    const nameColIdx = findColIndex(headerRow, TG_NAME_HEADERS);

    if (nameColIdx === -1) {
      throw new Error(
        `Missing required column: "TG Name" or "Name". ` +
        `Detected headers: [${headerRow.filter(Boolean).join(', ')}]. ` +
        `Accepted variations: ${TG_NAME_HEADERS.slice(0, 5).join(', ')}.`
      );
    }

    const usedInSession = new Set<string>(existingLoginIds);
    const rows: ImportedTGRow[] = [];
    let totalRows = 0;
    let duplicatesSkipped = 0;

    for (let i = 1; i < aoa.length; i++) {
      const row = aoa[i];
      const rawName = row[nameColIdx] ?? '';
      if (!rawName.trim()) continue;
      totalRows++;

      const fullName = rawName.trim();
      const errors: string[] = [];

      if (fullName.length < 2) {
        errors.push('TG name is required (minimum 2 characters).');
      }

      let loginId = '';
      if (fullName.length >= 2) {
        let attempts = 0;
        do {
          loginId = generateTGLoginId(fullName);
          attempts++;
        } while (usedInSession.has(loginId) && attempts < 200);

        if (usedInSession.has(loginId)) {
          errors.push('Could not generate a unique login ID after 200 attempts.');
          duplicatesSkipped++;
        } else {
          usedInSession.add(loginId);
        }
      }

      const temporaryPassword = generateTemporaryPassword();

      rows.push({
        rowNumber: i + 1,
        fullName,
        loginId,
        temporaryPassword,
        isValid: errors.length === 0,
        errors,
      });
    }

    const validRows = rows.filter((r) => r.isValid).length;
    const invalidRows = rows.filter((r) => !r.isValid).length;

    return {
      rows,
      summary: {
        totalRows,
        validRows,
        invalidRows,
        duplicatesSkipped,
        detectedNameCol: headerRow[nameColIdx],
      },
    };
  },

  // ─── Credential Export (ExcelJS for writing) ────────────────────────────────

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
      views: [{ state: 'frozen', ySplit: 2 }],
    });

    // Warning row
    sheet.mergeCells('A1:E1');
    const warningCell = sheet.getCell('A1');
    warningCell.value =
      'CONFIDENTIAL: Contains temporary passwords. Distribute securely to users and delete unnecessary copies.';
    warningCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFFE082' },
    };
    warningCell.font = { bold: true, color: { argb: 'FF8D6E63' }, size: 10 };
    warningCell.alignment = { horizontal: 'center', vertical: 'middle' };

    sheet.columns = [
      { header: 'Full Name',              key: 'fullName',          width: 26 },
      { header: 'Generated Login ID',     key: 'loginId',           width: 28 },
      { header: 'Temporary Password',     key: 'temporaryPassword', width: 22 },
      { header: 'Role',                   key: 'role',              width: 14 },
      { header: 'Academic Batch / Scope', key: 'batchOrScope',      width: 26 },
    ];

    const headerRow = sheet.getRow(2);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF153462' },
    };

    users.forEach((u) => {
      sheet.addRow(u);
    });

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  },
};

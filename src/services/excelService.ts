/**
 * Excel parsing uses SheetJS (xlsx) for reading — universally reliable in browsers.
 * ExcelJS is used ONLY for writing the provisioned credentials spreadsheet.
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
  isDuplicate?: boolean;
  errors: string[];
}

export interface ImportedTGRow {
  rowNumber: number;
  fullName: string;
  loginId: string;
  temporaryPassword: string;
  isValid: boolean;
  isDuplicate?: boolean;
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

const STUDENT_NAME_HEADERS = [
  'student name', 'studentname', 'name', 'full name', 'fullname',
  'student', 'sname', 's name',
];

const BRANCH_HEADERS = [
  'branch', 'department', 'department name', 'dept', 'course', 'programme', 'program',
];

const TG_NAME_HEADERS = [
  'tg name', 'tgname', 'name', 'full name', 'fullname',
  'teacher', 'teacher guardian', 'guardian', 'faculty name', 'faculty',
];

function normalize(s: unknown): string {
  return String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function normalizeIdentityKey(name: string, scope = ''): string {
  const cleanName = name.trim().toLowerCase().replace(/\s+/g, ' ');
  const cleanScope = scope.trim().toLowerCase().replace(/\s+/g, ' ');
  return cleanScope ? `${cleanName}|${cleanScope}` : cleanName;
}

function findColIndex(headers: string[], candidates: string[]): number {
  return headers.findIndex((h) => candidates.includes(normalize(h)));
}

function readWorksheet(fileBuffer: ArrayBuffer): string[][] {
  const uint8 = new Uint8Array(fileBuffer);
  const workbook = XLSX.read(uint8, { type: 'array', cellText: true, raw: false });

  if (!workbook.SheetNames.length) {
    throw new Error('The file contains no worksheets. Please upload a valid Excel or CSV file.');
  }

  const wsName = workbook.SheetNames[0];
  const ws = workbook.Sheets[wsName];

  if (!ws || !ws['!ref']) {
    throw new Error('The first worksheet appears to be empty. Please add data before importing.');
  }

  const aoa: unknown[][] = XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: false,
  });

  return aoa.map((row) => row.map((cell) => String(cell ?? '').trim()));
}

export const excelService = {
  async parseStudentExcel(
    fileBuffer: ArrayBuffer,
    selectedBatchName: string,
    existingLoginIds: Set<string>,
    existingStudentKeys: Set<string> = new Set()
  ): Promise<{ rows: ImportedStudentRow[]; summary: ParseSummary }> {
    const aoa = readWorksheet(fileBuffer);

    if (aoa.length < 2) {
      throw new Error('The file has only a header row with no student data. Please add rows.');
    }

    const headerRow = aoa[0];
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

    const usedIds = new Set<string>(existingLoginIds);
    const seenStudents = new Set<string>(existingStudentKeys);
    const rows: ImportedStudentRow[] = [];
    let totalRows = 0;
    let duplicatesSkipped = 0;

    for (let i = 1; i < aoa.length; i++) {
      const row = aoa[i];
      const rawName = row[nameColIdx] ?? '';
      const rawBranch = row[branchColIdx] ?? '';

      if (!rawName && !rawBranch) continue;
      totalRows++;

      const fullName = rawName.trim();
      const branch = rawBranch.trim();
      const errors: string[] = [];
      let isDuplicate = false;

      if (!fullName || fullName.length < 2) {
        errors.push('Student name is required (minimum 2 characters).');
      } else if (fullName.length > 100) {
        errors.push('Student name cannot exceed 100 characters.');
      }
      if (!branch || branch.length < 2) {
        errors.push('Branch / Department is required.');
      } else if (branch.length > 100) {
        errors.push('Branch cannot exceed 100 characters.');
      }

      const identityKey = normalizeIdentityKey(fullName, `${branch}|${selectedBatchName}`);
      if (fullName.length >= 2 && branch.length >= 2) {
        if (seenStudents.has(identityKey)) {
          isDuplicate = true;
          duplicatesSkipped++;
          errors.push('Duplicate student record (already in sheet or already provisioned in this batch).');
        } else {
          seenStudents.add(identityKey);
        }
      }

      let loginId = '';
      if (fullName.length >= 2 && errors.length === 0) {
        let attempts = 0;
        do {
          loginId = generateStudentLoginId(fullName);
          attempts++;
        } while (usedIds.has(loginId) && attempts < 200);

        if (usedIds.has(loginId)) {
          errors.push('Could not generate a unique institutional login ID.');
        } else {
          usedIds.add(loginId);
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
        isDuplicate,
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

  async parseTGExcel(
    fileBuffer: ArrayBuffer,
    existingLoginIds: Set<string>,
    existingTgNames: Set<string> = new Set()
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

    const usedIds = new Set<string>(existingLoginIds);
    const seenTGs = new Set<string>(existingTgNames);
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
      let isDuplicate = false;

      if (fullName.length < 2) {
        errors.push('TG name is required (minimum 2 characters).');
      } else if (fullName.length > 100) {
        errors.push('TG name cannot exceed 100 characters.');
      }

      const key = normalizeIdentityKey(fullName);
      if (fullName.length >= 2) {
        if (seenTGs.has(key)) {
          isDuplicate = true;
          duplicatesSkipped++;
          errors.push('Duplicate Teacher Guardian (already in sheet or already provisioned).');
        } else {
          seenTGs.add(key);
        }
      }

      let loginId = '';
      if (fullName.length >= 2 && errors.length === 0) {
        let attempts = 0;
        do {
          loginId = generateTGLoginId(fullName);
          attempts++;
        } while (usedIds.has(loginId) && attempts < 200);

        if (usedIds.has(loginId)) {
          errors.push('Could not generate a unique institutional login ID.');
        } else {
          usedIds.add(loginId);
        }
      }

      const temporaryPassword = generateTemporaryPassword();

      rows.push({
        rowNumber: i + 1,
        fullName,
        loginId,
        temporaryPassword,
        isValid: errors.length === 0,
        isDuplicate,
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

  async exportCredentialsExcel(
    users: Array<{
      fullName: string;
      loginId: string;
      temporaryPassword: string;
      role: 'Student' | 'Teacher Guardian' | string;
      branch?: string;
      batchName?: string;
      branchOrScope: string;
    }>,
    targetRole: 'STUDENT' | 'TG' = 'STUDENT',
    filename?: string
  ): Promise<void> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'SISTec Digital Gate Pass System';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Provisioned Credentials', {
      views: [{ state: 'frozen', ySplit: 2 }],
    });

    if (targetRole === 'STUDENT') {
      sheet.mergeCells('A1:E1');
      const warningCell = sheet.getCell('A1');
      warningCell.value =
        'CONFIDENTIAL: Initial passwords are not stored in the system database. Students must change password on first login.';
      warningCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFE082' },
      };
      warningCell.font = { bold: true, color: { argb: 'FF8D6E63' }, size: 10 };
      warningCell.alignment = { horizontal: 'center', vertical: 'middle' };

      sheet.columns = [
        { header: 'Student Name', key: 'fullName', width: 26 },
        { header: 'Branch', key: 'branch', width: 24 },
        { header: 'Batch Number', key: 'batchName', width: 16 },
        { header: 'Institutional Login ID', key: 'loginId', width: 30 },
        { header: 'Initial Password', key: 'temporaryPassword', width: 22 },
      ];

      users.forEach((u) => {
        sheet.addRow({
          fullName: u.fullName,
          branch: u.branch || u.branchOrScope,
          batchName: u.batchName || 'General',
          loginId: u.loginId,
          temporaryPassword: u.temporaryPassword,
        });
      });
    } else {
      sheet.mergeCells('A1:C1');
      const warningCell = sheet.getCell('A1');
      warningCell.value =
        'CONFIDENTIAL: Initial passwords are not stored in the system database. TGs must change password on first login.';
      warningCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFE082' },
      };
      warningCell.font = { bold: true, color: { argb: 'FF8D6E63' }, size: 10 };
      warningCell.alignment = { horizontal: 'center', vertical: 'middle' };

      sheet.columns = [
        { header: 'TG Name', key: 'fullName', width: 28 },
        { header: 'Institutional Login ID', key: 'loginId', width: 30 },
        { header: 'Initial Password', key: 'temporaryPassword', width: 22 },
      ];

      users.forEach((u) => {
        sheet.addRow({
          fullName: u.fullName,
          loginId: u.loginId,
          temporaryPassword: u.temporaryPassword,
        });
      });
    }

    const headerRow = sheet.getRow(2);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF153462' },
    };

    const resolvedName =
      filename ||
      (targetRole === 'STUDENT'
        ? 'SISTec_Student_Provisioned_Credentials.xlsx'
        : 'SISTec_TG_Provisioned_Credentials.xlsx');

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = resolvedName;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  },
};

import React, { useState } from 'react';
import { 
  X, 
  Upload, 
  FileSpreadsheet, 
  CheckCircle2, 
  AlertTriangle, 
  Download, 
  ShieldAlert,
  Users,
  GraduationCap
} from 'lucide-react';
import { AcademicBatch } from '../../types';
import { excelService, ImportedStudentRow, ImportedTGRow } from '../../services/excelService';
import { authService } from '../../services/authService';

interface ExcelImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  batches: AcademicBatch[];
  onImportComplete: () => void;
}

export const ExcelImportModal: React.FC<ExcelImportModalProps> = ({
  isOpen,
  onClose,
  batches,
  onImportComplete,
}) => {
  const [activeTab, setActiveTab] = useState<'STUDENT' | 'TG'>('STUDENT');
  const [selectedBatchId, setSelectedBatchId] = useState<string>(batches[0]?.id || '');
  const [isProcessing, setIsProcessing] = useState(false);
  
  // Student preview state
  const [studentRows, setStudentRows] = useState<ImportedStudentRow[]>([]);
  // TG preview state
  const [tgRows, setTgRows] = useState<ImportedTGRow[]>([]);
  // Export ready state
  const [provisionedCredentials, setProvisionedCredentials] = useState<Array<{
    fullName: string;
    loginId: string;
    temporaryPassword: string;
    role: string;
    batchOrScope: string;
  }> | null>(null);

  if (!isOpen) return null;

  const selectedBatch = batches.find(b => b.id === selectedBatchId) || batches[0];

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsProcessing(true);
    try {
      const buffer = await file.arrayBuffer();
      const existingUsers = authService.getAllUsers();
      const existingIds = new Set(existingUsers.map(u => u.loginId));

      if (activeTab === 'STUDENT') {
        const rows = await excelService.parseStudentExcel(buffer, selectedBatch?.name || 'General', existingIds);
        setStudentRows(rows);
      } else {
        const rows = await excelService.parseTGExcel(buffer, existingIds);
        setTgRows(rows);
      }
    } catch (err: any) {
      alert(`Error reading Excel file: ${err.message || 'Invalid format'}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleLoadSample = async () => {
    if (activeTab === 'STUDENT') {
      const sampleNames = [
        { name: 'Rohit Verma', branch: 'Computer Science' },
        { name: 'Ananya Sharma', branch: 'Artificial Intelligence' },
        { name: 'Priya Patel', branch: 'Data Science' },
        { name: 'Vikas Mishra', branch: 'Mechanical Engineering' },
      ];

      const rows: ImportedStudentRow[] = sampleNames.map((item, idx) => {
        const loginId = `student+${Math.floor(100 + Math.random() * 900)}@sistec.com`;
        return {
          rowNumber: idx + 2,
          fullName: item.name,
          branch: item.branch,
          batchName: selectedBatch?.name || '2025 – 29',
          loginId,
          temporaryPassword: `Pass@${Math.floor(1000 + Math.random() * 9000)}`,
          isValid: true,
          errors: []
        };
      });
      setStudentRows(rows);
    } else {
      const sampleTGs = ['Prof. Rajesh Sharma', 'Prof. Sunita Rao', 'Prof. Amit Saxena'];
      const rows: ImportedTGRow[] = sampleTGs.map((name, idx) => {
        const loginId = `tg+${Math.floor(100 + Math.random() * 900)}@tg.com`;
        return {
          rowNumber: idx + 2,
          fullName: name,
          loginId,
          temporaryPassword: `TgPass@${Math.floor(1000 + Math.random() * 9000)}`,
          isValid: true,
          errors: []
        };
      });
      setTgRows(rows);
    }
  };

  const handleConfirmImport = () => {
    const credentialsToExport: Array<{
      fullName: string;
      loginId: string;
      temporaryPassword: string;
      role: string;
      batchOrScope: string;
    }> = [];

    if (activeTab === 'STUDENT') {
      const validRows = studentRows.filter(r => r.isValid);
      validRows.forEach(r => {
        const uid = `std_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        authService.provisionUser({
          uid,
          loginId: r.loginId,
          displayName: r.fullName,
          role: 'STUDENT',
          accountStatus: 'ACTIVE',
          profileCompleted: false,
          mustChangePassword: true,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }, {
          branch: r.branch,
          batchId: selectedBatch?.id,
          batchName: selectedBatch?.name,
        });

        credentialsToExport.push({
          fullName: r.fullName,
          loginId: r.loginId,
          temporaryPassword: r.temporaryPassword,
          role: 'Student',
          batchOrScope: r.batchName
        });
      });
    } else {
      const validRows = tgRows.filter(r => r.isValid);
      validRows.forEach(r => {
        const uid = `tg_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        authService.provisionUser({
          uid,
          loginId: r.loginId,
          displayName: r.fullName,
          role: 'TG',
          accountStatus: 'ACTIVE',
          profileCompleted: false,
          mustChangePassword: true,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }, undefined, {
          assignedBatchIds: [selectedBatch?.id || 'batch_2025_29']
        });

        credentialsToExport.push({
          fullName: r.fullName,
          loginId: r.loginId,
          temporaryPassword: r.temporaryPassword,
          role: 'Teacher Guardian',
          batchOrScope: selectedBatch?.name || 'All Batches'
        });
      });
    }

    setProvisionedCredentials(credentialsToExport);
    onImportComplete();
  };

  const handleDownloadCredentials = async () => {
    if (provisionedCredentials) {
      await excelService.exportCredentialsExcel(provisionedCredentials);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl my-6 flex flex-col">
        {/* Header */}
        <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <FileSpreadsheet className="w-6 h-6 text-yellow-400" />
            <div>
              <h3 className="font-bold text-lg leading-tight">Batch Account Provisioning</h3>
              <p className="text-xs text-slate-300">Import Student & TG rosters via Excel</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Selection */}
        <div className="flex border-b border-slate-200 bg-slate-50 px-6 pt-3">
          <button
            onClick={() => { setActiveTab('STUDENT'); setProvisionedCredentials(null); }}
            className={`pb-3 px-4 text-xs font-bold border-b-2 transition-all flex items-center gap-2 ${
              activeTab === 'STUDENT'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <GraduationCap className="w-4 h-4" />
            <span>Student Roster Import</span>
          </button>
          <button
            onClick={() => { setActiveTab('TG'); setProvisionedCredentials(null); }}
            className={`pb-3 px-4 text-xs font-bold border-b-2 transition-all flex items-center gap-2 ${
              activeTab === 'TG'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Teacher Guardian Import</span>
          </button>
        </div>

        <div className="p-6 space-y-5 flex-1 overflow-y-auto max-h-[70vh]">
          {/* Success / Credential Export View */}
          {provisionedCredentials ? (
            <div className="p-6 bg-emerald-50 rounded-2xl border border-emerald-200 text-center space-y-4">
              <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
              <div>
                <h4 className="text-lg font-bold text-emerald-900">Successfully Provisioned {provisionedCredentials.length} Accounts!</h4>
                <p className="text-xs text-emerald-700 mt-1">
                  Unique institutional login IDs and cryptographically random temporary passwords have been generated.
                </p>
              </div>

              {/* Confidentiality Warning Banner */}
              <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-left text-xs text-amber-900 flex items-start gap-2.5">
                <ShieldAlert className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                <div>
                  <strong className="font-semibold block">Confidentiality Warning:</strong>
                  Plaintext temporary passwords are NOT stored in Firestore or logs. Download this credential file now and distribute it securely to users.
                </div>
              </div>

              <div className="flex justify-center gap-3 pt-2">
                <button
                  onClick={handleDownloadCredentials}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md transition-all"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Credentials Spreadsheet (.xlsx)</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Batch Selector (For Student Import) */}
              {activeTab === 'STUDENT' && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Target Academic Batch <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={selectedBatchId}
                    onChange={(e) => setSelectedBatchId(e.target.value)}
                    className="w-full text-xs p-2.5 border border-slate-300 rounded-xl bg-white font-medium focus:ring-2 focus:ring-blue-500 outline-none"
                  >
                    {batches.map(b => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.academicYear}) — {b.status}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Upload Dropzone */}
              <div className="border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-2xl p-6 text-center transition-all bg-slate-50/50">
                <Upload className="w-8 h-8 text-blue-600 mx-auto mb-2" />
                <p className="text-xs font-bold text-slate-800">
                  Select Excel file (.xlsx) with {activeTab === 'STUDENT' ? 'Student Name & Branch' : 'TG Name'}
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">Columns: {activeTab === 'STUDENT' ? 'Name, Branch' : 'Name'}</p>

                <div className="mt-4 flex items-center justify-center gap-3">
                  <label className="cursor-pointer px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm transition-all">
                    <span>Browse File</span>
                    <input
                      type="file"
                      accept=".xlsx, .xls"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                  </label>

                  <button
                    type="button"
                    onClick={handleLoadSample}
                    className="px-3.5 py-2 border border-slate-300 hover:bg-white text-slate-700 rounded-xl text-xs font-semibold"
                  >
                    Load Sample Roster
                  </button>
                </div>
              </div>

              {/* Rows Preview Table */}
              {activeTab === 'STUDENT' && studentRows.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                    <span>Parsed Students Preview ({studentRows.length} rows)</span>
                    <span className="text-emerald-600">{studentRows.filter(r => r.isValid).length} Valid</span>
                  </div>

                  <div className="border border-slate-200 rounded-xl overflow-hidden max-h-48 overflow-y-auto text-xs">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 text-slate-600 font-bold border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="p-2">Name</th>
                          <th className="p-2">Branch</th>
                          <th className="p-2">Generated Login ID</th>
                          <th className="p-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {studentRows.map((r, i) => (
                          <tr key={i} className="hover:bg-slate-50">
                            <td className="p-2 font-medium">{r.fullName}</td>
                            <td className="p-2 text-slate-600">{r.branch}</td>
                            <td className="p-2 font-mono text-blue-700">{r.loginId}</td>
                            <td className="p-2">
                              {r.isValid ? (
                                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full font-bold">
                                  <CheckCircle2 className="w-3 h-3" /> Ready
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[10px] text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full font-bold">
                                  <AlertTriangle className="w-3 h-3" /> Error
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* TG Preview Table */}
              {activeTab === 'TG' && tgRows.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                    <span>Parsed Teacher Guardians ({tgRows.length} rows)</span>
                    <span className="text-emerald-600">{tgRows.filter(r => r.isValid).length} Valid</span>
                  </div>

                  <div className="border border-slate-200 rounded-xl overflow-hidden max-h-48 overflow-y-auto text-xs">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 text-slate-600 font-bold border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="p-2">TG Name</th>
                          <th className="p-2">Generated Login ID</th>
                          <th className="p-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {tgRows.map((r, i) => (
                          <tr key={i} className="hover:bg-slate-50">
                            <td className="p-2 font-medium">{r.fullName}</td>
                            <td className="p-2 font-mono text-blue-700">{r.loginId}</td>
                            <td className="p-2">
                              <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full font-bold">
                                <CheckCircle2 className="w-3 h-3" /> Ready
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {!provisionedCredentials && (
          <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end gap-3">
            <button
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              disabled={
                isProcessing || 
                (activeTab === 'STUDENT' ? studentRows.length === 0 : tgRows.length === 0)
              }
              onClick={handleConfirmImport}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md transition-all disabled:opacity-50"
            >
              Confirm & Provision Accounts
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  Download,
  ShieldAlert,
  Users,
  GraduationCap,
  Info,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { AcademicBatch, UserAccount } from '../../types';
import {
  excelService,
  ImportedStudentRow,
  ImportedTGRow,
  ParseSummary,
} from '../../services/excelService';
import {
  authService,
  ProvisionedCredentialRecord,
  FailedProvisionRecord,
  ProvisionProgress,
} from '../../services/authService';
import {
  generateStudentLoginId,
  generateTGLoginId,
  generateTemporaryPassword,
} from '../../utils/idGenerator';
import {
  loadProvisioningJob,
  clearProvisioningJob,
  ProvisioningBufferJob,
} from '../../utils/provisioningBufferStorage';
import { formatUserErrorMessage } from '../../utils/errorMessage';

interface ExcelImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  batches: AcademicBatch[];
  existingUsers: UserAccount[];
  hodUid: string;
  hodName: string;
  onImportComplete?: () => void;
  lockedRole?: 'STUDENT' | 'TG';
  initialBatchId?: string;
}

export const ExcelImportModal: React.FC<ExcelImportModalProps> = ({
  isOpen,
  onClose,
  batches,
  existingUsers,
  hodUid,
  hodName,
  onImportComplete,
  lockedRole,
  initialBatchId,
}) => {
  const [activeTab, setActiveTab] = useState<'STUDENT' | 'TG'>(lockedRole || 'STUDENT');
  const [selectedBatchId, setSelectedBatchId] = useState<string>(
    initialBatchId || batches[0]?.id || ''
  );
  const [isProcessing, setIsProcessing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  const [studentRows, setStudentRows] = useState<ImportedStudentRow[]>([]);
  const [studentSummary, setStudentSummary] = useState<ParseSummary | null>(null);

  const [tgRows, setTgRows] = useState<ImportedTGRow[]>([]);
  const [tgSummary, setTgSummary] = useState<ParseSummary | null>(null);

  const [provisionedCredentials, setProvisionedCredentials] = useState<
    ProvisionedCredentialRecord[] | null
  >(null);
  const [failedRecords, setFailedRecords] = useState<FailedProvisionRecord[]>([]);
  const [provisionProgress, setProvisionProgress] = useState<ProvisionProgress | null>(null);
  const [savedBufferJob, setSavedBufferJob] = useState<ProvisioningBufferJob | null>(null);
  const wasOpenRef = useRef(false);

  const refreshBufferBanner = async (roleToCheck: 'STUDENT' | 'TG') => {
    const job = await loadProvisioningJob(hodUid, roleToCheck);
    if (
      job &&
      ((job.role === 'STUDENT' && job.remainingStudentRows.length > 0) ||
        (job.role === 'TG' && job.remainingTgRows.length > 0) ||
        (!job.exported && job.credentials.length > 0))
    ) {
      setSavedBufferJob(job);
    } else {
      setSavedBufferJob(null);
    }
  };

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      wasOpenRef.current = true;
      const startRole = lockedRole || 'STUDENT';
      setActiveTab(startRole);
      setSelectedBatchId(initialBatchId || batches[0]?.id || '');
      setStudentRows([]);
      setStudentSummary(null);
      setTgRows([]);
      setTgSummary(null);
      setParseError(null);
      setProvisionedCredentials(null);
      setFailedRecords([]);
      setProvisionProgress(null);
      void refreshBufferBanner(startRole);
    } else if (!isOpen) {
      wasOpenRef.current = false;
    }
  }, [isOpen, lockedRole, initialBatchId, batches, hodUid]);

  if (!isOpen) return null;

  const selectedBatch = batches.find((b) => b.id === selectedBatchId) || batches[0];
  const hasStudentData = studentRows.length > 0;
  const hasTgData = tgRows.length > 0;

  const resetTabState = () => {
    setStudentRows([]);
    setStudentSummary(null);
    setTgRows([]);
    setTgSummary(null);
    setParseError(null);
    setProvisionedCredentials(null);
    setFailedRecords([]);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    e.target.value = '';
    setParseError(null);
    setIsProcessing(true);

    try {
      const buffer = await file.arrayBuffer();
      const lookup = await authService.getExistingProvisionedLookup();
      existingUsers.forEach((u) => lookup.loginIds.add(u.loginId.toLowerCase()));

      if (activeTab === 'STUDENT') {
        const { rows, summary } = await excelService.parseStudentExcel(
          buffer,
          selectedBatch?.name || 'General',
          lookup.loginIds,
          lookup.studentKeys
        );
        setStudentRows(rows);
        setStudentSummary(summary);
      } else {
        const { rows, summary } = await excelService.parseTGExcel(
          buffer,
          lookup.loginIds,
          lookup.tgNames
        );
        setTgRows(rows);
        setTgSummary(summary);
      }
    } catch (err: unknown) {
      setParseError(formatUserErrorMessage(err, 'Unknown error while reading file.'));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleLoadSample = () => {
    setParseError(null);
    if (activeTab === 'STUDENT') {
      const samples = [
        { name: 'Rohit Verma', branch: 'Computer Science' },
        { name: 'Ananya Sharma', branch: 'Artificial Intelligence' },
        { name: 'Priya Patel', branch: 'Data Science' },
        { name: 'Vikas Mishra', branch: 'Mechanical Engineering' },
      ];

      const rows: ImportedStudentRow[] = samples.map((item, idx) => ({
        rowNumber: idx + 2,
        fullName: item.name,
        branch: item.branch,
        batchName: selectedBatch?.name || '2025 – 29',
        loginId: generateStudentLoginId(item.name),
        temporaryPassword: generateTemporaryPassword(),
        isValid: true,
        errors: [],
      }));
      setStudentRows(rows);
      setStudentSummary({
        totalRows: rows.length,
        validRows: rows.length,
        invalidRows: 0,
        duplicatesSkipped: 0,
        detectedNameCol: 'Student Name',
        detectedBranchCol: 'Branch',
      });
    } else {
      const samples = ['Prof. Rajesh Sharma', 'Prof. Sunita Rao', 'Prof. Amit Saxena'];
      const rows: ImportedTGRow[] = samples.map((name, idx) => ({
        rowNumber: idx + 2,
        fullName: name,
        loginId: generateTGLoginId(name),
        temporaryPassword: generateTemporaryPassword(),
        isValid: true,
        errors: [],
      }));
      setTgRows(rows);
      setTgSummary({
        totalRows: rows.length,
        validRows: rows.length,
        invalidRows: 0,
        duplicatesSkipped: 0,
        detectedNameCol: 'TG Name',
      });
    }
  };

  const handleConfirmImport = async (resumeJob?: ProvisioningBufferJob) => {
    setParseError(null);
    setIsProcessing(true);
    setProvisionProgress(null);
    try {
      const targetRole = resumeJob ? resumeJob.role : activeTab;
      const targetBatch =
        resumeJob?.batchId
          ? batches.find((b) => b.id === resumeJob.batchId) || selectedBatch
          : selectedBatch;

      const res = await authService.provisionRosterAccounts({
        hodUid,
        hodName,
        role: targetRole,
        studentRows: !resumeJob && targetRole === 'STUDENT' ? studentRows : undefined,
        tgRows: !resumeJob && targetRole === 'TG' ? tgRows : undefined,
        selectedBatch: targetBatch,
        resumeJob,
        onProgress: (p) => setProvisionProgress(p),
      });

      if (res.authDisabledError) {
        setParseError(res.authDisabledError);
        await refreshBufferBanner(targetRole);
        return;
      }

      if (res.partialRateLimitError) {
        setParseError(res.partialRateLimitError);
        await refreshBufferBanner(targetRole);
      } else {
        setSavedBufferJob(null);
      }

      if (res.credentials.length > 0) {
        setProvisionedCredentials(res.credentials);
        setFailedRecords(res.failed);
        onImportComplete?.();
      } else if (!res.partialRateLimitError) {
        setProvisionedCredentials(res.credentials);
        setFailedRecords(res.failed);
      }
    } catch (err: unknown) {
      setParseError(
        formatUserErrorMessage(err, 'Failed to provision institutional accounts.')
      );
      await refreshBufferBanner(resumeJob ? resumeJob.role : activeTab);
    } finally {
      setIsProcessing(false);
      setProvisionProgress(null);
    }
  };

  const handleDownloadCredentials = async () => {
    if (provisionedCredentials && provisionedCredentials.length > 0) {
      try {
        await excelService.exportCredentialsExcel(provisionedCredentials, activeTab);
        const remaining =
          savedBufferJob &&
          ((savedBufferJob.role === 'STUDENT' && savedBufferJob.remainingStudentRows.length > 0) ||
            (savedBufferJob.role === 'TG' && savedBufferJob.remainingTgRows.length > 0));
        if (!remaining) {
          await clearProvisioningJob(hodUid, activeTab);
          setSavedBufferJob(null);
        }
      } catch (err: unknown) {
        setParseError(
          formatUserErrorMessage(err, 'Unable to download credential spreadsheet right now.')
        );
      }
    }
  };

  const handleDownloadBufferedCredentials = async () => {
    if (!savedBufferJob || savedBufferJob.credentials.length === 0) return;
    try {
      await excelService.exportCredentialsExcel(savedBufferJob.credentials, savedBufferJob.role);
      const hasRemaining =
        savedBufferJob.role === 'STUDENT'
          ? savedBufferJob.remainingStudentRows.length > 0
          : savedBufferJob.remainingTgRows.length > 0;
      if (!hasRemaining) {
        await clearProvisioningJob(hodUid, savedBufferJob.role);
        setSavedBufferJob(null);
      }
    } catch (err: unknown) {
      setParseError(
        formatUserErrorMessage(err, 'Unable to download saved credentials right now.')
      );
    }
  };

  const handleDiscardBuffer = async () => {
    const roleToClear = savedBufferJob?.role || activeTab;
    try {
      await clearProvisioningJob(hodUid, roleToClear);
      setSavedBufferJob(null);
    } catch (err: unknown) {
      setParseError(
        formatUserErrorMessage(err, 'Unable to clear saved provisioning buffer.')
      );
    }
  };

  const currentRows = activeTab === 'STUDENT' ? studentRows : tgRows;
  const currentSummary = activeTab === 'STUDENT' ? studentSummary : tgSummary;
  const hasData = activeTab === 'STUDENT' ? hasStudentData : hasTgData;

  const modalTitle =
    lockedRole === 'STUDENT'
      ? 'Import & Provision Students'
      : lockedRole === 'TG'
      ? 'Import & Provision Teacher Guardians'
      : 'Account Provisioning';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl my-6 flex flex-col">
        {/* Header */}
        <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <FileSpreadsheet className="w-6 h-6 text-yellow-400" />
            <div>
              <h3 className="font-bold text-lg leading-tight">{modalTitle}</h3>
              <p className="text-xs text-slate-300">
                Create institutional login accounts via Excel (.xlsx / .csv)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Row (only shown when not locked to a single role) */}
        {!lockedRole && (
          <div className="flex border-b border-slate-200 bg-slate-50 px-6 pt-3">
            {(['STUDENT', 'TG'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  setActiveTab(tab);
                  resetTabState();
                  void refreshBufferBanner(tab);
                }}
                className={`pb-3 px-4 text-xs font-bold border-b-2 transition-all flex items-center gap-2 ${
                  activeTab === tab
                    ? 'border-blue-600 text-blue-600'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                {tab === 'STUDENT' ? (
                  <GraduationCap className="w-4 h-4" />
                ) : (
                  <Users className="w-4 h-4" />
                )}
                <span>
                  {tab === 'STUDENT' ? 'Student Roster Import' : 'Teacher Guardian Import'}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div className="p-6 space-y-5 flex-1 overflow-y-auto max-h-[70vh]">
          {provisionedCredentials ? (
            <div className="p-6 bg-emerald-50 rounded-2xl border border-emerald-200 text-center space-y-4">
              <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
              <div>
                <h4 className="text-lg font-bold text-emerald-900">
                  Provisioned {provisionedCredentials.length} Institutional Account(s)
                </h4>
                <p className="text-xs text-emerald-700 mt-1">
                  {failedRecords.length > 0
                    ? `${failedRecords.length} record(s) failed and were excluded from the credential export.`
                    : 'All valid rows created active institutional login credentials.'}
                </p>
              </div>

              {failedRecords.length > 0 && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-left text-xs text-rose-800 space-y-1 max-h-36 overflow-y-auto">
                  <strong className="font-bold block">Failed Records ({failedRecords.length}):</strong>
                  {failedRecords.map((f) => (
                    <div key={f.rowNumber} className="text-[11px]">
                      Row {f.rowNumber} ({f.fullName} — {f.loginId}): {f.error}
                    </div>
                  ))}
                </div>
              )}

              <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-left text-xs text-amber-900 flex items-start gap-2.5">
                <ShieldAlert className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                <div>
                  <strong className="font-semibold block">Confidentiality Warning:</strong>
                  Initial passwords are not stored in the system database or activity logs. Download this spreadsheet now; users will be required to change their password on first login.
                </div>
              </div>

              {parseError && (
                <div className="flex items-start gap-2.5 bg-amber-50 border border-amber-300 rounded-xl p-3 text-left text-xs text-amber-900">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5 text-amber-600" />
                  <span>{parseError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-3">
                {provisionedCredentials.length > 0 && (
                  <button
                    onClick={handleDownloadCredentials}
                    className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md transition-all"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download Credentials Spreadsheet (.xlsx)</span>
                  </button>
                )}
                {savedBufferJob &&
                  ((savedBufferJob.role === 'STUDENT'
                    ? savedBufferJob.remainingStudentRows.length
                    : savedBufferJob.remainingTgRows.length) > 0) && (
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={() => {
                        setProvisionedCredentials(null);
                        void handleConfirmImport(savedBufferJob);
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md transition-all disabled:opacity-50"
                    >
                      <RotateCcw className="w-4 h-4" />
                      <span>
                        Resume{' '}
                        {savedBufferJob.role === 'STUDENT'
                          ? savedBufferJob.remainingStudentRows.length
                          : savedBufferJob.remainingTgRows.length}{' '}
                        Remaining
                      </span>
                    </button>
                  )}
              </div>
            </div>
          ) : (
            <>
              {savedBufferJob && !isProcessing && (
                <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 text-xs text-amber-950 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <strong className="font-extrabold block text-sm">
                        Saved Browser Provisioning Buffer ({savedBufferJob.credentials.length} /{' '}
                        {savedBufferJob.totalValidRows} Created)
                      </strong>
                      <p className="text-amber-800 mt-0.5">
                        {savedBufferJob.role === 'STUDENT'
                          ? savedBufferJob.remainingStudentRows.length
                          : savedBufferJob.remainingTgRows.length}{' '}
                        remaining row(s) saved locally in IndexedDB
                        {savedBufferJob.batchName ? ` for batch ${savedBufferJob.batchName}` : ''}.
                        Export one combined credential file or resume provisioning without duplicates.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(savedBufferJob.role === 'STUDENT'
                      ? savedBufferJob.remainingStudentRows.length
                      : savedBufferJob.remainingTgRows.length) > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleConfirmImport(savedBufferJob)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>
                          Resume Remaining (
                          {savedBufferJob.role === 'STUDENT'
                            ? savedBufferJob.remainingStudentRows.length
                            : savedBufferJob.remainingTgRows.length}
                          )
                        </span>
                      </button>
                    )}
                    {savedBufferJob.credentials.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleDownloadBufferedCredentials()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>
                          Download Combined Credentials ({savedBufferJob.credentials.length})
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDiscardBuffer()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 border border-amber-400 bg-white hover:bg-amber-100 text-amber-900 rounded-xl font-bold"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Discard Buffer</span>
                    </button>
                  </div>
                </div>
              )}
              {activeTab === 'STUDENT' && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Target Academic Batch <span className="text-rose-500">*</span>
                  </label>
                  {batches.length === 0 ? (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 font-semibold">
                      No academic batches exist yet. Use <strong>Create Batch</strong> in the left sidebar first before importing students.
                    </div>
                  ) : (
                    <select
                      value={selectedBatch?.id || ''}
                      onChange={(e) => setSelectedBatchId(e.target.value)}
                      className="w-full text-xs p-2.5 border border-slate-300 rounded-xl bg-white font-medium focus:ring-2 focus:ring-blue-500 outline-none"
                    >
                      {batches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.academicYear}) — {b.status}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              <div className="flex items-start gap-2 bg-blue-50 border border-blue-200 rounded-xl p-3 text-xs text-blue-800">
                <Info className="w-4 h-4 flex-shrink-0 mt-0.5 text-blue-500" />
                <div>
                  {activeTab === 'STUDENT' ? (
                    <>
                      Required columns: <strong>Student Name</strong> and <strong>Branch</strong>. Unrelated columns are ignored automatically. Generates unique <span className="font-mono">@sistec.com</span> Email/Password accounts.
                    </>
                  ) : (
                    <>
                      Required column: <strong>TG Name</strong>. Unrelated columns are ignored automatically. Generates unique <span className="font-mono">@tg.com</span> Email/Password accounts.
                    </>
                  )}
                </div>
              </div>

              {parseError && (
                <div className="flex items-start gap-3 bg-rose-50 border border-rose-200 rounded-xl p-4 text-rose-800 text-xs">
                  <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5 text-rose-500" />
                  <div>
                    <strong className="block font-bold mb-1">Provisioning Notice</strong>
                    {parseError}
                  </div>
                </div>
              )}

              <div className="border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-2xl p-6 text-center transition-all bg-slate-50/50">
                {isProcessing ? (
                  <div className="flex flex-col items-center gap-3 text-blue-700 max-w-md mx-auto">
                    <svg className="animate-spin w-8 h-8" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                    </svg>
                    <p className="text-xs font-bold">
                      {provisionProgress
                        ? `Created ${provisionProgress.succeeded} / ${provisionProgress.total} account(s) — Chunk ${provisionProgress.currentChunk} of ${provisionProgress.totalChunks} (${provisionProgress.mode === 'SERVER_ADMIN' ? 'Server Batch Mode' : 'Paced Client Mode'})`
                        : 'Creating institutional accounts and directory records…'}
                    </p>
                    {provisionProgress && provisionProgress.total > 0 && (
                      <div className="w-full bg-slate-200 rounded-full h-2.5 overflow-hidden">
                        <div
                          className="bg-blue-600 h-full transition-all duration-300"
                          style={{
                            width: `${Math.min(
                              100,
                              Math.round((provisionProgress.processed / provisionProgress.total) * 100)
                            )}%`,
                          }}
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <Upload className="w-8 h-8 text-blue-600 mx-auto mb-2" />
                    <p className="text-xs font-bold text-slate-800">
                      Select Excel file (.xlsx / .csv) with{' '}
                      {activeTab === 'STUDENT' ? 'Student Name & Branch' : 'TG Name'}
                    </p>
                    <div className="mt-4 flex items-center justify-center gap-3">
                      <label className="cursor-pointer px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm transition-all">
                        Browse File
                        <input
                          type="file"
                          accept=".xlsx,.xls,.csv"
                          onChange={handleFileUpload}
                          className="hidden"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={handleLoadSample}
                        className="px-3.5 py-2 border border-slate-300 hover:bg-white text-slate-700 rounded-xl text-xs font-semibold transition-all"
                      >
                        Load Sample Roster
                      </button>
                    </div>
                  </>
                )}
              </div>

              {currentSummary && hasData && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { label: 'Total Rows', value: currentSummary.totalRows, color: 'text-slate-800' },
                    { label: 'Valid', value: currentSummary.validRows, color: 'text-emerald-700' },
                    { label: 'Invalid', value: currentSummary.invalidRows, color: 'text-rose-700' },
                    { label: 'Duplicates', value: currentSummary.duplicatesSkipped, color: 'text-amber-700' },
                  ].map((item) => (
                    <div key={item.label} className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-center">
                      <p className={`text-xl font-black ${item.color}`}>{item.value}</p>
                      <p className="text-[11px] text-slate-500 font-semibold mt-0.5">{item.label}</p>
                    </div>
                  ))}
                </div>
              )}

              {activeTab === 'STUDENT' && studentRows.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-bold text-slate-700">
                    Preview — {studentRows.length} rows detected
                  </p>
                  <div className="border border-slate-200 rounded-xl overflow-hidden max-h-52 overflow-y-auto text-xs">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 text-slate-600 font-bold border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="p-2">#</th>
                          <th className="p-2">Name</th>
                          <th className="p-2">Branch</th>
                          <th className="p-2">Generated Login ID</th>
                          <th className="p-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {studentRows.map((r, i) => (
                          <tr key={i} className={r.isValid ? 'hover:bg-slate-50' : 'bg-rose-50'}>
                            <td className="p-2 text-slate-400">{r.rowNumber}</td>
                            <td className="p-2 font-medium">{r.fullName}</td>
                            <td className="p-2 text-slate-600">{r.branch}</td>
                            <td className="p-2 font-mono text-blue-700">{r.loginId || '—'}</td>
                            <td className="p-2">
                              {r.isValid ? (
                                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full font-bold">
                                  <CheckCircle2 className="w-3 h-3" /> Ready
                                </span>
                              ) : (
                                <span
                                  className="inline-flex items-center gap-1 text-[10px] text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full font-bold"
                                  title={r.errors.join(' | ')}
                                >
                                  <AlertTriangle className="w-3 h-3" /> {r.isDuplicate ? 'Duplicate' : 'Error'}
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

              {activeTab === 'TG' && tgRows.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-bold text-slate-700">
                    Preview — {tgRows.length} rows detected
                  </p>
                  <div className="border border-slate-200 rounded-xl overflow-hidden max-h-52 overflow-y-auto text-xs">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 text-slate-600 font-bold border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="p-2">#</th>
                          <th className="p-2">TG Name</th>
                          <th className="p-2">Generated Login ID</th>
                          <th className="p-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {tgRows.map((r, i) => (
                          <tr key={i} className={r.isValid ? 'hover:bg-slate-50' : 'bg-rose-50'}>
                            <td className="p-2 text-slate-400">{r.rowNumber}</td>
                            <td className="p-2 font-medium">{r.fullName}</td>
                            <td className="p-2 font-mono text-blue-700">{r.loginId || '—'}</td>
                            <td className="p-2">
                              {r.isValid ? (
                                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full font-bold">
                                  <CheckCircle2 className="w-3 h-3" /> Ready
                                </span>
                              ) : (
                                <span
                                  className="inline-flex items-center gap-1 text-[10px] text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full font-bold"
                                  title={r.errors.join(' | ')}
                                >
                                  <AlertTriangle className="w-3 h-3" /> {r.isDuplicate ? 'Duplicate' : 'Error'}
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
              type="button"
              disabled={
                isProcessing ||
                !hasData ||
                currentRows.filter((r) => r.isValid).length === 0 ||
                (activeTab === 'STUDENT' && !selectedBatch)
              }
              onClick={() => void handleConfirmImport()}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Confirm &amp; Provision{' '}
              {hasData
                ? `${currentRows.filter((r) => r.isValid).length} Account(s)`
                : 'Accounts'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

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
  ArrowLeft,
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
import { batchService } from '../../services/batchService';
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

interface CreateBatchModalProps {
  isOpen: boolean;
  onClose: () => void;
  batches: AcademicBatch[];
  existingUsers?: UserAccount[];
  hodUid: string;
  hodName: string;
  onImportComplete?: () => void;
}

export const CreateBatchModal: React.FC<CreateBatchModalProps> = ({
  isOpen,
  onClose,
  batches,
  existingUsers = [],
  hodUid,
  hodName,
  onImportComplete,
}) => {
  const [selectedChoice, setSelectedChoice] = useState<'STUDENT' | 'TG' | null>(null);
  const [batchNumberInput, setBatchNumberInput] = useState<string>(batches[0]?.name || '2025-29');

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
  const [provisionedRole, setProvisionedRole] = useState<'STUDENT' | 'TG'>('STUDENT');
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
      setSelectedChoice(null);
      setStudentRows([]);
      setStudentSummary(null);
      setTgRows([]);
      setTgSummary(null);
      setParseError(null);
      setProvisionedCredentials(null);
      setFailedRecords([]);
      setSavedBufferJob(null);
      setProvisionProgress(null);
    } else if (!isOpen) {
      wasOpenRef.current = false;
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const resetAll = () => {
    setSelectedChoice(null);
    setStudentRows([]);
    setStudentSummary(null);
    setTgRows([]);
    setTgSummary(null);
    setParseError(null);
    setProvisionedCredentials(null);
    setFailedRecords([]);
  };

  const handleClose = () => {
    resetAll();
    onClose();
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedChoice) return;

    e.target.value = '';
    setParseError(null);

    if (selectedChoice === 'STUDENT' && batchNumberInput.trim().length < 2) {
      setParseError('Enter a valid Batch Number (e.g. 2025-29) before uploading the Excel sheet.');
      return;
    }

    setIsProcessing(true);
    try {
      const buffer = await file.arrayBuffer();
      const lookup = await authService.getExistingProvisionedLookup();
      existingUsers.forEach((u) => lookup.loginIds.add(u.loginId.toLowerCase()));

      if (selectedChoice === 'STUDENT') {
        const { rows, summary } = await excelService.parseStudentExcel(
          buffer,
          batchNumberInput.trim(),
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
      setParseError(formatUserErrorMessage(err, 'Unknown error while reading Excel file.'));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleLoadSample = () => {
    if (!selectedChoice) return;
    setParseError(null);
    if (selectedChoice === 'STUDENT') {
      const targetBatch = batchNumberInput.trim() || '2025-29';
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
        batchName: targetBatch,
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

  const handleConfirmProvision = async (resumeJob?: ProvisioningBufferJob) => {
    const activeRole = resumeJob ? resumeJob.role : selectedChoice;
    if (!activeRole) return;
    setParseError(null);

    if (!resumeJob && activeRole === 'STUDENT' && batchNumberInput.trim().length < 2) {
      setParseError('Enter a valid Batch Number (minimum 2 characters, e.g. 2025-29).');
      return;
    }

    setIsProcessing(true);
    setProvisionProgress(null);
    try {
      let targetBatch: AcademicBatch | undefined = batches[0];
      if (resumeJob?.batchId) {
        targetBatch = batches.find((b) => b.id === resumeJob.batchId) || batches[0];
      } else if (activeRole === 'STUDENT') {
        targetBatch = await batchService.findOrCreateBatchByNumber(
          batchNumberInput.trim(),
          batches,
          hodUid,
          hodName
        );
      }

      const res = await authService.provisionRosterAccounts({
        hodUid,
        hodName,
        role: activeRole,
        studentRows: !resumeJob && activeRole === 'STUDENT' ? studentRows : undefined,
        tgRows: !resumeJob && activeRole === 'TG' ? tgRows : undefined,
        selectedBatch: targetBatch,
        resumeJob,
        onProgress: (p) => setProvisionProgress(p),
      });

      if (res.authDisabledError) {
        setParseError(res.authDisabledError);
        await refreshBufferBanner(activeRole);
        return;
      }

      if (res.partialRateLimitError) {
        setParseError(res.partialRateLimitError);
        await refreshBufferBanner(activeRole);
      } else {
        setSavedBufferJob(null);
      }

      setProvisionedRole(activeRole);
      setProvisionedCredentials(res.credentials);
      setFailedRecords(res.failed);
      if (res.credentials.length > 0) {
        onImportComplete?.();
      }
    } catch (err: unknown) {
      setParseError(
        formatUserErrorMessage(err, 'Failed to provision institutional accounts.')
      );
      await refreshBufferBanner(activeRole);
    } finally {
      setIsProcessing(false);
      setProvisionProgress(null);
    }
  };

  const handleDownloadCredentials = async () => {
    if (provisionedCredentials && provisionedCredentials.length > 0) {
      try {
        await excelService.exportCredentialsExcel(provisionedCredentials, provisionedRole);
        const remaining =
          savedBufferJob &&
          ((savedBufferJob.role === 'STUDENT' && savedBufferJob.remainingStudentRows.length > 0) ||
            (savedBufferJob.role === 'TG' && savedBufferJob.remainingTgRows.length > 0));
        if (!remaining) {
          await clearProvisioningJob(hodUid, provisionedRole);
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
    const roleToClear = savedBufferJob?.role || selectedChoice;
    if (!roleToClear) return;
    try {
      await clearProvisioningJob(hodUid, roleToClear);
      setSavedBufferJob(null);
    } catch (err: unknown) {
      setParseError(
        formatUserErrorMessage(err, 'Unable to clear saved provisioning buffer.')
      );
    }
  };

  const currentRows = selectedChoice === 'STUDENT' ? studentRows : tgRows;
  const currentSummary = selectedChoice === 'STUDENT' ? studentSummary : tgSummary;
  const hasData = currentRows.length > 0;
  const validCount = currentRows.filter((r) => r.isValid).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl border border-slate-200 my-6 flex flex-col">
        {/* Header */}
        <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {selectedChoice && !provisionedCredentials && (
              <button
                type="button"
                onClick={() => {
                  setSelectedChoice(null);
                  setStudentRows([]);
                  setStudentSummary(null);
                  setTgRows([]);
                  setTgSummary(null);
                  setParseError(null);
                }}
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
                title="Back to choice"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <FileSpreadsheet className="w-5 h-5 text-yellow-400 shrink-0" />
            <div>
              <h3 className="font-bold text-base leading-tight">
                {!selectedChoice
                  ? 'Create Batch & Provision Accounts'
                  : selectedChoice === 'STUDENT'
                  ? 'Student Batch Provisioning'
                  : 'Teacher Guardian Provisioning'}
              </h3>
              <p className="text-xs text-slate-300">
                Institutional account generation with mandatory first-login password setup
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 flex-1 overflow-y-auto max-h-[75vh]">
          {provisionedCredentials ? (
            <div className="p-6 bg-emerald-50 rounded-2xl border border-emerald-200 text-center space-y-4">
              <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
              <div>
                <h4 className="text-lg font-bold text-emerald-900 tabular-nums">
                  Provisioned {provisionedCredentials.length} Institutional Account(s)
                </h4>
                <p className="text-xs text-emerald-700 mt-1">
                  {failedRecords.length > 0
                    ? `${failedRecords.length} record(s) failed and were excluded from the credential export.`
                    : 'All valid rows created active institutional login credentials.'}
                </p>
              </div>

              {currentSummary && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-left">
                  <div className="bg-white border border-emerald-200 rounded-xl p-2.5">
                    <div className="text-[11px] text-slate-500">Total Processed</div>
                    <div className="text-base font-bold text-slate-900 tabular-nums">
                      {currentSummary.totalRows}
                    </div>
                  </div>
                  <div className="bg-white border border-emerald-200 rounded-xl p-2.5">
                    <div className="text-[11px] text-slate-500">Created</div>
                    <div className="text-base font-bold text-emerald-700 tabular-nums">
                      {provisionedCredentials.length}
                    </div>
                  </div>
                  <div className="bg-white border border-emerald-200 rounded-xl p-2.5">
                    <div className="text-[11px] text-slate-500">Failed</div>
                    <div className="text-base font-bold text-rose-700 tabular-nums">
                      {failedRecords.length}
                    </div>
                  </div>
                  <div className="bg-white border border-emerald-200 rounded-xl p-2.5">
                    <div className="text-[11px] text-slate-500">Duplicates Skipped</div>
                    <div className="text-base font-bold text-amber-700 tabular-nums">
                      {currentSummary.duplicatesSkipped}
                    </div>
                  </div>
                </div>
              )}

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
                  <strong className="font-semibold block">Controlled Temporary Credential Export:</strong>
                  Initial passwords are not stored in the system database or activity logs. Download the Excel file now; users must change their password on first login.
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
                    type="button"
                    onClick={handleDownloadCredentials}
                    className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md transition-all"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download Credentials (.xlsx)</span>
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
                        void handleConfirmProvision(savedBufferJob);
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
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-4 py-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold"
                >
                  Done
                </button>
              </div>
            </div>
          ) : !selectedChoice ? (
            /* Step 1: Exactly two primary choices — Students or TGs */
            <div className="space-y-4">
              <p className="text-xs text-slate-600">
                Select whether you are creating an academic batch of <strong>Students</strong> or provisioning a roster of <strong>Teacher Guardians (TGs)</strong>.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedChoice('STUDENT');
                    void refreshBufferBanner('STUDENT');
                  }}
                  className="text-left p-5 rounded-2xl border border-slate-200 hover:border-blue-600 hover:bg-blue-50/40 transition-all group space-y-2.5"
                >
                  <div className="w-10 h-10 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center group-hover:bg-blue-600 group-hover:text-white transition-colors">
                    <GraduationCap className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="font-bold text-slate-900 text-base">Students</div>
                    <p className="text-xs text-slate-500 mt-1">
                      Enter Batch Number (e.g. 2025-29), upload Excel with Student Name &amp; Branch, and generate <span className="font-mono">@sistec.com</span> accounts.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedChoice('TG');
                    void refreshBufferBanner('TG');
                  }}
                  className="text-left p-5 rounded-2xl border border-slate-200 hover:border-slate-900 hover:bg-slate-50 transition-all group space-y-2.5"
                >
                  <div className="w-10 h-10 rounded-xl bg-slate-200 text-slate-800 flex items-center justify-center group-hover:bg-slate-900 group-hover:text-white transition-colors">
                    <Users className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="font-bold text-slate-900 text-base">TGs</div>
                    <p className="text-xs text-slate-500 mt-1">
                      Upload Teacher Guardian roster with TG Name and generate <span className="font-mono">@tg.com</span> institutional accounts.
                    </p>
                  </div>
                </button>
              </div>
            </div>
          ) : (
            /* Step 2: Selected Workflow (Students or TGs) */
            <>
              {savedBufferJob && !isProcessing && (
                <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 text-xs text-amber-950 space-y-2.5">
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
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(savedBufferJob.role === 'STUDENT'
                      ? savedBufferJob.remainingStudentRows.length
                      : savedBufferJob.remainingTgRows.length) > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleConfirmProvision(savedBufferJob)}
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
              {selectedChoice === 'STUDENT' && (
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-slate-700">
                    Batch Number <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={batchNumberInput}
                    onChange={(e) => {
                      setBatchNumberInput(e.target.value);
                      setStudentRows([]);
                      setStudentSummary(null);
                    }}
                    placeholder="e.g. 2025-29"
                    className="w-full text-sm px-3 py-2.5 border border-slate-300 rounded-xl bg-white font-medium focus:ring-2 focus:ring-blue-500 outline-none"
                  />
                  {batches.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                      <span>Existing batches:</span>
                      {batches.map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => {
                            setBatchNumberInput(b.name);
                            setStudentRows([]);
                            setStudentSummary(null);
                          }}
                          className="px-2 py-0.5 border border-slate-200 rounded-md hover:border-blue-500 hover:text-blue-700 bg-slate-50 font-medium"
                        >
                          {b.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-start gap-2.5 bg-blue-50 border border-blue-200 rounded-xl p-3 text-xs text-blue-900">
                <Info className="w-4 h-4 flex-shrink-0 mt-0.5 text-blue-600" />
                <div>
                  {selectedChoice === 'STUDENT' ? (
                    <>
                      Upload Excel (.xlsx / .csv) with <strong>Student Name</strong> and <strong>Branch</strong> columns (supports Name / Full Name / Department / Programme variations). All unrelated columns are ignored.
                    </>
                  ) : (
                    <>
                      Upload Excel (.xlsx / .csv) with a <strong>TG Name</strong> column (supports Name / Full Name / Faculty Name variations). Creates separate <span className="font-mono">@tg.com</span> institutional login credentials.
                    </>
                  )}
                </div>
              </div>

              {parseError && (
                <div className="flex items-start gap-3 bg-rose-50 border border-rose-200 rounded-xl p-3.5 text-rose-800 text-xs">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-600" />
                  <div>
                    <strong className="block font-bold mb-0.5">Validation / Provisioning Notice</strong>
                    <span>{parseError}</span>
                  </div>
                </div>
              )}

              <div className="border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-2xl p-6 text-center transition-all bg-slate-50/50">
                {isProcessing ? (
                  <div className="flex flex-col items-center gap-3 text-blue-700 max-w-md mx-auto">
                    <div className="w-7 h-7 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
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
                    <Upload className="w-7 h-7 text-blue-600 mx-auto mb-2" />
                    <p className="text-xs font-bold text-slate-800">
                      Select Excel File (.xlsx / .csv) for{' '}
                      {selectedChoice === 'STUDENT' ? 'Student Roster' : 'TG Roster'}
                    </p>
                    <div className="mt-4 flex items-center justify-center gap-3">
                      <label className="cursor-pointer px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm transition-all">
                        Browse Excel File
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
                    { label: 'Total Rows', value: currentSummary.totalRows, color: 'text-slate-900' },
                    { label: 'Valid', value: currentSummary.validRows, color: 'text-emerald-700' },
                    { label: 'Invalid', value: currentSummary.invalidRows, color: 'text-rose-700' },
                    { label: 'Duplicates', value: currentSummary.duplicatesSkipped, color: 'text-amber-700' },
                  ].map((item) => (
                    <div key={item.label} className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-center">
                      <p className={`text-xl font-black tabular-nums ${item.color}`}>{item.value}</p>
                      <p className="text-[11px] text-slate-500 font-semibold mt-0.5">{item.label}</p>
                    </div>
                  ))}
                </div>
              )}

              {selectedChoice === 'STUDENT' && studentRows.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-bold text-slate-700 tabular-nums">
                    Import Preview — Batch {batchNumberInput.trim()} ({studentRows.length} rows)
                  </p>
                  <div className="border border-slate-200 rounded-xl overflow-hidden max-h-52 overflow-y-auto text-xs">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 text-slate-600 font-bold border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="p-2">#</th>
                          <th className="p-2">Student Name</th>
                          <th className="p-2">Branch</th>
                          <th className="p-2">Institutional Login ID</th>
                          <th className="p-2">Validation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {studentRows.map((r, i) => (
                          <tr key={i} className={r.isValid ? 'hover:bg-slate-50' : 'bg-rose-50'}>
                            <td className="p-2 text-slate-400 tabular-nums">{r.rowNumber}</td>
                            <td className="p-2 font-medium text-slate-900">{r.fullName}</td>
                            <td className="p-2 text-slate-600">{r.branch}</td>
                            <td className="p-2 font-mono text-blue-700">{r.loginId || 'Pending'}</td>
                            <td className="p-2" title={r.errors.join(' | ')}>
                              {r.isValid ? (
                                <span className="text-emerald-700 font-semibold">Ready</span>
                              ) : (
                                <span className="text-rose-700 font-semibold">
                                  {r.isDuplicate ? 'Duplicate' : 'Invalid'}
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

              {selectedChoice === 'TG' && tgRows.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-bold text-slate-700 tabular-nums">
                    TG Import Preview ({tgRows.length} rows)
                  </p>
                  <div className="border border-slate-200 rounded-xl overflow-hidden max-h-52 overflow-y-auto text-xs">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 text-slate-600 font-bold border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="p-2">#</th>
                          <th className="p-2">TG Name</th>
                          <th className="p-2">Institutional Login ID</th>
                          <th className="p-2">Validation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {tgRows.map((r, i) => (
                          <tr key={i} className={r.isValid ? 'hover:bg-slate-50' : 'bg-rose-50'}>
                            <td className="p-2 text-slate-400 tabular-nums">{r.rowNumber}</td>
                            <td className="p-2 font-medium text-slate-900">{r.fullName}</td>
                            <td className="p-2 font-mono text-blue-700">{r.loginId || 'Pending'}</td>
                            <td className="p-2" title={r.errors.join(' | ')}>
                              {r.isValid ? (
                                <span className="text-emerald-700 font-semibold">Ready</span>
                              ) : (
                                <span className="text-rose-700 font-semibold">
                                  {r.isDuplicate ? 'Duplicate' : 'Invalid'}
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
        {!provisionedCredentials && selectedChoice && (
          <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end gap-3">
            <button
              type="button"
              onClick={handleClose}
              className="px-4 py-2 border border-slate-300 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isProcessing || !hasData || validCount === 0}
              onClick={() => void handleConfirmProvision()}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
            >
              Confirm &amp; Provision {hasData ? `${validCount} Account(s)` : 'Accounts'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Layers,
  PlusCircle,
  CheckCircle2,
  AlertCircle,
  Trash2,
  AlertTriangle,
} from 'lucide-react';
import {
  AcademicBatch,
  AccountInvite,
  GatePassRequest,
  StudentProfile,
  UserAccount,
} from '../../types';
import { batchService } from '../../services/batchService';
import { authService } from '../../services/authService';
import { buildStudentVaultRecords, normalizeBatchMatch } from '../../utils/vaultHelpers';

interface BatchManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  batches: AcademicBatch[];
  onBatchUpdated?: () => void;
  hodUid: string;
  hodName: string;
  allUsers?: UserAccount[];
  invites?: AccountInvite[];
  studentProfiles?: StudentProfile[];
  allRequests?: GatePassRequest[];
}

export const BatchManagementModal: React.FC<BatchManagementModalProps> = ({
  isOpen,
  onClose,
  batches,
  onBatchUpdated,
  hodUid,
  hodName,
  allUsers = [],
  invites = [],
  studentProfiles = [],
  allRequests = [],
}) => {
  const [showCreateForm, setShowCreateForm] = useState(true);
  const [batchName, setBatchName] = useState('');
  const [academicYear, setAcademicYear] = useState('');
  const [department, setDepartment] = useState('First Year Engineering');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);

  // Batch purge state
  const [purgeTargetBatch, setPurgeTargetBatch] = useState<AcademicBatch | null>(null);
  const [purgeConfirmInput, setPurgeConfirmInput] = useState('');
  const [purgingBatch, setPurgingBatch] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setShowCreateForm(true);
      setError(null);
      setCreatedNotice(null);
      setPurgeTargetBatch(null);
      setPurgeConfirmInput('');
    }
  }, [isOpen]);

  const studentRecords = useMemo(
    () => buildStudentVaultRecords(allUsers, invites, studentProfiles, batches),
    [allUsers, invites, studentProfiles, batches]
  );

  const batchMetrics = useMemo(() => {
    const map = new Map<string, { studentsCount: number; requestsCount: number }>();
    for (const batch of batches) {
      const targetNorm = normalizeBatchMatch(batch.name);
      const matchingStudents = studentRecords.filter(
        (s) =>
          s.batchId === batch.id ||
          (targetNorm !== '' && normalizeBatchMatch(s.batchName) === targetNorm)
      );
      const stuUidSet = new Set(matchingStudents.map((s) => s.uid));
      const matchingRequests = allRequests.filter(
        (r) =>
          stuUidSet.has(r.studentUid) ||
          (targetNorm !== '' && normalizeBatchMatch(r.academicBatch || '') === targetNorm)
      );
      map.set(batch.id, {
        studentsCount: matchingStudents.length,
        requestsCount: matchingRequests.length,
      });
    }
    return map;
  }, [batches, studentRecords, allRequests]);

  if (!isOpen) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = batchName.trim();
    const trimmedYear = academicYear.trim();
    if (!trimmedName || !trimmedYear) return;

    const normalizeKey = (s: string) => s.toLowerCase().replace(/[\s–—-]+/g, '');
    const duplicate = batches.find((b) => normalizeKey(b.name) === normalizeKey(trimmedName));
    if (duplicate) {
      setError(`Batch "${duplicate.name}" already exists.`);
      return;
    }

    setError(null);
    setCreatedNotice(null);
    setSubmitting(true);
    try {
      await batchService.createBatch(
        trimmedName,
        trimmedYear,
        department,
        hodUid,
        hodName
      );
      setCreatedNotice(`Academic batch "${trimmedName}" created successfully.`);
      setBatchName('');
      setAcademicYear('');
      setShowCreateForm(true);
      onBatchUpdated?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create batch.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPurgeBatch = async () => {
    if (!purgeTargetBatch) return;
    if (purgeConfirmInput.trim() !== purgeTargetBatch.name.trim()) {
      setError(`Type "${purgeTargetBatch.name}" exactly to confirm permanent batch purge.`);
      return;
    }

    setError(null);
    setCreatedNotice(null);
    setPurgingBatch(true);
    try {
      const result = await authService.purgeBatchAndAllStudentsByHOD(purgeTargetBatch.id);
      const authSuffix = result.authDeleted
        ? 'All student sign-in credentials were permanently removed.'
        : 'All student records were removed and sign-in access is permanently blocked.';
      setCreatedNotice(
        `Permanently purged batch "${result.batchName}" along with ${result.purgedStudentsCount} student(s) and ${result.purgedRequestsCount} gate pass record(s). ${authSuffix}`
      );
      setPurgeTargetBatch(null);
      setPurgeConfirmInput('');
      onBatchUpdated?.();
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : '';
      if (raw.toLowerCase().includes('missing or insufficient permissions')) {
        setError(
          'Missing or insufficient database permissions to delete this batch. Please deploy the updated database security rules to your project and try again.'
        );
      } else {
        setError(raw || 'Failed to permanently purge academic batch.');
      }
    } finally {
      setPurgingBatch(false);
    }
  };

  const purgeMetrics = purgeTargetBatch ? batchMetrics.get(purgeTargetBatch.id) : undefined;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl my-6 flex flex-col">
        {/* Header */}
        <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-yellow-400" />
            <h3 className="font-bold text-lg">Academic Batch Management</h3>
          </div>
          <button
            type="button"
            disabled={purgingBatch}
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[76vh] overflow-y-auto">
          {createdNotice && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5 text-emerald-600" />
              <span>{createdNotice}</span>
            </div>
          )}

          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-500" />
              <span>{error}</span>
            </div>
          )}

          {/* Create Button Toggle */}
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
              Department Batches ({batches.length})
            </h4>
            {!showCreateForm && (
              <button
                type="button"
                onClick={() => {
                  setPurgeTargetBatch(null);
                  setShowCreateForm(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-sm transition-all"
              >
                <PlusCircle className="w-3.5 h-3.5" />
                <span>Create Batch</span>
              </button>
            )}
          </div>

          {/* Create Form */}
          {showCreateForm && !purgeTargetBatch && (
            <form
              onSubmit={handleCreate}
              className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3 text-xs"
            >
              <div className="font-bold text-slate-800">New Academic Batch</div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 font-medium mb-1">
                    Batch Name (e.g. 2026–30)
                  </label>
                  <input
                    type="text"
                    required
                    value={batchName}
                    onChange={(e) => setBatchName(e.target.value)}
                    placeholder="2026 – 30"
                    className="w-full p-2 border border-slate-300 rounded-lg focus:ring-1 focus:ring-blue-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 font-medium mb-1">Academic Year</label>
                  <input
                    type="text"
                    required
                    value={academicYear}
                    onChange={(e) => setAcademicYear(e.target.value)}
                    placeholder="2026-2030"
                    className="w-full p-2 border border-slate-300 rounded-lg focus:ring-1 focus:ring-blue-500 outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-500 font-medium mb-1">Department</label>
                <input
                  type="text"
                  required
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  className="w-full p-2 border border-slate-300 rounded-lg focus:ring-1 focus:ring-blue-500 outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="px-3 py-1.5 border border-slate-300 text-slate-600 rounded-lg hover:bg-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-1.5 bg-blue-600 text-white rounded-lg font-bold shadow-sm hover:bg-blue-700 disabled:opacity-50"
                >
                  {submitting ? 'Saving…' : 'Save Batch'}
                </button>
              </div>
            </form>
          )}

          {/* Destructive Batch Purge Confirmation Panel */}
          {purgeTargetBatch && (
            <div className="p-4 bg-rose-50 border border-rose-300 rounded-xl space-y-3 text-xs">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-extrabold text-rose-900 text-sm">
                    Confirm Permanent Purge — Batch {purgeTargetBatch.name}
                  </div>
                  <p className="text-rose-800 font-medium leading-relaxed">
                    This irreversibly deletes batch <strong>{purgeTargetBatch.name}</strong>,{' '}
                    <strong>{purgeMetrics?.studentsCount ?? 0} student(s)</strong>, and{' '}
                    <strong>{purgeMetrics?.requestsCount ?? 0} gate pass record(s)</strong> across
                    all dashboards, TG rosters, and history. Purged students can never sign in
                    again.
                  </p>
                </div>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="batch-modal-purge-confirm"
                  className="block font-bold text-rose-900"
                >
                  Type <span className="font-mono bg-white px-1.5 py-0.5 rounded border border-rose-200">{purgeTargetBatch.name}</span> to confirm:
                </label>
                <input
                  id="batch-modal-purge-confirm"
                  type="text"
                  value={purgeConfirmInput}
                  disabled={purgingBatch}
                  onChange={(e) => setPurgeConfirmInput(e.target.value)}
                  placeholder={purgeTargetBatch.name}
                  className="w-full px-3 py-2 border border-rose-300 rounded-lg bg-white text-slate-900 font-bold outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={purgingBatch}
                  onClick={() => {
                    setPurgeTargetBatch(null);
                    setPurgeConfirmInput('');
                    setError(null);
                  }}
                  className="px-3.5 py-2 border border-slate-300 bg-white text-slate-700 rounded-lg font-bold hover:bg-slate-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    purgingBatch || purgeConfirmInput.trim() !== purgeTargetBatch.name.trim()
                  }
                  onClick={handleConfirmPurgeBatch}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-lg font-extrabold disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {purgingBatch ? 'Purging Batch & Students…' : 'Confirm Permanent Batch Purge'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Batches List */}
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {batches.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl">
                No academic batches found. Create one above to begin student provisioning.
              </div>
            ) : (
              batches.map((batch) => {
                const metrics = batchMetrics.get(batch.id) || {
                  studentsCount: 0,
                  requestsCount: 0,
                };
                return (
                  <div
                    key={batch.id}
                    className="p-3.5 bg-white border border-slate-200 rounded-xl flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-slate-900 text-sm">{batch.name}</span>
                        <span
                          className={`text-[11px] font-bold ${
                            batch.status === 'ACTIVE' ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {batch.status === 'ACTIVE' ? 'Active' : batch.status}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5 truncate">
                        {batch.departmentId} • {batch.academicYear}
                      </p>
                      <p className="text-[11px] font-semibold text-slate-600 mt-1 tabular-nums">
                        {metrics.studentsCount} student(s) • {metrics.requestsCount} gate pass(es)
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={purgingBatch}
                      onClick={() => {
                        setError(null);
                        setCreatedNotice(null);
                        setPurgeTargetBatch(batch);
                        setPurgeConfirmInput('');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg text-xs font-extrabold transition-colors shrink-0 disabled:opacity-50"
                      title={`Permanently purge batch ${batch.name} and all its students`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Purge Batch</span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end">
          <button
            type="button"
            disabled={purgingBatch}
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 text-white rounded-xl text-xs font-semibold hover:bg-slate-700 disabled:opacity-50"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

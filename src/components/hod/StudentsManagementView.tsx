import React, { useState, useMemo } from 'react';
import {
  Search,
  Eye,
  X,
  Trash2,
  AlertTriangle,
  GraduationCap,
  CheckCircle2,
  UserPlus,
} from 'lucide-react';
import {
  AcademicBatch,
  AccountInvite,
  StudentProfile,
  UserAccount,
} from '../../types';
import {
  buildStudentVaultRecords,
  normalizeBatchMatch,
  StudentVaultRecord,
} from '../../utils/vaultHelpers';
import { authService } from '../../services/authService';
import { formatIST } from '../../utils/date';
import { ExcelImportModal } from './ExcelImportModal';

interface StudentsManagementViewProps {
  batches: AcademicBatch[];
  allUsers: UserAccount[];
  invites: AccountInvite[];
  studentProfiles: StudentProfile[];
  hodUid: string;
  hodName: string;
}

export const StudentsManagementView: React.FC<StudentsManagementViewProps> = ({
  batches,
  allUsers,
  invites,
  studentProfiles,
  hodUid,
  hodName,
}) => {
  const [selectedBatchId, setSelectedBatchId] = useState<string>(batches[0]?.id || '');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeVaultStudent, setActiveVaultStudent] = useState<StudentVaultRecord | null>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);

  // Permanent purge state
  const [purgeConfirmTarget, setPurgeConfirmTarget] = useState<StudentVaultRecord | null>(null);
  const [purgeSubmitting, setPurgeSubmitting] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [purgeSuccess, setPurgeSuccess] = useState<string | null>(null);

  const effectiveBatchId =
    selectedBatchId && batches.some((b) => b.id === selectedBatchId)
      ? selectedBatchId
      : batches[0]?.id || '';

  const selectedBatch = batches.find((b) => b.id === effectiveBatchId);

  const allStudentRecords = useMemo(
    () => buildStudentVaultRecords(allUsers, invites, studentProfiles, batches),
    [allUsers, invites, studentProfiles, batches]
  );

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allStudentRecords.filter((s) => {
      if (selectedBatch) {
        const matchesById = s.batchId === selectedBatch.id;
        const matchesByName =
          normalizeBatchMatch(s.batchName) === normalizeBatchMatch(selectedBatch.name);
        if (!matchesById && !matchesByName) return false;
      }
      if (!q) return true;
      return (
        s.fullName.toLowerCase().includes(q) ||
        s.loginId.toLowerCase().includes(q) ||
        s.branch.toLowerCase().includes(q)
      );
    });
  }, [allStudentRecords, selectedBatch, searchQuery]);

  const openVault = (student: StudentVaultRecord) => {
    setActiveVaultStudent(student);
    setPurgeConfirmTarget(null);
    setPurgeError(null);
  };

  const handleConfirmPurgeStudent = async () => {
    if (!purgeConfirmTarget) return;
    setPurgeError(null);
    setPurgeSuccess(null);
    setPurgeSubmitting(true);

    try {
      const result = await authService.purgeStudentAccountByHOD(purgeConfirmTarget.uid);
      const authSuffix = result.authDeleted
        ? 'Firebase Authentication credential was also permanently deleted.'
        : 'All Firestore user, profile, invite, lock, and gate pass records were deleted and login access is permanently blocked.';
      setPurgeSuccess(
        `Permanently purged ${purgeConfirmTarget.fullName} (${purgeConfirmTarget.loginId}) — removed ${result.purgedFirestoreDocs} database record(s). ${authSuffix}`
      );
      setPurgeConfirmTarget(null);
      if (activeVaultStudent?.uid === purgeConfirmTarget.uid) {
        setActiveVaultStudent(null);
      }
    } catch (err: unknown) {
      setPurgeError(
        err instanceof Error ? err.message : 'Failed to permanently purge student account.'
      );
    } finally {
      setPurgeSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Batch Selection & Search Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5 flex-1 max-w-xs">
          <label
            htmlFor="student-batch-select"
            className="block text-sm font-extrabold text-[#0b235a]"
          >
            Select Academic Batch
          </label>
          <select
            id="student-batch-select"
            value={effectiveBatchId}
            onChange={(e) => setSelectedBatchId(e.target.value)}
            className="w-full text-sm px-3.5 py-2.5 border border-slate-300 rounded-xl bg-white font-bold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
          >
            {batches.length === 0 ? (
              <option value="">No batches created yet</option>
            ) : (
              batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.status})
                </option>
              ))
            )}
          </select>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 flex-1 justify-end">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search student name, branch, or login ID…"
              className="w-full text-sm font-medium pl-10 pr-3.5 py-2.5 border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div className="text-sm text-slate-700 font-bold whitespace-nowrap tabular-nums">
            Showing {filteredStudents.length} student(s)
          </div>
          <button
            type="button"
            onClick={() => setIsImportOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-[#1768eb] hover:bg-[#1255c7] text-white rounded-xl text-sm font-extrabold shadow-xs transition-colors whitespace-nowrap"
          >
            <UserPlus className="w-4 h-4" />
            <span>Import Students</span>
          </button>
        </div>
      </div>

      {purgeSuccess && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-5 py-4 rounded-2xl text-sm font-semibold flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <span>{purgeSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setPurgeSuccess(null)}
            className="text-emerald-700 hover:text-emerald-900 p-1"
            aria-label="Dismiss purge confirmation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {purgeError && !activeVaultStudent && (
        <div className="bg-rose-50 border border-rose-200 text-rose-900 px-5 py-4 rounded-2xl text-sm font-semibold flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <span>{purgeError}</span>
          </div>
          <button
            type="button"
            onClick={() => setPurgeError(null)}
            className="text-rose-700 hover:text-rose-900 p-1"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Students Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filteredStudents.length === 0 ? (
          <div className="p-12 text-center space-y-2 text-sm font-medium text-slate-600">
            <GraduationCap className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-extrabold text-[#0b235a] text-base">
              {batches.length === 0
                ? 'No academic batches exist yet'
                : `No students found in batch ${selectedBatch?.name || ''}`}
            </p>
            <p>
              {batches.length === 0 ? (
                <>
                  Use <strong>Create Batch</strong> from the left navigation to create an academic batch first.
                </>
              ) : (
                <>
                  Use <strong>Import Students</strong> above to upload an Excel (.xlsx / .csv) roster for this batch.
                </>
              )}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#f4f7fc] text-[#0b235a] text-[13px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3.5">Student Name</th>
                  <th className="px-4 py-3.5">Branch</th>
                  <th className="px-4 py-3.5">Institutional Login ID</th>
                  <th className="px-4 py-3.5">Password Status</th>
                  <th className="px-4 py-3.5">Profile Registration</th>
                  <th className="px-4 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                {filteredStudents.map((student) => (
                  <tr key={student.uid} className="hover:bg-[#f8faff] transition-colors">
                    <td className="px-4 py-3.5 font-extrabold text-[#0b235a]">
                      {student.fullName}
                    </td>
                    <td className="px-4 py-3.5 text-slate-700">{student.branch}</td>
                    <td className="px-4 py-3.5 font-mono font-bold text-[#1768eb]">
                      {student.loginId}
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={
                          student.mustChangePassword
                            ? 'text-amber-700 font-extrabold'
                            : 'text-emerald-700 font-extrabold'
                        }
                      >
                        {student.mustChangePassword ? 'Pending' : 'Changed'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={
                          student.profileCompleted
                            ? 'text-emerald-700 font-extrabold'
                            : 'text-amber-700 font-extrabold'
                        }
                      >
                        {student.profileStatusLabel}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openVault(student)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0b235a] hover:bg-[#1768eb] text-white rounded-xl text-xs font-extrabold transition-colors whitespace-nowrap"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View Vault</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPurgeError(null);
                            setPurgeConfirmTarget(student);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-extrabold transition-colors whitespace-nowrap"
                          title={`Permanently purge ${student.fullName}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Purge</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Standalone Row Purge Confirmation Modal (when triggered directly from table) */}
      {purgeConfirmTarget && !activeVaultStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-rose-200">
            <div className="bg-rose-700 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Trash2 className="w-5 h-5" />
                <h3 className="font-extrabold text-lg">Confirm Permanent Student Purge</h3>
              </div>
              <button
                type="button"
                onClick={() => setPurgeConfirmTarget(null)}
                disabled={purgeSubmitting}
                className="p-1.5 rounded-lg text-rose-100 hover:text-white hover:bg-rose-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-sm">
              <p className="font-bold text-slate-900 text-base">
                Permanently delete <span className="text-rose-700">{purgeConfirmTarget.fullName}</span>{' '}
                (<span className="font-mono">{purgeConfirmTarget.loginId}</span>)?
              </p>
              <p className="text-slate-600 font-medium leading-relaxed">
                This action irreversibly removes this student from the database — including their account record, roster invite, profile &amp; photo record, active pass lock, and all gate pass requests. They will no longer exist inside the application.
              </p>
              {purgeError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl flex items-start gap-2 font-semibold">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{purgeError}</span>
                </div>
              )}
              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={purgeSubmitting}
                  onClick={() => setPurgeConfirmTarget(null)}
                  className="px-4 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-xl font-bold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={purgeSubmitting}
                  onClick={handleConfirmPurgeStudent}
                  className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-xl font-extrabold disabled:opacity-50"
                >
                  {purgeSubmitting ? 'Purging…' : 'Confirm Permanent Purge'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Student View Vault Modal */}
      {activeVaultStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl border border-slate-200 my-6 flex flex-col">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div>
                <h3 className="font-extrabold text-lg">Student Account Vault</h3>
                <p className="text-xs text-slate-300 font-mono font-bold">
                  {activeVaultStudent.loginId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveVaultStudent(null);
                  setPurgeConfirmTarget(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 overflow-y-auto max-h-[78vh] text-sm">
              {/* Identity + Photo */}
              <div className="flex flex-col sm:flex-row gap-4 items-start pb-5 border-b border-slate-200">
                {activeVaultStudent.photoUrl ? (
                  <img
                    src={activeVaultStudent.photoUrl}
                    alt={activeVaultStudent.fullName}
                    className="w-20 h-24 object-cover rounded-xl border border-slate-300 shrink-0"
                  />
                ) : (
                  <div className="w-20 h-24 rounded-xl border border-slate-200 bg-slate-100 flex items-center justify-center text-center text-xs font-bold text-slate-500 p-2 shrink-0">
                    Photo Pending
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 flex-1 w-full">
                  <div>
                    <div className="text-slate-400 font-semibold">Student Name</div>
                    <div className="font-extrabold text-[#0b235a] text-base">
                      {activeVaultStudent.fullName}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400 font-semibold">Institutional Login ID</div>
                    <div className="font-mono font-bold text-blue-700">
                      {activeVaultStudent.loginId}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400 font-semibold">Branch</div>
                    <div className="font-bold text-slate-800">
                      {activeVaultStudent.branch}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400 font-semibold">Batch</div>
                    <div className="font-bold text-slate-800">
                      {activeVaultStudent.batchName}
                    </div>
                  </div>
                </div>
              </div>

              {/* Onboarding & Contact Details ("Pending" for missing fields) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div className="font-extrabold text-[#0b235a]">Account &amp; Onboarding</div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Account Status</span>
                    <span className="font-bold text-slate-900">
                      {activeVaultStudent.accountStatus}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Profile Registration</span>
                    <span
                      className={`font-bold ${
                        activeVaultStudent.profileCompleted
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {activeVaultStudent.profileStatusLabel}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Password Status</span>
                    <span
                      className={`font-bold ${
                        activeVaultStudent.mustChangePassword
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {activeVaultStudent.passwordStatusLabel}
                    </span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-500">Provisioned On</span>
                    <span className="font-mono font-semibold text-slate-700">
                      {formatIST(activeVaultStudent.createdAt)}
                    </span>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="font-extrabold text-[#0b235a]">Guardian &amp; Contact Information</div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Contact TG</span>
                    <span
                      className={`font-bold ${
                        activeVaultStudent.assignedTgName === 'Pending'
                          ? 'text-amber-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {activeVaultStudent.assignedTgName}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Parent Contact Number</span>
                    <span
                      className={`font-mono font-bold ${
                        activeVaultStudent.parentContact === 'Pending'
                          ? 'text-amber-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {activeVaultStudent.parentContact}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Student Contact Number</span>
                    <span
                      className={`font-mono font-bold ${
                        activeVaultStudent.contactNumber === 'Pending'
                          ? 'text-amber-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {activeVaultStudent.contactNumber}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
                    <span className="text-slate-500 shrink-0">Recovery Email</span>
                    <span
                      className={`font-mono text-right ${
                        activeVaultStudent.recoveryEmailVerified
                          ? 'text-emerald-700 font-bold'
                          : 'text-amber-700 font-sans font-bold'
                      }`}
                    >
                      {activeVaultStudent.recoveryEmailVerified
                        ? `Verified (${activeVaultStudent.recoveryEmailMasked})`
                        : 'Pending'}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 gap-2">
                    <span className="text-slate-500 shrink-0">Credential Delivery</span>
                    <span className="text-slate-700 text-right font-medium">
                      {activeVaultStudent.credentialDeliveryStatus}
                    </span>
                  </div>
                </div>
              </div>

              {/* Permanent Student Purge (HOD Administration) */}
              <div className="pt-4 border-t border-slate-200 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="font-extrabold text-rose-800 text-base">
                      Permanently Purge Student
                    </div>
                    <p className="text-slate-600 font-medium">
                      Permanently deletes this student&apos;s user record, invite, profile, active lock, and all gate pass requests from the database so they no longer exist in the application.
                    </p>
                  </div>
                  {!purgeConfirmTarget && (
                    <button
                      type="button"
                      onClick={() => {
                        setPurgeConfirmTarget(activeVaultStudent);
                        setPurgeError(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 border border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-xl font-extrabold whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Purge Student</span>
                    </button>
                  )}
                </div>

                {purgeError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl flex items-start gap-2 font-semibold">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{purgeError}</span>
                  </div>
                )}

                {purgeConfirmTarget && purgeConfirmTarget.uid === activeVaultStudent.uid && (
                  <div className="p-4 bg-rose-50 border border-rose-300 rounded-xl space-y-3">
                    <div className="font-extrabold text-rose-900">
                      Confirm Permanent Purge of {purgeConfirmTarget.fullName} ({purgeConfirmTarget.loginId})
                    </div>
                    <p className="text-rose-800 font-medium">
                      This will permanently wipe all database records for this student (`users`, `invites`, `studentProfiles`, `studentRequestLocks`, and `gatePassRequests`) and remove their Firebase Authentication account when Admin SDK credentials are configured. This cannot be undone.
                    </p>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        disabled={purgeSubmitting}
                        onClick={() => setPurgeConfirmTarget(null)}
                        className="px-3.5 py-2 border border-slate-300 bg-white text-slate-700 rounded-xl font-bold"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={purgeSubmitting}
                        onClick={handleConfirmPurgeStudent}
                        className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-xl font-extrabold disabled:opacity-50"
                      >
                        {purgeSubmitting ? 'Purging…' : 'Confirm Permanent Purge'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      <ExcelImportModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        batches={batches}
        existingUsers={allUsers}
        hodUid={hodUid}
        hodName={hodName}
        lockedRole="STUDENT"
        initialBatchId={effectiveBatchId}
      />
    </div>
  );
};

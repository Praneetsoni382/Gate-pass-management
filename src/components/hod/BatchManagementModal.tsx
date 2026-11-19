import React, { useEffect, useState } from 'react';
import { X, Layers, PlusCircle, Archive, CheckCircle2, AlertCircle } from 'lucide-react';
import { AcademicBatch } from '../../types';
import { batchService } from '../../services/batchService';

interface BatchManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  batches: AcademicBatch[];
  onBatchUpdated?: () => void;
  hodUid: string;
  hodName: string;
}

export const BatchManagementModal: React.FC<BatchManagementModalProps> = ({
  isOpen,
  onClose,
  batches,
  onBatchUpdated,
  hodUid,
  hodName,
}) => {
  const [showCreateForm, setShowCreateForm] = useState(true);
  const [batchName, setBatchName] = useState('');
  const [academicYear, setAcademicYear] = useState('');
  const [department, setDepartment] = useState('First Year Engineering');
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setShowCreateForm(true);
      setError(null);
      setCreatedNotice(null);
      setConfirmArchiveId(null);
    }
  }, [isOpen]);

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

  const handleArchive = async (batch: AcademicBatch) => {
    setError(null);
    setCreatedNotice(null);
    setSubmitting(true);
    try {
      await batchService.archiveBatch(batch.id, batch.name, hodUid, hodName);
      setConfirmArchiveId(null);
      onBatchUpdated?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to archive batch.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl my-6 flex flex-col">
        {/* Header */}
        <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-yellow-400" />
            <h3 className="font-bold text-lg">Create Academic Batch</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5">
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
              Department Batches
            </h4>
            {!showCreateForm && (
              <button
                onClick={() => setShowCreateForm(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-sm transition-all"
              >
                <PlusCircle className="w-3.5 h-3.5" />
                <span>Create Batch</span>
              </button>
            )}
          </div>

          {/* Create Form */}
          {showCreateForm && (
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

          {/* Batches List */}
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {batches.map((batch) => (
              <div
                key={batch.id}
                className="p-3.5 bg-white border border-slate-200 rounded-xl flex items-center justify-between hover:shadow-sm transition-all"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-900 text-sm">{batch.name}</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                        batch.status === 'ACTIVE'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {batch.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {batch.departmentId} • {batch.academicYear}
                  </p>
                </div>

                {batch.status === 'ACTIVE' &&
                  (confirmArchiveId === batch.id ? (
                    <div className="flex items-center gap-1.5 text-xs">
                      <button
                        disabled={submitting}
                        onClick={() => handleArchive(batch)}
                        className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold"
                      >
                        Confirm
                      </button>
                      <button
                        onClick={() => setConfirmArchiveId(null)}
                        className="px-2 py-1 border border-slate-300 rounded-lg text-slate-600"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setConfirmArchiveId(batch.id)}
                      className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-amber-700 p-2 rounded-lg hover:bg-amber-50 transition-all"
                      title="Archive batch without deleting records"
                    >
                      <Archive className="w-4 h-4" />
                      <span>Archive</span>
                    </button>
                  ))}
              </div>
            ))}
          </div>

          <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-[11px] text-blue-800 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-blue-600 flex-shrink-0 mt-0.5" />
            <span>
              Archiving a batch protects historical data. Past gate pass requests and student accounts are never deleted.
            </span>
          </div>
        </div>

        <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 text-white rounded-xl text-xs font-semibold hover:bg-slate-700"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

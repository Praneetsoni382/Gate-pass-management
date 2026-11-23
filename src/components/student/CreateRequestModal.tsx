import React, { useEffect, useState } from 'react';
import { X, Send, AlertCircle, FileText, CheckCircle2 } from 'lucide-react';
import { StudentProfile, GatePassRequest } from '../../types';
import { passService } from '../../services/passService';
import { formatUserErrorMessage } from '../../utils/errorMessage';

interface CreateRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  studentProfile: StudentProfile;
  onRequestCreated: (newReq: GatePassRequest) => void;
}

export const CreateRequestModal: React.FC<CreateRequestModalProps> = ({
  isOpen,
  onClose,
  studentProfile,
  onRequestCreated,
}) => {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setError(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (reason.trim().length < 5) {
      setError('Please provide a specific reason for leaving (at least 5 characters).');
      return;
    }

    if (reason.trim().length > 250) {
      setError('Reason cannot exceed 250 characters.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await passService.createRequest({
        studentUid: studentProfile.uid,
        studentName: studentProfile.fullName,
        studentLoginId: studentProfile.loginId,
        branch: studentProfile.branch,
        academicBatch: studentProfile.batchName,
        parentContact: studentProfile.parentContact,
        photoVersionId: studentProfile.photoVersionId,
        photoUrl: studentProfile.photoUrl,
        reason: reason.trim(),
        tgUid: studentProfile.assignedTgUid,
        tgName: studentProfile.assignedTgName,
      });

      if (!result.success || !result.request) {
        setError(formatUserErrorMessage(result.error, 'Failed to submit request.'));
        return;
      }

      setReason('');
      onRequestCreated(result.request);
      onClose();
    } catch (err: unknown) {
      setError(
        formatUserErrorMessage(
          err,
          'Could not submit your gate pass request. Ensure your profile is complete.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl my-8">
        {/* Header */}
        <div className="bg-gradient-to-r from-blue-900 to-indigo-900 text-white p-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <FileText className="w-5 h-5 text-yellow-400" />
            <h3 className="font-bold text-lg">Create Gate Pass Request</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-500" />
              <span>{error}</span>
            </div>
          )}

          {/* Prefilled Pass Preview Card */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs space-y-2">
            <div className="flex items-center gap-2 font-bold text-slate-800 border-b border-slate-200 pb-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>Verified Student Information (Prefilled)</span>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1 text-slate-600">
              <div>
                <span className="text-slate-400">Student Name:</span>
                <p className="font-semibold text-slate-900">{studentProfile.fullName}</p>
              </div>
              <div>
                <span className="text-slate-400">Branch:</span>
                <p className="font-semibold text-slate-900">{studentProfile.branch}</p>
              </div>
              <div>
                <span className="text-slate-400">Academic Batch:</span>
                <p className="font-semibold text-slate-900">{studentProfile.batchName}</p>
              </div>
              <div>
                <span className="text-slate-400">Assigned TG:</span>
                <p className="font-semibold text-slate-900">{studentProfile.assignedTgName}</p>
              </div>
              <div>
                <span className="text-slate-400">Parent Contact:</span>
                <p className="font-mono text-slate-900">{studentProfile.parentContact}</p>
              </div>
            </div>
          </div>

          {/* Reason Input */}
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
              Reason for Leaving <span className="text-rose-500">*</span>
            </label>
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Urgent family medical appointment / Personal work..."
              className="w-full text-sm p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all"
              required
            />
            <div className="flex justify-between text-[11px] text-slate-400">
              <span>Be concise and truthful.</span>
              <span>{reason.length}/250</span>
            </div>
          </div>

          {/* Compliance notice */}
          <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-[11px] text-blue-800">
            <strong>Rule:</strong> You may have only one unresolved request at a time. Once approved by the HOD, your pass will be active for exactly 30 minutes.
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md transition-all disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{isSubmitting ? 'Submitting…' : 'Submit to TG'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

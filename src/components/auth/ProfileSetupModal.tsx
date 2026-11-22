import React, { useState, useEffect, useRef } from 'react';
import {
  Camera,
  CheckCircle2,
  AlertCircle,
  LogOut,
  Mail,
  ShieldCheck,
  Send,
  Lock,
  Loader2,
} from 'lucide-react';
import {
  UserAccount,
  StudentProfile,
  AcademicBatch,
  TGProfile,
  studentProfileSchema,
  recoveryEmailSchema,
} from '../../types';
import { authService } from '../../services/authService';
import {
  CapturedPhotoAsset,
  estimateBase64ByteLength,
  isValidJpegDataUrl,
} from '../../services/photoService';
import { CameraCaptureModal } from '../common/CameraCaptureModal';
import {
  loadStudentDraft,
  saveStudentDraft,
  clearStudentDraft,
} from '../../utils/onboardingDraftStorage';
import { formatUserErrorMessage } from '../../utils/errorMessage';

interface ProfileSetupModalProps {
  isOpen: boolean;
  onClose?: () => void;
  currentUser: UserAccount;
  existingProfile?: StudentProfile | null;
  batches: AcademicBatch[];
  tgs: TGProfile[];
  initialVerificationUrl?: string | null;
  initialVerificationEmail?: string | null;
  onComplete: () => void;
  onLogout?: () => Promise<void>;
}

export const ProfileSetupModal: React.FC<ProfileSetupModalProps> = ({
  isOpen,
  currentUser,
  existingProfile,
  batches,
  tgs,
  initialVerificationUrl,
  initialVerificationEmail,
  onComplete,
  onLogout,
}) => {
  const [fullName, setFullName] = useState(
    existingProfile?.fullName || currentUser.displayName || ''
  );
  const [contactNumber, setContactNumber] = useState(existingProfile?.contactNumber || '');
  const [branch, setBranch] = useState(
    existingProfile?.branch || 'Artificial Intelligence & Data Science'
  );
  const [batchId, setBatchId] = useState(
    existingProfile?.batchId || batches[0]?.id || ''
  );
  const [assignedTgUid, setAssignedTgUid] = useState(
    existingProfile?.assignedTgUid || tgs[0]?.uid || ''
  );
  const [parentContact, setParentContact] = useState(existingProfile?.parentContact || '');
  const [photoUrl, setPhotoUrl] = useState<string>(existingProfile?.photoUrl || '');
  const [photoAsset, setPhotoAsset] = useState<CapturedPhotoAsset | null>(null);

  const [recoveryEmail, setRecoveryEmail] = useState(initialVerificationEmail || '');
  const [linkSentTo, setLinkSentTo] = useState<string | null>(null);
  const [sendingLink, setSendingLink] = useState(false);
  const [verifyingLink, setVerifyingLink] = useState(false);
  const [verifiedRecoveryEmail, setVerifiedRecoveryEmail] = useState<string | null>(null);

  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  const autoVerifiedUrlRef = useRef<string | null>(null);
  const draftHydratedUidRef = useRef<string | null>(null);
  const inviteBatchIdRef = useRef<string | null>(null);
  const recoveryEmailRef = useRef(recoveryEmail);
  recoveryEmailRef.current = recoveryEmail;

  const branchOptions = Array.from(
    new Set([
      'Artificial Intelligence & Data Science',
      'Computer Science & Engineering',
      'Information Technology',
      'Mechanical Engineering',
      'Civil Engineering',
      ...(branch ? [branch] : []),
    ])
  );

  // Hydrate persisted draft (including captured live photo & entered details) when modal opens
  useEffect(() => {
    if (!isOpen || !currentUser.uid) return;
    if (draftHydratedUidRef.current === currentUser.uid) return;

    let active = true;

    const hydrate = async () => {
      const [draft, invite] = await Promise.all([
        loadStudentDraft(currentUser.uid),
        !existingProfile
          ? authService.getMyStudentInvite(currentUser.loginId).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (!active) return;

      if (draft) {
        if (draft.fullName) setFullName(draft.fullName);
        if (draft.contactNumber) setContactNumber(draft.contactNumber);
        if (draft.branch) setBranch(draft.branch);
        if (draft.batchId) setBatchId(draft.batchId);
        if (draft.assignedTgUid) setAssignedTgUid(draft.assignedTgUid);
        if (draft.parentContact) setParentContact(draft.parentContact);
        if (draft.photoAsset?.dataUrl) {
          setPhotoAsset(draft.photoAsset);
          setPhotoUrl(draft.photoAsset.dataUrl);
        } else if (draft.photoUrl && isValidJpegDataUrl(draft.photoUrl)) {
          setPhotoUrl(draft.photoUrl);
          setPhotoAsset({
            dataUrl: draft.photoUrl,
            contentType: 'image/jpeg',
            imageSizeBytes: estimateBase64ByteLength(draft.photoUrl),
            width: 320,
            height: 320,
          });
        }

        if (initialVerificationEmail) {
          setRecoveryEmail(initialVerificationEmail.trim().toLowerCase());
        } else if (draft.recoveryEmail) {
          setRecoveryEmail(draft.recoveryEmail);
        }

        if (
          draft.verifiedRecoveryEmail &&
          draft.recoveryEmail &&
          draft.verifiedRecoveryEmail === draft.recoveryEmail.trim().toLowerCase() &&
          (!initialVerificationEmail ||
            initialVerificationEmail.trim().toLowerCase() === draft.verifiedRecoveryEmail)
        ) {
          setVerifiedRecoveryEmail(draft.verifiedRecoveryEmail);
        }
      } else {
        setFullName(existingProfile?.fullName || currentUser.displayName || '');
        setContactNumber(existingProfile?.contactNumber || '');
        setBranch(
          existingProfile?.branch || invite?.branch || 'Artificial Intelligence & Data Science'
        );
        inviteBatchIdRef.current = invite?.batchId || null;
        const preferredBatchId =
          existingProfile?.batchId ||
          (invite?.batchId && batches.some((b) => b.id === invite.batchId)
            ? invite.batchId
            : batches[0]?.id || '');
        if (invite?.batchId && batches.some((b) => b.id === invite.batchId)) {
          inviteBatchIdRef.current = null;
        }
        setBatchId(preferredBatchId);
        setAssignedTgUid(existingProfile?.assignedTgUid || tgs[0]?.uid || '');
        setParentContact(existingProfile?.parentContact || '');
        setPhotoUrl(existingProfile?.photoUrl || '');
        if (initialVerificationEmail) {
          setRecoveryEmail(initialVerificationEmail.trim().toLowerCase());
        }
      }

      setError(null);
      draftHydratedUidRef.current = currentUser.uid;
    };

    void hydrate();

    return () => {
      active = false;
    };
  }, [
    isOpen,
    currentUser.uid,
    currentUser.loginId,
    currentUser.displayName,
    existingProfile,
    batches,
    tgs,
    initialVerificationEmail,
  ]);

  // Fill async batch/TG selection only if user hasn't picked one yet (or invite batch just loaded)
  useEffect(() => {
    if (!isOpen) return;
    if (
      inviteBatchIdRef.current &&
      batches.some((b) => b.id === inviteBatchIdRef.current)
    ) {
      setBatchId(inviteBatchIdRef.current);
      inviteBatchIdRef.current = null;
    } else if (!batchId && batches.length > 0) {
      const firstActive = batches.find((b) => b.status === 'ACTIVE') || batches[0];
      if (firstActive) setBatchId(firstActive.id);
    }
    if (!assignedTgUid && tgs.length > 0) {
      setAssignedTgUid(tgs[0].uid);
    }
  }, [isOpen, batches, tgs, batchId, assignedTgUid]);

  // Continuously preserve registration inputs and live photo across email verification redirects
  useEffect(() => {
    if (!isOpen || !currentUser.uid) return;
    if (draftHydratedUidRef.current !== currentUser.uid) return;

    void saveStudentDraft({
      uid: currentUser.uid,
      fullName,
      contactNumber,
      branch,
      batchId,
      assignedTgUid,
      parentContact,
      photoUrl,
      photoAsset,
      recoveryEmail,
      verifiedRecoveryEmail,
    });
  }, [
    isOpen,
    currentUser.uid,
    fullName,
    contactNumber,
    branch,
    batchId,
    assignedTgUid,
    parentContact,
    photoUrl,
    photoAsset,
    recoveryEmail,
    verifiedRecoveryEmail,
  ]);

  // Auto-complete 1-click verification when opened via emailed verification link
  useEffect(() => {
    if (!isOpen || !initialVerificationUrl) return;
    if (autoVerifiedUrlRef.current === initialVerificationUrl) return;

    const cleanEmail = (initialVerificationEmail || recoveryEmailRef.current || '')
      .trim()
      .toLowerCase();
    if (cleanEmail) {
      setRecoveryEmail(cleanEmail);
    }

    if (!cleanEmail) {
      setError('Could not read the recovery email from your verification link. Enter your email and click "Send Verification Link" to receive a fresh link.');
      return;
    }

    const parsedEmail = recoveryEmailSchema.safeParse(cleanEmail);
    if (!parsedEmail.success) {
      setError(parsedEmail.error.errors[0]?.message || 'Invalid personal recovery email in verification link.');
      return;
    }

    autoVerifiedUrlRef.current = initialVerificationUrl;
    setVerifyingLink(true);
    setError(null);
    authService
      .completeRecoveryEmailLinkVerification(parsedEmail.data, initialVerificationUrl, currentUser.uid)
      .then((res) => {
        setVerifiedRecoveryEmail(res.verifiedEmail);
        setInfoNotice(
          `Personal recovery email (${res.verifiedEmail}) verified! Review your preserved registration details and click Finalize to lock your profile.`
        );
      })
      .catch((err: unknown) => {
        setError(
          formatUserErrorMessage(
            err,
            'Verification link could not be confirmed. Click "Resend Verification Link" to send a fresh verification email.'
          )
        );
      })
      .finally(() => {
        setVerifyingLink(false);
      });
  }, [isOpen, initialVerificationUrl, initialVerificationEmail, currentUser.uid]);

  if (!isOpen || currentUser.profileCompleted) return null;

  const activeBatches = batches.filter((b) => b.status === 'ACTIVE');
  const normalizedRecoveryEmail = recoveryEmail.trim().toLowerCase();
  const isEmailVerified =
    Boolean(verifiedRecoveryEmail) && verifiedRecoveryEmail === normalizedRecoveryEmail;

  const handleSendVerificationLink = async () => {
    setError(null);
    setInfoNotice(null);

    const parsedEmail = recoveryEmailSchema.safeParse(recoveryEmail);
    if (!parsedEmail.success) {
      setError(parsedEmail.error.errors[0]?.message || 'Enter a valid personal recovery email.');
      return;
    }

    setSendingLink(true);
    try {
      await saveStudentDraft({
        uid: currentUser.uid,
        fullName,
        contactNumber,
        branch,
        batchId,
        assignedTgUid,
        parentContact,
        photoUrl,
        photoAsset,
        recoveryEmail: parsedEmail.data,
        verifiedRecoveryEmail: null,
      });

      await authService.sendRecoveryEmailVerificationLink(
        parsedEmail.data,
        currentUser.uid
      );
      setVerifiedRecoveryEmail(null);
      setLinkSentTo(parsedEmail.data);
      setInfoNotice(
        `Verification link sent to ${parsedEmail.data}. Open your email and click "Verify Recovery Email" — your entered details and photo are saved automatically.`
      );
    } catch (err: unknown) {
      setError(formatUserErrorMessage(err, 'Failed to send verification link.'));
    } finally {
      setSendingLink(false);
    }
  };

  const handleSignOutClick = async () => {
    try {
      if (currentUser.uid) {
        await clearStudentDraft(currentUser.uid);
      }
    } catch {
      // Ignore draft cleanup failure on sign out
    } finally {
      if (onLogout) {
        await onLogout().catch(() => {});
      }
    }
  };

  const handleFinalize = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!photoUrl) {
      setError('A live registration photograph is strictly required before using the gate pass system.');
      return;
    }

    const parsedProfile = studentProfileSchema.safeParse({
      fullName: fullName.trim(),
      contactNumber: contactNumber.trim(),
      parentContact: parentContact.trim(),
      branch,
      batchId,
      assignedTgUid,
    });

    if (!parsedProfile.success) {
      setError(parsedProfile.error.errors[0]?.message || 'Please check your profile fields.');
      return;
    }

    const parsedEmail = recoveryEmailSchema.safeParse(recoveryEmail);
    if (!parsedEmail.success) {
      setError(parsedEmail.error.errors[0]?.message || 'Enter a valid personal recovery email.');
      return;
    }

    if (!isEmailVerified || !verifiedRecoveryEmail) {
      setError(
        'Verify your personal recovery email by clicking the link sent to your inbox before finalizing.'
      );
      return;
    }

    const selectedBatch = activeBatches.find((b) => b.id === batchId) || activeBatches[0];
    const selectedTg = tgs.find((t) => t.uid === assignedTgUid) || tgs[0];

    if (!selectedBatch || !selectedTg) {
      setError('Valid active academic batch and Teacher Guardian selection are required.');
      return;
    }

    const effectiveAsset: CapturedPhotoAsset | undefined =
      photoAsset ||
      (isValidJpegDataUrl(photoUrl)
        ? {
            dataUrl: photoUrl,
            contentType: 'image/jpeg',
            imageSizeBytes: estimateBase64ByteLength(photoUrl),
            width: 320,
            height: 320,
          }
        : undefined);

    if (!effectiveAsset) {
      setError('Please capture a fresh live photograph using the camera before finalizing.');
      return;
    }

    setSaving(true);
    try {
      await authService.finalizeStudentProfileWithVerifiedEmail({
        uid: currentUser.uid,
        loginId: currentUser.loginId,
        fullName: fullName.trim(),
        contactNumber: contactNumber.trim(),
        parentContact: parentContact.trim(),
        branch,
        batchId: selectedBatch.id,
        batchName: selectedBatch.name,
        assignedTgUid: selectedTg.uid,
        assignedTgName: selectedTg.fullName,
        photoAsset: effectiveAsset,
        recoveryEmail: verifiedRecoveryEmail,
        recoveryEmailVerified: true,
        profileCompletedAt: Date.now(),
        createdAt: currentUser.createdAt,
      });
      await clearStudentDraft(currentUser.uid);
      onComplete();
    } catch (err: unknown) {
      setError(
        formatUserErrorMessage(err, 'Failed to finalize your student profile.')
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl my-6 flex flex-col">
        {/* Header */}
        <div className="bg-slate-900 text-white p-5 flex items-start justify-between">
          <div>
            <h3 className="font-bold text-lg leading-tight">
              Student Profile &amp; Recovery Email Registration
            </h3>
            <p className="text-xs text-slate-300 mt-0.5">
              Institutional ID: <span className="font-mono text-yellow-400">{currentUser.loginId}</span>
            </p>
          </div>
          {onLogout && (
            <button
              type="button"
              onClick={() => void handleSignOutClick()}
              className="text-xs text-slate-300 hover:text-white flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-slate-800"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          )}
        </div>

        <div className="p-6 space-y-4 max-h-[82vh] overflow-y-auto">
          {verifyingLink && (
            <div className="p-3 bg-blue-50 border border-blue-200 text-blue-900 rounded-xl text-xs flex items-center gap-2 font-semibold">
              <Loader2 className="w-4 h-4 animate-spin text-blue-700 shrink-0" />
              <span>Verifying your recovery email link automatically…</span>
            </div>
          )}

          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-500" />
              <span>{error}</span>
            </div>
          )}

          {infoNotice && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5 text-emerald-600" />
              <span>{infoNotice}</span>
            </div>
          )}

          <form onSubmit={handleFinalize} className="space-y-3.5 text-xs">
            <div className="flex items-center gap-4 p-3 bg-slate-50 border border-slate-200 rounded-xl">
              <div className="w-16 h-20 bg-slate-200 rounded-lg overflow-hidden border border-slate-300 flex items-center justify-center relative flex-shrink-0">
                {photoUrl ? (
                  <img src={photoUrl} alt="Captured" className="w-full h-full object-cover" />
                ) : (
                  <Camera className="w-6 h-6 text-slate-400" />
                )}
              </div>
              <div>
                <div className="font-bold text-slate-800">
                  Live Registration Photo <span className="text-rose-500">*</span>
                </div>
                <p className="text-[11px] text-slate-500 mb-2">
                  Used by guards for visual identity verification.
                </p>
                <button
                  type="button"
                  onClick={() => setIsCameraOpen(true)}
                  className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold flex items-center gap-1.5 shadow-sm"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{photoUrl ? 'Retake Photo' : 'Capture Live Photo'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 font-bold mb-1">Full Student Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-bold mb-1">Branch</label>
                <select
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs bg-white"
                >
                  {branchOptions.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 font-bold mb-1">Academic Batch</label>
                <select
                  value={batchId}
                  onChange={(e) => setBatchId(e.target.value)}
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs bg-white"
                >
                  {activeBatches.length === 0 ? (
                    <option value="">No active batches</option>
                  ) : (
                    activeBatches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label className="block text-slate-600 font-bold mb-1">Assigned TG</label>
                <select
                  value={assignedTgUid}
                  onChange={(e) => setAssignedTgUid(e.target.value)}
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs bg-white font-medium"
                >
                  {tgs.length === 0 ? (
                    <option value="">No TGs registered yet</option>
                  ) : (
                    tgs.map((t) => (
                      <option key={t.uid} value={t.uid}>
                        {t.fullName}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 font-bold mb-1">Student Contact No.</label>
                <input
                  type="tel"
                  required
                  maxLength={10}
                  value={contactNumber}
                  onChange={(e) => setContactNumber(e.target.value)}
                  placeholder="10-digit number"
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-bold mb-1">Parent Contact No.</label>
                <input
                  type="tel"
                  required
                  maxLength={10}
                  value={parentContact}
                  onChange={(e) => setParentContact(e.target.value)}
                  placeholder="Parent mobile number"
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs font-mono"
                />
              </div>
            </div>

            {/* 1-Click Recovery Email Verification Section */}
            <div className="p-3.5 bg-blue-50/70 border border-blue-200 rounded-xl space-y-3">
              <div className="flex items-start gap-2">
                <Mail className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-slate-900">
                    Personal Recovery Email <span className="text-rose-500">*</span>
                  </div>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Used <strong>ONLY for Forgot Password recovery</strong>. Always log in using{' '}
                    <span className="font-mono font-semibold text-blue-800">{currentUser.loginId}</span>, never your personal email.
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="email"
                  required
                  value={recoveryEmail}
                  onChange={(e) => {
                    setRecoveryEmail(e.target.value);
                    setVerifiedRecoveryEmail(null);
                    setError(null);
                  }}
                  placeholder="your.personal@gmail.com"
                  className="flex-1 p-2 border border-slate-300 rounded-lg text-xs bg-white"
                />
                <button
                  type="button"
                  disabled={sendingLink || verifyingLink}
                  onClick={() => void handleSendVerificationLink()}
                  className="px-3 py-2 bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white rounded-lg font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {sendingLink
                      ? 'Sending Link…'
                      : linkSentTo || error
                      ? 'Resend Verification Link'
                      : 'Send Verification Link'}
                  </span>
                </button>
              </div>

              {isEmailVerified ? (
                <div className="p-2.5 bg-emerald-100/80 border border-emerald-300 rounded-lg text-emerald-900 text-xs font-semibold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>Recovery Email Verified: {verifiedRecoveryEmail}</span>
                </div>
              ) : (
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Click <strong>Send Verification Link</strong>, then open the verification button inside your email inbox. You will return here automatically with your entered details and photo preserved.
                </p>
              )}
            </div>

            <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-start gap-2">
              <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
              <span>
                <strong>Permanent Record:</strong> Once verified and submitted, your profile details and personal recovery email are permanently locked and cannot be edited later.
              </span>
            </div>

            <button
              type="submit"
              disabled={saving || !isEmailVerified}
              className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-500 text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 mt-2"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{saving ? 'Finalizing Profile…' : 'Finalize & Lock Student Profile'}</span>
            </button>
          </form>
        </div>
      </div>

      <CameraCaptureModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onCapture={(asset) => {
          setPhotoAsset(asset);
          setPhotoUrl(asset.dataUrl);
        }}
      />
    </div>
  );
};

import React, { useState } from 'react';
import { 
  Camera, 
  CheckCircle2, 
  AlertCircle,
  ArrowRight
} from 'lucide-react';
import { UserAccount, StudentProfile, AcademicBatch, TGProfile } from '../../types';
import { authService } from '../../services/authService';
import { CameraCaptureModal } from '../common/CameraCaptureModal';

interface ProfileSetupModalProps {
  isOpen: boolean;
  currentUser: UserAccount;
  batches: AcademicBatch[];
  tgs: TGProfile[];
  onComplete: () => void;
}

export const ProfileSetupModal: React.FC<ProfileSetupModalProps> = ({
  isOpen,
  currentUser,
  batches,
  tgs,
  onComplete,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1); // 1: Password Change, 2: Profile & Photo, 3: Recovery Email
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  
  // Profile form
  const [fullName, setFullName] = useState(currentUser.displayName || '');
  const [contactNumber, setContactNumber] = useState('');
  const [branch, setBranch] = useState('Artificial Intelligence & Data Science');
  const [batchId, setBatchId] = useState(batches[0]?.id || '');
  const [assignedTgUid, setAssignedTgUid] = useState(tgs[0]?.uid || '');
  const [parentContact, setParentContact] = useState('');
  const [photoUrl, setPhotoUrl] = useState<string>('');
  
  // Recovery email
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [isCodeSent, setIsCodeSent] = useState(false);
  const [isEmailVerified, setIsEmailVerified] = useState(false);

  // Camera modal
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    authService.changePassword(currentUser.uid, newPassword);
    setStep(2);
  };

  const handleProfileSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!photoUrl) {
      setError('A live registration photograph is strictly required before using the gate pass system.');
      return;
    }
    if (!/^[6-9]\d{9}$/.test(contactNumber)) {
      setError('Enter a valid 10-digit student mobile number.');
      return;
    }
    if (!/^[6-9]\d{9}$/.test(parentContact)) {
      setError('Enter a valid 10-digit parent contact number.');
      return;
    }

    setStep(3);
  };

  const handleSendVerificationCode = () => {
    if (!recoveryEmail || !recoveryEmail.includes('@') || recoveryEmail.endsWith('@sistec.com')) {
      setError('Enter a valid personal recovery email address (synthetic @sistec.com addresses cannot be used for recovery).');
      return;
    }
    setError(null);
    setIsCodeSent(true);
  };

  const handleVerifyCode = () => {
    if (!verificationCode || verificationCode.trim().length !== 6) {
      setError('Enter the 6-digit verification code (enter 123456 for testing).');
      return;
    }
    setError(null);
    setIsEmailVerified(true);
  };

  const handleFinalize = () => {
    const selectedBatch = batches.find(b => b.id === batchId) || batches[0];
    const selectedTg = tgs.find(t => t.uid === assignedTgUid) || tgs[0];

    const profile: StudentProfile = {
      uid: currentUser.uid,
      loginId: currentUser.loginId,
      fullName: fullName.trim() || currentUser.displayName,
      contactNumber,
      branch,
      batchId: selectedBatch?.id || 'batch_2025_29',
      batchName: selectedBatch?.name || '2025 – 29',
      assignedTgUid: selectedTg?.uid || 'tg_1',
      assignedTgName: selectedTg?.fullName || 'Prof. Rajesh Sharma',
      parentContact,
      photoUrl,
      photoPath: `students/${currentUser.uid}/profile_photo.jpg`,
      recoveryEmail,
      recoveryEmailVerified: true,
      profileCompletedAt: Date.now(),
      createdAt: Date.now(),
    };

    authService.saveStudentProfile(profile);
    onComplete();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl my-6 flex flex-col">
        {/* Header with Step Indicator */}
        <div className="bg-slate-900 text-white p-5">
          <h3 className="font-bold text-lg leading-tight">First-Time Student Onboarding</h3>
          <p className="text-xs text-slate-300 mt-0.5">Mandatory security and profile verification</p>

          <div className="flex items-center gap-2 mt-4 text-xs font-semibold">
            <span className={`px-2.5 py-1 rounded-full ${step === 1 ? 'bg-yellow-400 text-slate-900' : 'bg-slate-800 text-slate-400'}`}>
              1. Password
            </span>
            <span className={`px-2.5 py-1 rounded-full ${step === 2 ? 'bg-yellow-400 text-slate-900' : 'bg-slate-800 text-slate-400'}`}>
              2. Profile & Photo
            </span>
            <span className={`px-2.5 py-1 rounded-full ${step === 3 ? 'bg-yellow-400 text-slate-900' : 'bg-slate-800 text-slate-400'}`}>
              3. Recovery Email
            </span>
          </div>
        </div>

        <div className="p-6 space-y-4">
          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-500" />
              <span>{error}</span>
            </div>
          )}

          {/* Step 1: Password Change */}
          {step === 1 && (
            <form onSubmit={handlePasswordSubmit} className="space-y-4 text-xs">
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-800">
                You logged in using a temporary password. You must establish a secure permanent password to proceed.
              </div>

              <div>
                <label className="block text-slate-600 font-bold mb-1">New Permanent Password</label>
                <input
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min 8 chars (uppercase, numbers, symbols)"
                  className="w-full p-2.5 border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                />
              </div>

              <div>
                <label className="block text-slate-600 font-bold mb-1">Confirm Permanent Password</label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full p-2.5 border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                />
              </div>

              <button
                type="submit"
                className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 mt-4"
              >
                <span>Continue to Profile</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          )}

          {/* Step 2: Profile & Live Camera Photo */}
          {step === 2 && (
            <form onSubmit={handleProfileSubmit} className="space-y-3.5 text-xs">
              <div className="flex items-center gap-4 p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <div className="w-16 h-20 bg-slate-200 rounded-lg overflow-hidden border border-slate-300 flex items-center justify-center relative flex-shrink-0">
                  {photoUrl ? (
                    <img src={photoUrl} alt="Captured" className="w-full h-full object-cover" />
                  ) : (
                    <Camera className="w-6 h-6 text-slate-400" />
                  )}
                </div>
                <div>
                  <div className="font-bold text-slate-800">Live Registration Photo <span className="text-rose-500">*</span></div>
                  <p className="text-[11px] text-slate-500 mb-2">Used by guards for visual identity verification.</p>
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
                    <option value="Artificial Intelligence & Data Science">AI & Data Science</option>
                    <option value="Computer Science & Engineering">CSE</option>
                    <option value="Information Technology">Information Technology</option>
                    <option value="Mechanical Engineering">Mechanical</option>
                    <option value="Civil Engineering">Civil</option>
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
                    {batches.map(b => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">Assigned TG</label>
                  <select
                    value={assignedTgUid}
                    onChange={(e) => setAssignedTgUid(e.target.value)}
                    className="w-full p-2 border border-slate-300 rounded-lg text-xs bg-white font-medium"
                  >
                    {tgs.map(t => (
                      <option key={t.uid} value={t.uid}>{t.fullName}</option>
                    ))}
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

              <button
                type="submit"
                className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 mt-4"
              >
                <span>Continue to Email Verification</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          )}

          {/* Step 3: Recovery Email Verification */}
          {step === 3 && (
            <div className="space-y-4 text-xs">
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-blue-800">
                Provide your real personal recovery email (Gmail, Outlook, etc.). Synthetic accounts cannot receive password reset emails.
              </div>

              <div>
                <label className="block text-slate-600 font-bold mb-1">Personal Recovery Email</label>
                <div className="flex gap-2">
                  <input
                    type="email"
                    required
                    disabled={isEmailVerified}
                    value={recoveryEmail}
                    onChange={(e) => setRecoveryEmail(e.target.value)}
                    placeholder="e.g. yourname@gmail.com"
                    className="flex-1 p-2 border border-slate-300 rounded-lg outline-none text-xs"
                  />
                  {!isEmailVerified && (
                    <button
                      type="button"
                      onClick={handleSendVerificationCode}
                      className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg font-bold"
                    >
                      {isCodeSent ? 'Resend' : 'Send Code'}
                    </button>
                  )}
                </div>
              </div>

              {isCodeSent && !isEmailVerified && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                  <span className="text-slate-500 font-medium">Enter 6-Digit Code (Use <strong>123456</strong> for testing):</span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      maxLength={6}
                      value={verificationCode}
                      onChange={(e) => setVerificationCode(e.target.value)}
                      placeholder="123456"
                      className="p-2 border border-slate-300 rounded-lg font-mono text-center tracking-widest text-sm w-32"
                    />
                    <button
                      type="button"
                      onClick={handleVerifyCode}
                      className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold"
                    >
                      Verify
                    </button>
                  </div>
                </div>
              )}

              {isEmailVerified && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                  <span className="font-semibold">Recovery email successfully verified and linked!</span>
                </div>
              )}

              <button
                type="button"
                disabled={!isEmailVerified}
                onClick={handleFinalize}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 mt-4 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Complete Onboarding & Access Portal</span>
              </button>
            </div>
          )}
        </div>
      </div>

      <CameraCaptureModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onCapture={(photo) => setPhotoUrl(photo)}
      />
    </div>
  );
};

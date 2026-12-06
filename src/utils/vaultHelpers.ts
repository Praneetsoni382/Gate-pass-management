import {
  UserAccount,
  AccountInvite,
  StudentProfile,
  TGProfile,
  AcademicBatch,
} from '../types';

export interface StudentVaultRecord {
  uid: string;
  fullName: string;
  loginId: string;
  branch: string;
  batchId: string;
  batchName: string;
  accountStatus: UserAccount['accountStatus'];
  mustChangePassword: boolean;
  profileCompleted: boolean;
  passwordStatusLabel: string;
  profileStatusLabel: string;
  contactNumber: string;
  parentContact: string;
  assignedTgUid: string;
  assignedTgName: string;
  photoVersionId?: string;
  photoUpdatedAt?: number;
  photoUrl: string;
  credentialDeliveryStatus: string;
  recoveryEmailVerified: boolean;
  recoveryEmailMasked: string;
  createdAt: number;
  profileCompletedAt?: number;
}

export interface TGVaultRecord {
  uid: string;
  fullName: string;
  loginId: string;
  accountStatus: UserAccount['accountStatus'];
  mustChangePassword: boolean;
  profileCompleted: boolean;
  passwordStatusLabel: string;
  profileStatusLabel: string;
  contactNumber: string;
  department: string;
  assignedBatchNames: string[];
  activeInDirectory: boolean;
  credentialDeliveryStatus: string;
  recoveryEmailVerified: boolean;
  recoveryEmailMasked: string;
  createdAt: number;
  profileCompletedAt?: number;
}

export function maskRecoveryEmail(email?: string): string {
  const clean = (email || '').trim().toLowerCase();
  if (!clean || !clean.includes('@')) return 'Not Set';
  const [local, domain] = clean.split('@');
  if (local.length <= 2) return `${local[0] || '*'}***@${domain}`;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(5, local.length - 2))}@${domain}`;
}

export function normalizeBatchMatch(value: string): string {
  return value.trim().toLowerCase().replace(/[\s–—-]+/g, '');
}

export function buildStudentVaultRecords(
  allUsers: UserAccount[],
  invites: AccountInvite[],
  studentProfiles: StudentProfile[],
  batches: AcademicBatch[]
): StudentVaultRecord[] {
  const profileByUid = new Map(studentProfiles.map((p) => [p.uid, p]));
  const inviteByUid = new Map<string, AccountInvite>();
  const inviteByLogin = new Map<string, AccountInvite>();

  invites
    .filter((inv) => inv.role === 'STUDENT')
    .forEach((inv) => {
      if (inv.claimedByUid) inviteByUid.set(inv.claimedByUid, inv);
      inviteByLogin.set(inv.loginId.toLowerCase(), inv);
    });

  const batchById = new Map(batches.map((b) => [b.id, b]));

  return allUsers
    .filter((u) => u.role === 'STUDENT')
    .map((u) => {
      const profile = profileByUid.get(u.uid);
      const invite = inviteByUid.get(u.uid) || inviteByLogin.get(u.loginId.toLowerCase());

      const batchId = profile?.batchId || invite?.batchId || '';
      const batchFromId = batchId ? batchById.get(batchId) : undefined;
      const batchName =
        profile?.batchName || invite?.batchName || batchFromId?.name || 'Pending';

      const branch = profile?.branch || invite?.branch || 'Pending';
      const isProfileDone = Boolean(u.profileCompleted && profile);

      return {
        uid: u.uid,
        fullName: profile?.fullName || u.displayName || invite?.displayName || 'Pending',
        loginId: u.loginId,
        branch,
        batchId,
        batchName,
        accountStatus: u.accountStatus,
        mustChangePassword: u.mustChangePassword,
        profileCompleted: isProfileDone,
        passwordStatusLabel: u.mustChangePassword
          ? 'Pending First-Login Password Change'
          : 'Changed by Student',
        profileStatusLabel: isProfileDone ? 'Completed' : 'Pending',
        contactNumber: profile?.contactNumber || 'Pending',
        parentContact: profile?.parentContact || 'Pending',
        assignedTgUid: profile?.assignedTgUid || '',
        assignedTgName: profile?.assignedTgName || 'Pending',
        photoVersionId: profile?.photoVersionId,
        photoUpdatedAt: profile?.photoUpdatedAt,
        photoUrl: profile?.photoUrl || '',
        credentialDeliveryStatus: invite
          ? 'Provisioned via HOD Excel Export (Plaintext not stored in DB)'
          : 'Provisioned Account (Plaintext not stored in DB)',
        recoveryEmailVerified: Boolean(u.recoveryEmailVerified && (profile?.recoveryEmail || u.recoveryEmail)),
        recoveryEmailMasked: u.recoveryEmailVerified
          ? maskRecoveryEmail(profile?.recoveryEmail || u.recoveryEmail)
          : 'Not Verified',
        createdAt: u.createdAt,
        profileCompletedAt: profile?.profileCompletedAt,
      };
    })
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}

export function buildTGVaultRecords(
  allUsers: UserAccount[],
  tgProfiles: TGProfile[],
  tgDirectory: TGProfile[],
  batches: AcademicBatch[]
): TGVaultRecord[] {
  const profileByUid = new Map(tgProfiles.map((p) => [p.uid, p]));
  const dirByUid = new Map(tgDirectory.map((d) => [d.uid, d]));
  const batchById = new Map(batches.map((b) => [b.id, b.name]));

  return allUsers
    .filter((u) => u.role === 'TG')
    .map((u) => {
      const profile = profileByUid.get(u.uid);
      const dir = dirByUid.get(u.uid);
      const batchIds = dir
        ? dir.assignedBatchIds || []
        : profile?.assignedBatchIds || [];
      const assignedBatchNames = batchIds
        .filter((id) => batchById.has(id))
        .map((id) => batchById.get(id)!)
        .filter(Boolean);

      const isProfileDone = Boolean(u.profileCompleted);
      return {
        uid: u.uid,
        fullName: profile?.fullName || dir?.fullName || u.displayName || 'Pending',
        loginId: u.loginId,
        accountStatus: u.accountStatus,
        mustChangePassword: u.mustChangePassword,
        profileCompleted: isProfileDone,
        passwordStatusLabel: u.mustChangePassword
          ? 'Pending First-Login Password Change'
          : 'Changed by TG',
        profileStatusLabel: isProfileDone ? 'Completed' : 'Pending',
        contactNumber: profile?.contactNumber?.trim() ? profile.contactNumber : 'Pending',
        department: 'First Year Engineering',
        assignedBatchNames,
        activeInDirectory: Boolean(dir),
        credentialDeliveryStatus:
          'Provisioned via HOD Excel Export (Plaintext not stored in DB)',
        recoveryEmailVerified: Boolean(u.recoveryEmailVerified && (profile?.recoveryEmail || u.recoveryEmail)),
        recoveryEmailMasked: u.recoveryEmailVerified
          ? maskRecoveryEmail(profile?.recoveryEmail || u.recoveryEmail)
          : 'Not Verified',
        createdAt: u.createdAt,
        profileCompletedAt: profile?.profileCompletedAt,
      };
    })
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}

export function buildStudentVaultRecordForTG(profile: StudentProfile): StudentVaultRecord {
  const isEmailDone = Boolean(profile.recoveryEmailVerified && profile.recoveryEmail);
  return {
    uid: profile.uid,
    fullName: profile.fullName,
    loginId: profile.loginId,
    branch: profile.branch,
    batchId: profile.batchId,
    batchName: profile.batchName,
    accountStatus: 'ACTIVE',
    mustChangePassword: false,
    profileCompleted: true,
    passwordStatusLabel: 'Institutional Account Active',
    profileStatusLabel: 'Completed & Locked',
    contactNumber: profile.contactNumber || '—',
    parentContact: profile.parentContact || '—',
    assignedTgUid: profile.assignedTgUid || '',
    assignedTgName: profile.assignedTgName || '—',
    photoVersionId: profile.photoVersionId,
    photoUpdatedAt: profile.photoUpdatedAt,
    photoUrl: profile.photoUrl || '',
    credentialDeliveryStatus: 'Institutional Portal Active',
    recoveryEmailVerified: isEmailDone,
    recoveryEmailMasked: isEmailDone ? maskRecoveryEmail(profile.recoveryEmail) : 'Not Verified',
    createdAt: profile.createdAt || profile.profileCompletedAt || Date.now(),
    profileCompletedAt: profile.profileCompletedAt,
  };
}


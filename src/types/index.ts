import { z } from 'zod';

export type UserRole = 'HOD' | 'TG' | 'STUDENT' | 'GUARD';

export type AccountStatus = 'INVITED' | 'ACTIVE' | 'DISABLED';

export type GatePassStatus =
  | 'PENDING_TG'
  | 'PENDING_HOD'
  | 'APPROVED_ACTIVE'
  | 'REJECTED_TG'
  | 'REJECTED_HOD'
  | 'EXPIRED';

export interface UserAccount {
  uid: string;
  loginId: string;
  role: UserRole;
  displayName: string;
  accountStatus: AccountStatus;
  profileCompleted: boolean;
  mustChangePassword: boolean;
  recoveryEmail?: string;
  recoveryEmailVerified?: boolean;
  inviteId?: string;
  createdBy?: string;
  createdAt: number;
  updatedAt: number;
}

export interface AccountInvite {
  id: string;
  loginId: string;
  personalEmail?: string;
  displayName: string;
  role: 'TG' | 'STUDENT';
  branch?: string;
  batchId?: string;
  batchName?: string;
  assignedBatchIds?: string[];
  status: 'PENDING' | 'CLAIMED' | 'REVOKED';
  claimedByUid?: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface AcademicBatch {
  id: string;
  name: string;
  academicYear: string;
  departmentId: string;
  status: 'ACTIVE' | 'ARCHIVED';
  createdAt: number;
  updatedAt?: number;
  createdBy: string;
}

export interface TGDirectoryEntry {
  uid: string;
  fullName: string;
  department?: string;
  assignedBatchIds: string[];
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface StudentPhotoVersion {
  versionId: string;
  studentUid: string;
  photoData: string;
  contentType: 'image/jpeg';
  imageSizeBytes: number;
  width: number;
  height: number;
  createdAt: number;
}

export interface StudentProfile {
  uid: string;
  loginId: string;
  fullName: string;
  contactNumber: string;
  branch: string;
  batchId: string;
  batchName: string;
  assignedTgUid: string;
  assignedTgName: string;
  parentContact: string;
  photoVersionId?: string;
  photoUpdatedAt?: number;
  photoUrl?: string;
  photoPath?: string;
  recoveryEmail?: string;
  recoveryEmailVerified?: boolean;
  profileCompletedAt: number;
  createdAt: number;
  updatedAt?: number;
}

export interface TGProfile {
  uid: string;
  loginId: string;
  fullName: string;
  contactNumber: string;
  assignedBatchIds: string[];
  recoveryEmail?: string;
  recoveryEmailVerified?: boolean;
  profileCompletedAt?: number;
  createdAt: number;
  updatedAt?: number;
}

export interface GatePassRequest {
  id: string;
  gatePassNo: string;
  studentUid: string;
  studentName: string;
  studentLoginId: string;
  branch: string;
  academicBatch: string;
  parentContact: string;
  photoVersionId?: string;
  photoUrl?: string;
  reason: string;
  status: GatePassStatus;

  createdAt: number;
  updatedAt: number;

  tgUid: string;
  tgName: string;
  tgDecision?: 'APPROVED' | 'REJECTED';
  tgDecidedAt?: number;
  tgRejectionReason?: string;

  hodUid?: string;
  hodName?: string;
  hodDecision?: 'APPROVED' | 'REJECTED';
  hodDecidedAt?: number;
  hodRejectionReason?: string;

  expiresAt?: number;
  passActivatedAt?: number;
  qrNonce?: string;
}

export interface AuditEvent {
  id: string;
  requestId?: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  action:
    | 'ACCOUNT_PROVISIONED'
    | 'PROVISIONING_FAILED'
    | 'PASSWORD_CHANGED'
    | 'HOD_PASSWORD_RESET'
    | 'HOD_PROFILE_UPDATED'
    | 'HOD_EMAIL_CHANGED'
    | 'TG_DEACTIVATED'
    | 'TG_DELETED'
    | 'STUDENT_PURGED'
    | 'TG_PURGED'
    | 'ALL_TGS_PURGED'
    | 'PROFILE_COMPLETED'
    | 'RECOVERY_EMAIL_LINKED'
    | 'RECOVERY_EMAIL_VERIFIED'
    | 'PASSWORD_RESET_REQUESTED'
    | 'PASSWORD_RESET_EMAIL_SENT'
    | 'PASSWORD_RESET_COMPLETED'
    | 'INVALID_RECOVERY_ATTEMPT'
    | 'REQUEST_CREATED'
    | 'TG_APPROVED'
    | 'TG_REJECTED'
    | 'HOD_APPROVED'
    | 'HOD_REJECTED'
    | 'PASS_EXPIRED'
    | 'BATCH_CREATED'
    | 'BATCH_ARCHIVED'
    | 'BATCH_PURGED'
    | 'CREDENTIALS_EXPORTED'
    | 'GUARD_CREATED'
    | 'GUARD_STATUS_CHANGED'
    | 'GUARD_PASSWORD_RESET';
  fromStatus?: GatePassStatus | string;
  toStatus?: GatePassStatus | string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

export type GateScanResult = 'VERIFIED' | 'REJECTED';

export interface GateScanRecord {
  id: string;
  requestId: string;
  guardUid: string;
  guardName: string;
  result: GateScanResult;
  reason: string;
  scannedAt: number;
}

// Zod Validation Schemas
export const studentRequestSchema = z.object({
  reason: z
    .string()
    .min(5, 'Reason must be at least 5 characters long')
    .max(250, 'Reason cannot exceed 250 characters'),
});

export const studentProfileSchema = z.object({
  fullName: z.string().min(2, 'Name must be at least 2 characters').max(100),
  contactNumber: z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian phone number'),
  parentContact: z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian parent contact number'),
  branch: z.string().min(2, 'Please select your branch').max(100),
  batchId: z.string().min(1, 'Please select your academic batch').max(128),
  assignedTgUid: z.string().min(1, 'Please select your assigned Teacher Guardian').max(128),
});

export const tgProfileSchema = z.object({
  fullName: z.string().min(2, 'Name must be at least 2 characters').max(100),
  contactNumber: z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit phone number'),
});

export const recoveryEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid personal email address (e.g. name@gmail.com)')
  .max(128, 'Recovery email is too long')
  .refine(
    (email) => !/@(sistec|tg)\.com$/i.test(email),
    'Institutional IDs (@sistec.com / @tg.com) cannot be used as a personal recovery email'
  )
  .refine(
    (email) => email !== 'praneetsoni20480@gmail.com',
    'The fixed HOD institutional email cannot be registered as a Student/TG personal recovery email'
  );

export const changePasswordSchema = z
  .object({
    newPassword: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
      .regex(/[0-9]/, 'Password must contain at least one digit')
      .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character'),
    confirmPassword: z.string(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

export const createGuardSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, 'Guard full name must be at least 2 characters')
    .max(100, 'Guard full name must be at most 100 characters'),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Enter a valid email address')
    .max(128, 'Email cannot exceed 128 characters')
    .refine(
      (email) => !/@(sistec|tg)\.com$/i.test(email),
      'Guard email cannot end in @sistec.com or @tg.com'
    )
    .refine(
      (email) => email !== 'praneetsoni20480@gmail.com',
      'Guard email cannot match the HOD administrator email'
    ),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password cannot exceed 128 characters')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one digit')
    .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character'),
});

export type PushEventType = 'GATE_PASS_CREATED' | 'TG_APPROVED' | 'HOD_APPROVED';

export type NotificationDeliveryStatus =
  | 'PENDING'
  | 'SENT'
  | 'NO_ACTIVE_DEVICES'
  | 'PARTIAL_FAILURE'
  | 'FAILED'
  | 'SKIPPED';

export interface NotificationDevice {
  id: string;
  userId: string;
  role: UserRole;
  deviceId: string;
  fcmToken?: string;
  tokenPreview?: string;
  platform: string;
  browserName: string;
  userAgent: string;
  permissionState: NotificationPermission | 'unsupported';
  isActive: boolean;
  deactivatedReason?: string;
  createdAt: number;
  updatedAt: number;
  lastSeenAt: number;
  lastSuccessfulSendAt?: number;
  lastErrorAt?: number;
  lastErrorCode?: string;
}

export interface AppNotification {
  id: string;
  recipientUserId: string;
  recipientRole: UserRole;
  actorUserId: string;
  actorRole: UserRole;
  actorName: string;
  eventType: PushEventType;
  requestId: string;
  gatePassNo: string;
  title: string;
  body: string;
  safeInternalUrl: string;
  read: boolean;
  readAt?: number;
  fcmStatus: NotificationDeliveryStatus;
  fcmSentCount: number;
  fcmFailureCount: number;
  fcmErrorSummary?: string;
  dedupeKey: string;
  createdAt: number;
  updatedAt: number;
}

export interface NotificationPreferences {
  uid: string;
  inAppEnabled: boolean;
  pushEnabled: boolean;
  updatedAt: number;
}

export interface ForegroundToastItem {
  id: string;
  title: string;
  body: string;
  safeInternalUrl: string;
  eventType?: PushEventType;
  requestId?: string;
  notificationId?: string;
  receivedAt: number;
}


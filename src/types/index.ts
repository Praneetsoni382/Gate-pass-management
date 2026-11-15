import { z } from 'zod';

export type UserRole = 'HOD' | 'TG' | 'STUDENT';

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
  loginId: string; // e.g. abc+527@sistec.com or xyz+184@tg.com
  role: UserRole;
  displayName: string;
  accountStatus: AccountStatus;
  profileCompleted: boolean;
  mustChangePassword: boolean;
  recoveryEmail?: string;
  recoveryEmailVerified?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AcademicBatch {
  id: string; // e.g. "batch-2025-29"
  name: string; // "2025–29"
  academicYear: string;
  departmentId: string; // "First Year"
  status: 'ACTIVE' | 'ARCHIVED';
  createdAt: number;
  createdBy: string;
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
  photoUrl: string; // Storage URL or data URL
  photoPath: string; // Storage path in bucket
  recoveryEmail: string;
  recoveryEmailVerified: boolean;
  profileCompletedAt: number;
  createdAt: number;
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
}

export interface GatePassRequest {
  id: string; // e.g. "GP2025-29876"
  gatePassNo: string;
  studentUid: string;
  studentName: string;
  studentLoginId: string;
  branch: string;
  academicBatch: string;
  parentContact: string;
  photoUrl: string;
  reason: string;
  status: GatePassStatus;
  
  // Timestamps (milliseconds in client, Firestore Timestamp on backend)
  createdAt: number;
  updatedAt: number;
  
  // TG Approval details
  tgUid: string;
  tgName: string;
  tgDecision?: 'APPROVED' | 'REJECTED';
  tgDecidedAt?: number;
  tgRejectionReason?: string;
  
  // HOD Approval details
  hodUid?: string;
  hodName?: string;
  hodDecision?: 'APPROVED' | 'REJECTED';
  hodDecidedAt?: number;
  hodRejectionReason?: string;
  
  // Expiry (Strictly 30 minutes after hodDecidedAt)
  expiresAt?: number;
  
  // Pass activation timestamp
  passActivatedAt?: number;
}

export interface AuditEvent {
  id: string;
  requestId?: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  action: 
    | 'ACCOUNT_PROVISIONED' 
    | 'PASSWORD_CHANGED' 
    | 'PROFILE_COMPLETED' 
    | 'RECOVERY_EMAIL_LINKED'
    | 'REQUEST_CREATED' 
    | 'TG_APPROVED' 
    | 'TG_REJECTED' 
    | 'HOD_APPROVED' 
    | 'HOD_REJECTED' 
    | 'PASS_EXPIRED' 
    | 'BATCH_CREATED' 
    | 'BATCH_ARCHIVED'
    | 'CREDENTIALS_EXPORTED';
  fromStatus?: GatePassStatus | string;
  toStatus?: GatePassStatus | string;
  timestamp: number;
  metadata?: Record<string, any>;
}

// Zod Validation Schemas
export const studentRequestSchema = z.object({
  reason: z.string().min(5, 'Reason must be at least 5 characters long').max(250, 'Reason cannot exceed 250 characters'),
});

export const studentProfileSchema = z.object({
  fullName: z.string().min(2, 'Name must be at least 2 characters'),
  contactNumber: z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian phone number'),
  parentContact: z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian parent contact number'),
  branch: z.string().min(1, 'Please select your branch'),
  batchId: z.string().min(1, 'Please select your academic batch'),
  assignedTgUid: z.string().min(1, 'Please select your assigned Teacher Guardian'),
  recoveryEmail: z.string().email('Enter a valid personal recovery email address'),
});

export const tgProfileSchema = z.object({
  fullName: z.string().min(2, 'Name must be at least 2 characters'),
  contactNumber: z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit phone number'),
  recoveryEmail: z.string().email('Enter a valid personal recovery email address'),
});

export const changePasswordSchema = z.object({
  newPassword: z.string().min(8, 'Password must be at least 8 characters')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one digit')
    .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character'),
  confirmPassword: z.string(),
}).refine(data => data.newPassword === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});


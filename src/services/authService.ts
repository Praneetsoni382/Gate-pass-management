import { UserAccount, StudentProfile, TGProfile } from '../types';
import { auditService } from './auditService';

const USERS_KEY = 'sistec_users';
const STUDENT_PROFILES_KEY = 'sistec_student_profiles';
const TG_PROFILES_KEY = 'sistec_tg_profiles';
const CURRENT_USER_KEY = 'sistec_current_user';

// Initial preloaded accounts for development & testing
const DEFAULT_HOD: UserAccount = {
  uid: 'hod_1',
  loginId: 'hod@sistec.com',
  displayName: 'Dr. Vivek Sharma (HOD)',
  role: 'HOD',
  accountStatus: 'ACTIVE',
  profileCompleted: true,
  mustChangePassword: false,
  createdAt: Date.now() - 30 * 24 * 60 * 60 * 1000,
  updatedAt: Date.now(),
};

const DEFAULT_TG: UserAccount = {
  uid: 'tg_1',
  loginId: 'rajesh101@tg.com',
  displayName: 'Prof. Rajesh Sharma',
  role: 'TG',
  accountStatus: 'ACTIVE',
  profileCompleted: true,
  mustChangePassword: false,
  createdAt: Date.now() - 20 * 24 * 60 * 60 * 1000,
  updatedAt: Date.now(),
};

const DEFAULT_TG_PROFILE: TGProfile = {
  uid: 'tg_1',
  loginId: 'rajesh101@tg.com',
  fullName: 'Prof. Rajesh Sharma',
  contactNumber: '9876543210',
  assignedBatchIds: ['batch_2025_29', 'batch_2024_28'],
  createdAt: Date.now() - 20 * 24 * 60 * 60 * 1000,
};

const DEFAULT_STUDENT: UserAccount = {
  uid: 'student_1',
  loginId: 'abc527@sistec.com',
  displayName: 'ABC Sharma',
  role: 'STUDENT',
  accountStatus: 'ACTIVE',
  profileCompleted: true,
  mustChangePassword: false,
  recoveryEmail: 'student.personal@example.com',
  recoveryEmailVerified: true,
  createdAt: Date.now() - 10 * 24 * 60 * 60 * 1000,
  updatedAt: Date.now(),
};

const DEFAULT_STUDENT_PROFILE: StudentProfile = {
  uid: 'student_1',
  loginId: 'abc527@sistec.com',
  fullName: 'ABC Sharma',
  contactNumber: '9876543210',
  branch: 'Artificial Intelligence & Data Science',
  batchId: 'batch_2025_29',
  batchName: '2025 – 29',
  assignedTgUid: 'tg_1',
  assignedTgName: 'Prof. Rajesh Sharma',
  parentContact: '9876543210',
  photoUrl: '/assets/gatepass-reference.jpg',
  photoPath: 'students/student_1/profile_photo.jpg',
  recoveryEmail: 'student.personal@example.com',
  recoveryEmailVerified: true,
  profileCompletedAt: Date.now() - 10 * 24 * 60 * 60 * 1000,
  createdAt: Date.now() - 10 * 24 * 60 * 60 * 1000,
};

export const authService = {
  initDefaults() {
    if (!localStorage.getItem(USERS_KEY)) {
      const users: Record<string, UserAccount> = {
        [DEFAULT_HOD.uid]: DEFAULT_HOD,
        [DEFAULT_TG.uid]: DEFAULT_TG,
        [DEFAULT_STUDENT.uid]: DEFAULT_STUDENT,
      };
      localStorage.setItem(USERS_KEY, JSON.stringify(users));
    }
    if (!localStorage.getItem(TG_PROFILES_KEY)) {
      const tgProfiles: Record<string, TGProfile> = {
        [DEFAULT_TG_PROFILE.uid]: DEFAULT_TG_PROFILE,
      };
      localStorage.setItem(TG_PROFILES_KEY, JSON.stringify(tgProfiles));
    }
    if (!localStorage.getItem(STUDENT_PROFILES_KEY)) {
      const studentProfiles: Record<string, StudentProfile> = {
        [DEFAULT_STUDENT_PROFILE.uid]: DEFAULT_STUDENT_PROFILE,
      };
      localStorage.setItem(STUDENT_PROFILES_KEY, JSON.stringify(studentProfiles));
    }
  },

  getAllUsers(): UserAccount[] {
    this.initDefaults();
    try {
      const data = localStorage.getItem(USERS_KEY);
      return data ? Object.values(JSON.parse(data)) : [];
    } catch {
      return [];
    }
  },

  getAllTGs(): TGProfile[] {
    this.initDefaults();
    try {
      const data = localStorage.getItem(TG_PROFILES_KEY);
      return data ? Object.values(JSON.parse(data)) : [];
    } catch {
      return [];
    }
  },

  /**
   * Authenticate by loginId + password.
   * In dev mode: accepts 'TestPass@2025' for the three default accounts.
   * Returns the authenticated UserAccount or an error string.
   */
  login(loginId: string, password: string): { success: boolean; user?: UserAccount; error?: string } {
    this.initDefaults();
    const trimmedId = loginId.trim().toLowerCase();

    const allUsers = this.getAllUsers();
    const user = allUsers.find((u) => u.loginId.toLowerCase() === trimmedId);

    if (!user) {
      return { success: false, error: 'No account found with this login ID. Please contact HOD.' };
    }

    if (user.accountStatus === 'SUSPENDED') {
      return { success: false, error: 'Your account has been suspended. Please contact HOD.' };
    }

    // Dev / test mode: accept a fixed password for seeded accounts
    const devPassword = 'TestPass@2025';
    const isDevAccount = ['hod_1', 'tg_1', 'student_1'].includes(user.uid);
    const passwordOk = password === devPassword && isDevAccount;

    if (!passwordOk) {
      return { success: false, error: 'Incorrect password. Please try again or contact HOD.' };
    }

    this.setCurrentUser(user);
    return { success: true, user };
  },

  /** Sign out the current user. */
  logout() {
    localStorage.removeItem(CURRENT_USER_KEY);
  },

  getCurrentUser(): UserAccount | null {
    this.initDefaults();
    try {
      const data = localStorage.getItem(CURRENT_USER_KEY);
      return data ? JSON.parse(data) : null;
    } catch {
      return null;
    }
  },

  setCurrentUser(user: UserAccount | null) {
    if (user) {
      localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(CURRENT_USER_KEY);
    }
  },

  getStudentProfile(uid: string): StudentProfile | null {
    this.initDefaults();
    try {
      const data = localStorage.getItem(STUDENT_PROFILES_KEY);
      const profiles = data ? JSON.parse(data) : {};
      return profiles[uid] || null;
    } catch {
      return null;
    }
  },

  saveStudentProfile(profile: StudentProfile) {
    this.initDefaults();
    const data = localStorage.getItem(STUDENT_PROFILES_KEY);
    const profiles = data ? JSON.parse(data) : {};
    profiles[profile.uid] = profile;
    localStorage.setItem(STUDENT_PROFILES_KEY, JSON.stringify(profiles));

    // Update user record profileCompleted flag
    const usersData = localStorage.getItem(USERS_KEY);
    const users = usersData ? JSON.parse(usersData) : {};
    if (users[profile.uid]) {
      users[profile.uid].profileCompleted = true;
      users[profile.uid].displayName = profile.fullName;
      localStorage.setItem(USERS_KEY, JSON.stringify(users));
      this.setCurrentUser(users[profile.uid]);
    }

    auditService.logEvent({
      actorUid: profile.uid,
      actorRole: 'STUDENT',
      actorName: profile.fullName,
      action: 'PROFILE_COMPLETED',
      metadata: { branch: profile.branch, batch: profile.batchName, tg: profile.assignedTgName }
    });
  },

  changePassword(uid: string, _newPasswordHash: string): boolean {
    const usersData = localStorage.getItem(USERS_KEY);
    const users = usersData ? JSON.parse(usersData) : {};
    if (!users[uid]) return false;

    users[uid].mustChangePassword = false;
    users[uid].updatedAt = Date.now();
    localStorage.setItem(USERS_KEY, JSON.stringify(users));
    this.setCurrentUser(users[uid]);

    auditService.logEvent({
      actorUid: uid,
      actorRole: users[uid].role,
      actorName: users[uid].displayName,
      action: 'PASSWORD_CHANGED',
    });

    return true;
  },

  provisionUser(user: UserAccount, studentProfile?: Partial<StudentProfile>, tgProfile?: Partial<TGProfile>) {
    this.initDefaults();
    const usersData = localStorage.getItem(USERS_KEY);
    const users = usersData ? JSON.parse(usersData) : {};
    users[user.uid] = user;
    localStorage.setItem(USERS_KEY, JSON.stringify(users));

    if (user.role === 'STUDENT' && studentProfile) {
      const sData = localStorage.getItem(STUDENT_PROFILES_KEY);
      const profiles = sData ? JSON.parse(sData) : {};
      profiles[user.uid] = {
        uid: user.uid,
        loginId: user.loginId,
        fullName: user.displayName,
        createdAt: Date.now(),
        ...studentProfile
      };
      localStorage.setItem(STUDENT_PROFILES_KEY, JSON.stringify(profiles));
    }

    if (user.role === 'TG' && tgProfile) {
      const tData = localStorage.getItem(TG_PROFILES_KEY);
      const profiles = tData ? JSON.parse(tData) : {};
      profiles[user.uid] = {
        uid: user.uid,
        loginId: user.loginId,
        fullName: user.displayName,
        createdAt: Date.now(),
        ...tgProfile
      };
      localStorage.setItem(TG_PROFILES_KEY, JSON.stringify(profiles));
    }
  }
};

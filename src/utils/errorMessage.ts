interface ParsedDbErrorInfo {
  error?: string;
  operationType?: string;
  path?: string | null;
}

function mapFirebaseAuthCode(code: string): string | null {
  switch (code) {
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
    case 'auth/user-not-found':
    case 'auth/invalid-email':
      return 'Invalid credentials or session details. Please check and try again.';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 8 characters with uppercase, numeric digit, and special character.';
    case 'auth/too-many-requests':
    case 'auth/quota-exceeded':
      return 'Too many attempts in a short time. Please wait a few minutes and try again.';
    case 'auth/network-request-failed':
      return 'Network connection interrupted. Please check your internet connection and try again.';
    case 'auth/requires-recent-login':
      return 'Your session needs recent password verification before making this change.';
    case 'auth/invalid-action-code':
    case 'auth/expired-action-code':
      return 'This verification or reset link has expired or has already been used. Please request a fresh link.';
    case 'auth/email-already-in-use':
      return 'This institutional login ID is already registered.';
    case 'auth/operation-not-allowed':
    case 'auth/admin-restricted-operation':
      return 'This sign-in or verification operation is currently unavailable. Please contact your department administrator.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Please contact the HOD administrator.';
    case 'auth/popup-blocked':
    case 'auth/popup-closed-by-user':
      return 'Verification window was closed before completing. Please try again.';
    default:
      return null;
  }
}

function extractAuthCodeFromString(text: string): string | null {
  const match = text.match(/auth\/[a-z0-9-]+/i);
  return match ? match[0].toLowerCase() : null;
}

function tryParseJsonErrorInfo(text: string): ParsedDbErrorInfo | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as ParsedDbErrorInfo;
    if (parsed && typeof parsed === 'object' && ('error' in parsed || 'operationType' in parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function formatUserErrorMessage(
  error: unknown,
  fallback = 'Something went wrong. Please try again.'
): string {
  const rawCode =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code.trim()
      : '';
  const rawMessage =
    typeof error === 'string'
      ? error.trim()
      : error instanceof Error
        ? error.message.trim()
        : '';

  // Preserve explicit sentinel used by MandatoryPasswordChangeScreen
  if (rawMessage === 'REAUTH_REQUIRED') {
    return rawMessage;
  }

  // 1. Check Firebase Auth error codes directly or embedded inside Error message
  const authCode = rawCode.startsWith('auth/')
    ? rawCode.toLowerCase()
    : extractAuthCodeFromString(rawMessage);
  if (authCode) {
    const mappedAuth = mapFirebaseAuthCode(authCode);
    if (mappedAuth) return mappedAuth;
  }

  // 2. Unwrap JSON diagnostic payload from handleFirestoreError so raw JSON never reaches UI
  const jsonInfo = tryParseJsonErrorInfo(rawMessage);
  const effectiveMessage = jsonInfo?.error ? String(jsonInfo.error).trim() : rawMessage;
  const effectiveLower = effectiveMessage.toLowerCase();
  const opType = (jsonInfo?.operationType || '').toLowerCase();
  const path = (jsonInfo?.path || '').toLowerCase();

  // 3. Map database permission, network, contention, and precondition errors
  if (
    rawCode === 'permission-denied' ||
    effectiveLower.includes('missing or insufficient permissions') ||
    effectiveLower.includes('permission-denied')
  ) {
    if (opType === 'create' && path.includes('gatepassrequests')) {
      return 'Unable to submit your gate pass request right now. Please ensure your student profile is finalized, your assigned TG is active, and you have no pending or active pass.';
    }
    if (opType === 'delete' || path.includes('batches')) {
      return 'Permission denied for this administrative action. Please ensure you are signed in with the authorized HOD account and database security rules are deployed.';
    }
    if (path.includes('studentprofiles') || path.includes('tgprofiles')) {
      return 'Unable to save profile details right now. Please refresh and verify all required fields and your personal recovery email.';
    }
    return 'Permission denied for this operation. Please refresh or sign in again with your authorized account.';
  }

  if (
    rawCode === 'resource-exhausted' ||
    effectiveLower.includes('resource-exhausted') ||
    effectiveLower.includes('resource exhausted') ||
    effectiveLower.includes('quota exceeded')
  ) {
    return 'Service is busy, try again later.';
  }

  if (
    rawCode === 'unavailable' ||
    effectiveLower === 'unavailable' ||
    /\[code=unavailable\]|\bcode[:=]\s*unavailable\b|\(unavailable\)/.test(effectiveLower) ||
    effectiveLower.includes('the client is offline') ||
    effectiveLower.includes('client is offline') ||
    effectiveLower.includes('could not reach cloud') ||
    effectiveLower.includes("backend didn't respond") ||
    effectiveLower.includes('failed to fetch') ||
    effectiveLower.includes('networkerror') ||
    effectiveLower.includes('network error') ||
    effectiveLower.includes('network request failed')
  ) {
    return 'Unable to reach the server right now. Check your internet connection and try again.';
  }

  if (
    rawCode === 'deadline-exceeded' ||
    effectiveLower.includes('deadline-exceeded') ||
    effectiveLower.includes('timed out') ||
    effectiveLower.includes('timeout')
  ) {
    return 'The request took too long to respond. Please try again.';
  }

  if (
    rawCode === 'aborted' ||
    effectiveLower.includes('aborted') ||
    effectiveLower.includes('contention')
  ) {
    return 'Another update occurred at the same time. Please try again.';
  }

  if (
    rawCode === 'failed-precondition' ||
    effectiveLower.includes('failed-precondition') ||
    effectiveLower.includes('requires an index')
  ) {
    return 'The system is finishing a background update. Please wait a moment and try again.';
  }

  if (rawCode === 'not-found' || effectiveLower.includes('no document to update')) {
    return 'The requested record could not be found or was already removed.';
  }

  // 4. Never expose raw JSON or internal Firebase prefix strings
  if (!effectiveMessage || effectiveMessage.startsWith('{') || /^Firebase:\s*Error/i.test(effectiveMessage)) {
    return fallback;
  }

  return effectiveMessage;
}

/**
 * IST Date & Time utilities for SISTec Digital Gate Pass
 * Enforces Asia/Kolkata timezone formatting across all devices.
 */
import { getEstimatedServerNow } from './serverTime';

export function formatIST(dateInput?: number | Date | null): string {
  if (!dateInput) return '—';
  const date = typeof dateInput === 'number' ? new Date(dateInput) : dateInput;
  if (isNaN(date.getTime())) return '—';

  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatISTWithSeconds(dateInput?: number | Date | null): string {
  if (!dateInput) return '—';
  const date = typeof dateInput === 'number' ? new Date(dateInput) : dateInput;
  if (isNaN(date.getTime())) return '—';

  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatTimeOnlyIST(dateInput?: number | Date | null): string {
  if (!dateInput) return '—';
  const date = typeof dateInput === 'number' ? new Date(dateInput) : dateInput;
  if (isNaN(date.getTime())) return '—';

  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatDateOnlyIST(dateInput?: number | Date | null): string {
  if (!dateInput) return '—';
  const date = typeof dateInput === 'number' ? new Date(dateInput) : dateInput;
  if (isNaN(date.getTime())) return '—';

  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/**
 * Calculates remaining seconds until expiration using server-synced clock.
 */
export function getRemainingSeconds(expiresAt?: number | null, nowMs = getEstimatedServerNow()): number {
  if (!expiresAt) return 0;
  const diff = Math.ceil((expiresAt - nowMs) / 1000);
  return diff > 0 ? diff : 0;
}

/**
 * Formats countdown seconds into MM:SS format (e.g., 24:38)
 */
export function formatCountdown(totalSeconds: number): string {
  if (totalSeconds <= 0) return '00:00';
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}


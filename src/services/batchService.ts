import { AcademicBatch } from '../types';
import { auditService } from './auditService';

const BATCH_STORAGE_KEY = 'sistec_batches';

const DEFAULT_BATCHES: AcademicBatch[] = [
  {
    id: 'batch_2025_29',
    name: '2025 – 29',
    academicYear: '2025-2029',
    departmentId: 'First Year Engineering',
    status: 'ACTIVE',
    createdAt: Date.now() - 30 * 24 * 60 * 60 * 1000,
    createdBy: 'hod_1',
  },
  {
    id: 'batch_2024_28',
    name: '2024 – 28',
    academicYear: '2024-2028',
    departmentId: 'Computer Science & Engineering',
    status: 'ACTIVE',
    createdAt: Date.now() - 365 * 24 * 60 * 60 * 1000,
    createdBy: 'hod_1',
  }
];

export const batchService = {
  getBatches(): AcademicBatch[] {
    try {
      const data = localStorage.getItem(BATCH_STORAGE_KEY);
      if (!data) {
        localStorage.setItem(BATCH_STORAGE_KEY, JSON.stringify(DEFAULT_BATCHES));
        return DEFAULT_BATCHES;
      }
      return JSON.parse(data);
    } catch {
      return DEFAULT_BATCHES;
    }
  },

  createBatch(name: string, academicYear: string, departmentId: string, hodUid: string, hodName: string): AcademicBatch {
    const batches = this.getBatches();
    const id = `batch_${name.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now()}`;
    const newBatch: AcademicBatch = {
      id,
      name,
      academicYear,
      departmentId,
      status: 'ACTIVE',
      createdAt: Date.now(),
      createdBy: hodUid,
    };

    batches.push(newBatch);
    localStorage.setItem(BATCH_STORAGE_KEY, JSON.stringify(batches));

    auditService.logEvent({
      actorUid: hodUid,
      actorRole: 'HOD',
      actorName: hodName,
      action: 'BATCH_CREATED',
      metadata: { batchId: id, batchName: name, academicYear }
    });

    return newBatch;
  },

  archiveBatch(batchId: string, hodUid: string, hodName: string): boolean {
    const batches = this.getBatches();
    const batch = batches.find(b => b.id === batchId);
    if (!batch) return false;

    batch.status = 'ARCHIVED';
    localStorage.setItem(BATCH_STORAGE_KEY, JSON.stringify(batches));

    auditService.logEvent({
      actorUid: hodUid,
      actorRole: 'HOD',
      actorName: hodName,
      action: 'BATCH_ARCHIVED',
      metadata: { batchId, batchName: batch.name }
    });

    return true;
  }
};


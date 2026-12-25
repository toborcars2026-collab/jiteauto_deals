import {
  collection,
  addDoc,
  getDocs,
  query,
  orderBy,
  limit,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { auth, db, waitForFirebaseAuthReady } from '../firebase';
import { AdminAuditLogEntry } from '../types';
import { getAdminAuthHeaders } from './adminAuth';

export interface RecordAuditInput {
  action: string;
  status: 'success' | 'failure' | 'warning';
  details: string;
  authMethod?: string;
}

/**
 * Writes an immutable administrator security or operational audit event to Cloud Firestore
 * (via Firebase Web SDK when active, falling back to verified backend endpoint).
 */
export async function recordAdminAuditLog(input: RecordAuditInput): Promise<void> {
  const readyUser = await waitForFirebaseAuthReady();
  const user = readyUser || auth.currentUser;
  if (user) {
    try {
      await addDoc(collection(db, 'admin_audit_logs'), {
        action: input.action.slice(0, 100),
        actorUid: user.uid,
        actorEmail: user.email || '',
        status: input.status,
        details: input.details.slice(0, 500),
        authMethod: input.authMethod || user.providerData?.[0]?.providerId || 'unknown',
        timestamp: serverTimestamp(),
      });
      return;
    } catch (err) {
      console.warn('[Admin Audit Log Notice]:', err instanceof Error ? err.message : String(err));
    }
  }

  try {
    const authHeaders = await getAdminAuthHeaders();
    await fetch('/api/admin-auth?action=record-audit', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({
        action: input.action.slice(0, 100),
        status: input.status,
        details: input.details.slice(0, 500),
        authMethod: input.authMethod || 'password',
      }),
    });
  } catch {
    // Non-blocking audit log fallback
  }
}

/**
 * Fetches server security logs and Cloud Firestore audit logs for verified administrators.
 */
export async function fetchAdminAuditLogs(maxEntries = 50): Promise<AdminAuditLogEntry[]> {
  const results: AdminAuditLogEntry[] = [];
  const readyUser = await waitForFirebaseAuthReady();

  if (readyUser) {
    try {
      const q = query(
        collection(db, 'admin_audit_logs'),
        orderBy('timestamp', 'desc'),
        limit(maxEntries)
      );
      const snap = await getDocs(q);
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        let isoTime = new Date().toISOString();
        if (data.timestamp instanceof Timestamp) {
          isoTime = data.timestamp.toDate().toISOString();
        } else if (typeof data.timestamp === 'string') {
          isoTime = data.timestamp;
        }

        results.push({
          id: docSnap.id,
          action: String(data.action || 'ADMIN_EVENT'),
          actorUid: String(data.actorUid || ''),
          actorEmail: typeof data.actorEmail === 'string' ? data.actorEmail : undefined,
          status: (data.status as AdminAuditLogEntry['status']) || 'success',
          details: String(data.details || ''),
          authMethod: typeof data.authMethod === 'string' ? data.authMethod : undefined,
          timestamp: isoTime,
          source: 'firestore',
        });
      });
    } catch {
      // Non-blocking fallback
    }

    try {
      const authHeaders = await getAdminAuthHeaders();
      if (authHeaders['Authorization'] || authHeaders['x-firebase-id-token']) {
        const res = await fetch('/api/admin-auth?action=security-events', {
          method: 'GET',
          credentials: 'same-origin',
          headers: authHeaders,
          cache: 'no-store',
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.events)) {
            data.events.forEach((ev: any) => {
              results.push({
                id: String(ev.id || `sec_${Math.random().toString(36).slice(2)}`),
                action: String(ev.action || 'SECURITY_EVENT'),
                actorUid: String(ev.ipTag || 'network'),
                actorEmail: typeof ev.actorEmailMasked === 'string' ? ev.actorEmailMasked : undefined,
                status: (ev.status as AdminAuditLogEntry['status']) || 'warning',
                details: String(ev.details || ''),
                authMethod: 'server-security',
                timestamp: String(ev.timestamp || new Date().toISOString()),
                source: 'security-server',
              });
            });
          }
        }
      }
    } catch {
      // Non-blocking fallback
    }

    return results.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }

  if (!readyUser) {
    try {
      const authHeaders = await getAdminAuthHeaders();
      const [auditRes, secRes] = await Promise.all([
        fetch('/api/admin-auth?action=audit-logs', {
          method: 'GET',
          credentials: 'same-origin',
          headers: authHeaders,
          cache: 'no-store',
        }),
        fetch('/api/admin-auth?action=security-events', {
          method: 'GET',
          credentials: 'same-origin',
          headers: authHeaders,
          cache: 'no-store',
        }),
      ]);
      if (auditRes.ok) {
        const data = await auditRes.json();
        if (Array.isArray(data.logs)) {
          data.logs.forEach((ev: any) => {
            results.push({
              id: String(ev.id || `log_${Math.random().toString(36).slice(2)}`),
              action: String(ev.action || 'ADMIN_EVENT'),
              actorUid: String(ev.actorUid || 'admin'),
              actorEmail: typeof ev.actorEmail === 'string' ? ev.actorEmail : undefined,
              status: (ev.status as AdminAuditLogEntry['status']) || 'success',
              details: String(ev.details || ''),
              authMethod: typeof ev.authMethod === 'string' ? ev.authMethod : 'password',
              timestamp: String(ev.timestamp || new Date().toISOString()),
              source: 'firestore',
            });
          });
        }
      }
      if (secRes.ok) {
        const data = await secRes.json();
        if (Array.isArray(data.events)) {
          data.events.forEach((ev: any) => {
            results.push({
              id: String(ev.id || `sec_${Math.random().toString(36).slice(2)}`),
              action: String(ev.action || 'SECURITY_EVENT'),
              actorUid: String(ev.ipHash || 'network'),
              actorEmail: typeof ev.actorEmail === 'string' ? ev.actorEmail : undefined,
              status: (ev.status as AdminAuditLogEntry['status']) || 'warning',
              details: String(ev.details || ''),
              authMethod: 'server-security',
              timestamp: String(ev.timestamp || new Date().toISOString()),
              source: 'security-server',
            });
          });
        }
      }
    } catch {
      // Non-blocking fallback
    }
    return results.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }

  return results;
}

import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  EnvironmentInjector,
  runInInjectionContext
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { Router, RouterModule } from '@angular/router';

import {
  Auth,
  onAuthStateChanged,
  signOut
} from '@angular/fire/auth';

import {
  Firestore,
  doc,
  collection,
  onSnapshot,
  updateDoc,
  query,
  where,
  orderBy,
  writeBatch
} from '@angular/fire/firestore';


interface Task {
  id:            string;
  reportType:    string;
  residentName:  string;
  zone:          string;
  status:        string;
  createdAt:     string;
  reportId?:     string;
  residentEmail?:string;
  uid?:          string;
}

interface Notification {
  id:        string;
  title:     string;
  message:   string;
  type:      string;
  targetUid: string;
  read:      boolean;
  createdAt: string;
  reportId?: string;
  zone?:     string;
  reportType?:string;
}



@Component({
  selector:    'app-collector-dashboard',
  standalone:  true,
  imports:     [CommonModule, RouterModule],
  templateUrl: './collector-dashboard.html',
  styleUrls:   ['./collector-dashboard.css']
})
export class CollectorDashboard implements OnInit, OnDestroy {

  
  private injector  = inject(EnvironmentInjector);
  private auth      = inject(Auth);
  private firestore = inject(Firestore);
  private router    = inject(Router);

  fullname  = '';
  email     = '';
  zone      = '';
  role      = 'Collector';
  photoURL  = '';
  uid       = '';
  status    = '';

  
  totalTasks    = 0;
  pendingTasks  = 0;
  doneTasks     = 0;
  rejectedTasks = 0;

  
  recentTasks: Task[] = [];

  
  notifications:  Notification[] = [];
  unreadCount     = 0;
  showNotifPanel  = false;

  
  showProfileMenu = false;
  loading         = true;

  showToast  = false;
  toastMsg   = '';
  toastType  = 'success';
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  private unsubAuth:    (() => void) | null = null;
  private unsubProfile: (() => void) | null = null;
  private unsubTasks:   (() => void) | null = null;
  private unsubNotifs:  (() => void) | null = null;

  

  ngOnInit(): void {
    
    this.unsubAuth = onAuthStateChanged(this.auth, (user) => {
      if (!user) {
        this.router.navigate(['/collector-login']);
        return;
      }
      this.uid   = user.uid;
      this.email = user.email || '';

      
      this.loadProfile();
      this.loadNotifications();
    });
  }

  ngOnDestroy(): void {
    this.unsubAuth?.();
    this.unsubProfile?.();
    this.unsubTasks?.();
    this.unsubNotifs?.();
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }



  loadProfile(): void {
    this.unsubProfile = runInInjectionContext(this.injector, () => {
      const profileRef = doc(this.firestore, 'collectors', this.uid);

      return onSnapshot(profileRef,
        (snap) => {
          if (snap.exists()) {
            const d      = snap.data() as any;
            this.fullname = d.fullname || d.name || 'Collector';
            this.zone     = d.zone     || d.assignedZone || '';
            this.role     = d.role     || 'Collector';
            this.photoURL = d.photoURL || '';
            this.status   = d.status   || '';
          } else {
            
            this.fullname = this.auth.currentUser?.displayName || 'Collector';
          }

          this.loading = false;

          
          if (!this.unsubTasks) {
            this.loadTasks();
          }
        },
        (err) => {
          console.error('COLLECTOR PROFILE ERROR:', err);
          this.loading = false;
          if (!this.unsubTasks) this.loadTasks();
        }
      );
    });
  }

  

  loadTasks(): void {
    if (!this.fullname) return;   // safety guard

    this.unsubTasks = runInInjectionContext(this.injector, () => {
      const ref = collection(this.firestore, 'collectorTasks');
      const q   = query(
        ref,
        where('assignedCollector', '==', this.fullname),
        orderBy('createdAt', 'desc')
      );

      return onSnapshot(q,
        (snap) => {
          const all: Task[] = snap.docs.map(d => ({
            id:            d.id,
            reportType:    (d.data() as any).reportType    || '',
            residentName:  (d.data() as any).residentName  || '',
            zone:          (d.data() as any).zone          || '',
            status:        (d.data() as any).status        || 'Pending',
            createdAt:     (d.data() as any).createdAt     || '',
            reportId:      (d.data() as any).reportId      || '',
            residentEmail: (d.data() as any).residentEmail || '',
            uid:           (d.data() as any).uid           || ''
          }));

          this.totalTasks    = all.length;
          this.pendingTasks  = all.filter(t => t.status === 'Pending').length;
          this.doneTasks     = all.filter(t => t.status === 'Done' || t.status === 'Completed').length;
          this.rejectedTasks = all.filter(t => t.status === 'Rejected').length;

          
          this.recentTasks = all.slice(0, 5);
        },
        (err) => { console.error('TASKS ERROR:', err); }
      );
    });
  }

  
  loadNotifications(): void {
    this.unsubNotifs = runInInjectionContext(this.injector, () => {
      const ref = collection(this.firestore, 'notifications');

      // Specific notifications for this collector only
      const q = query(
        ref,
        where('targetUid', '==', this.uid),   // ← FIX: was 'uid'
        orderBy('createdAt', 'desc')
      );

      return onSnapshot(q,
        (snap) => {
          this.notifications = snap.docs.map(d => {
            const data = d.data() as any;
            return {
              id:         d.id,
              title:      data.title      || 'Notification',
              message:    data.message    || '',
              type:        data.type      || 'specific',
              targetUid:  data.targetUid  || '',
              read:        data.read      ?? false,
              createdAt:  data.createdAt  || '',
              reportId:   data.reportId   || '',
              zone:        data.zone      || '',
              reportType: data.reportType || ''
            } as Notification;
          });

          // Unread count — drives the bell badge on the topbar
          this.unreadCount = this.notifications.filter(n => !n.read).length;
        },
        (err) => { console.error('NOTIF ERROR:', err); }
      );
    });
  }



  async markAsRead(notif: Notification): Promise<void> {
    if (notif.read) return;
    notif.read = true;  // optimistic
    try {
      await runInInjectionContext(this.injector, async () => {
        const ref = doc(this.firestore, 'notifications', notif.id);
        await updateDoc(ref, { read: true });
      });
    } catch (err) {
      notif.read = false;  // revert on error
      console.error('MARK READ ERROR:', err);
    }
  }

  // ─────────────────────────────────────────────────────────
  //  MARK ALL READ  —  ACID writeBatch
  // ─────────────────────────────────────────────────────────

  async markAllRead(): Promise<void> {
    const unread = this.notifications.filter(n => !n.read);
    if (!unread.length) return;

    unread.forEach(n => n.read = true);  // optimistic

    try {
      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        unread.forEach(n => {
          batch.update(doc(this.firestore, 'notifications', n.id), { read: true });
        });
        await batch.commit();
      });
    } catch (err) {
      unread.forEach(n => n.read = false);  // revert
      console.error('MARK ALL READ ERROR:', err);
    }
  }

  // ─────────────────────────────────────────────────────────
  //  UI TOGGLES
  // ─────────────────────────────────────────────────────────

  toggleNotifPanel(): void {
    this.showNotifPanel  = !this.showNotifPanel;
    this.showProfileMenu = false;
  }

  toggleProfileMenu(): void {
    this.showProfileMenu = !this.showProfileMenu;
    this.showNotifPanel  = false;
  }

  closeAll(): void {
    this.showNotifPanel  = false;
    this.showProfileMenu = false;
  }

  // ─────────────────────────────────────────────────────────
  //  DATE HELPERS
  // ─────────────────────────────────────────────────────────

  private normalizeDate(raw: unknown): string {
    if (raw == null) return '';
    if (typeof raw === 'object' && typeof (raw as any).toDate === 'function')
      return (raw as any).toDate().toISOString();
    if (typeof raw === 'number') return new Date(raw).toISOString();
    if (typeof raw === 'string') return raw.includes('T') ? raw : raw.replace(' ', 'T');
    return '';
  }

  formatDate(raw: unknown): string {
    const iso = this.normalizeDate(raw);
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(raw);
    return d.toLocaleString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric'
    });
  }

  // ─────────────────────────────────────────────────────────
  //  STATUS / ICON HELPERS
  // ─────────────────────────────────────────────────────────

  getStatusClass(status: string): string {
    switch (status?.toLowerCase()) {
      case 'pending':   return 'cd-badge-pending';
      case 'done':
      case 'completed': return 'cd-badge-done';
      case 'rejected':  return 'cd-badge-rejected';
      default:          return '';
    }
  }

  getReportIcon(type: string): string {
    const map: Record<string, string> = {
      'Missed Collection':     '🚛',
      'Illegal Dumping':       '🚯',
      'Overflowing Trash Bin': '🗑️',
      'Uncollected Garbage':   '♻️',
      'Damaged Trash Bin':     '🔧',
      'Others':                '📋'
    };
    return map[type] || '📋';
  }

  // ─────────────────────────────────────────────────────────
  //  TOAST
  // ─────────────────────────────────────────────────────────

  toast(msg: string, type: 'success' | 'error'): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastMsg  = msg;
    this.toastType = type;
    this.showToast = true;
    this.toastTimer = setTimeout(() => { this.showToast = false; }, 3500);
  }

  // ─────────────────────────────────────────────────────────
  //  NAVIGATION
  // ─────────────────────────────────────────────────────────

  goTasks(): void { this.router.navigate(['/tasks']); }

  // ─────────────────────────────────────────────────────────
  //  LOGOUT
  // ─────────────────────────────────────────────────────────

  async logout(): Promise<void> {
    try {
      await signOut(this.auth);
      this.router.navigate(['/collector-login']);
    } catch (err) {
      console.error('LOGOUT ERROR:', err);
    }
  }
}
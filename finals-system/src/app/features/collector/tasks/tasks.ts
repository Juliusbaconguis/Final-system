import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  EnvironmentInjector,
  runInInjectionContext
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';

import {
  Auth,
  signOut
} from '@angular/fire/auth';

import {
  Firestore,
  doc,
  collection,
  onSnapshot,
  query,
  where,
  orderBy,
  writeBatch
} from '@angular/fire/firestore';

// ================= INTERFACES =================

interface CollectorTask {
  id:                string;
  assignedCollector: string;
  residentName:      string;
  residentEmail:     string;
  reportType:        string;
  zone:              string;
  status:            string;
  createdAt:         string;
  doneAt?:           string;
  rejectedAt?:       string;
  note?:             string;
  uid?:              string;
  reportId?:         string;
  evidencePhoto?:    string;   // ← base64 evidence photo
}

// ── Notification interface ──
// Matches what admin-collectors.ts writeBatch writes:
//   type:      'specific'
//   targetUid: collector.uid
// Same pattern as resident-dashboard.ts loadSpecificNotifications()

interface CollectorNotification {
  id:           string;
  type:         string;
  targetUid:    string;
  title:        string;
  message:      string;
  status?:      string;
  reportType?:  string;
  zone?:        string;
  reportId?:    string;
  evidencePhoto?: string;   // ← photo sent to resident notification
  read:         boolean;
  createdAt:    string;
}

// ================= COMPONENT =================

@Component({
  selector: 'app-collector-tasks',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './tasks.html',
  styleUrl: './tasks.css'
})
export class CollectorTasks implements OnInit, OnDestroy {

  // ================= INJECT =================

  private injector  = inject(EnvironmentInjector);
  private auth      = inject(Auth);
  private firestore = inject(Firestore);
  private router    = inject(Router);

  // ================= COLLECTOR INFO =================

  fullName = 'Collector';
  zone     = '';
  uid      = '';

  // ================= TASKS =================

  tasks:         CollectorTask[] = [];
  filteredTasks: CollectorTask[] = [];
  loading        = true;

  // ================= FILTER =================

  activeFilter = 'All';
  filters      = ['All', 'Pending', 'Done', 'Rejected'];

  // ================= STATS =================

  totalTasks    = 0;
  pendingTasks  = 0;
  doneTasks     = 0;
  rejectedTasks = 0;

  // ================= NOTIFICATIONS =================

  notifications:   CollectorNotification[] = [];
  unreadNotifCount = 0;
  showNotifPanel   = false;

  // ================= MODALS =================

  selectedTask:  CollectorTask | null = null;
  showTaskModal  = false;

  showNoteModal  = false;
  noteAction     = '';
  noteText       = '';
  pendingTask:   CollectorTask | null = null;

  showConfirmModal  = false;
  confirmTitle      = '';
  confirmMessage    = '';
  confirmProcessing = false;
  confirmAction: (() => Promise<void>) | null = null;

  // ================= EVIDENCE PHOTO MODAL =================
  // Opens before mark done — collector must upload a photo
  // as evidence before the task can be completed.

  showEvidenceModal  = false;
  evidenceBase64     = '';       // base64 string of selected photo
  evidencePreview    = '';       // data URL for <img> preview
  evidenceUploading  = false;
  evidencePendingTask: CollectorTask | null = null;

  // ================= LIGHTBOX =================
  // Shows full-size evidence photo when resident clicks
  // the photo in their notification panel.

  showLightbox    = false;
  lightboxPhotoUrl = '';

  // ================= PROCESSING =================

  isProcessing = false;

  // ================= TOAST =================

  showToast  = false;
  toastMsg   = '';
  toastType  = 'success';
  private toastTimer: any;

  // ================= UNSUBSCRIBE =================

  private unsubProfile: (() => void) | null = null;
  private unsubTasks:   (() => void) | null = null;
  private unsubNotifs:  (() => void) | null = null;

  // ================= INIT =================

  ngOnInit(): void {
    const user = this.auth.currentUser;
    if (!user) {
      this.router.navigate(['/collector-login']);
      return;
    }
    this.uid = user.uid;
    this.loadProfile();
  }

  // ================= LOAD PROFILE =================

  loadProfile(): void {
    runInInjectionContext(this.injector, () => {
      const profileRef = doc(this.firestore, 'collectors', this.uid);
      this.unsubProfile = onSnapshot(
        profileRef,
        (snap) => {
          if (snap.exists()) {
            const d = snap.data() as any;
            this.fullName = d.fullName || d.assignedCollector || 'Collector';
            this.zone     = d.zone     || '';
          }
          this.loadTasks();
          this.loadNotifications();
        },
        (err) => {
          console.error('PROFILE ERROR:', err);
          this.loadTasks();
          this.loadNotifications();
        }
      );
    });
  }

  // ================= LOAD TASKS =================

  loadTasks(): void {
    runInInjectionContext(this.injector, () => {
      const tasksRef   = collection(this.firestore, 'collectorTasks');
      const tasksQuery = query(
        tasksRef,
        where('assignedCollector', '==', this.fullName),
        orderBy('createdAt', 'asc')
      );
      this.unsubTasks = onSnapshot(
        tasksQuery,
        (snapshot) => {
          runInInjectionContext(this.injector, () => {
            this.tasks = snapshot.docs.map(d => ({
              id: d.id,
              ...d.data()
            })) as CollectorTask[];
            this.updateStats();
            this.applyFilter();
            this.loading = false;
            if (this.selectedTask) {
              const updated = this.tasks.find(t => t.id === this.selectedTask!.id);
              if (updated) this.selectedTask = updated;
            }
          });
        },
        (err) => {
          console.error('TASKS ERROR:', err);
          this.loading = false;
        }
      );
    });
  }

  // ================= LOAD NOTIFICATIONS =================

  loadNotifications(): void {
    if (!this.uid) return;
    if (this.unsubNotifs) {
      this.unsubNotifs();
      this.unsubNotifs = null;
    }
    runInInjectionContext(this.injector, () => {
      const notifRef = collection(this.firestore, 'notifications');
      const q = query(
        notifRef,
        where('type',      '==', 'specific'),
        where('targetUid', '==', this.uid),
        orderBy('createdAt', 'desc')
      );
      this.unsubNotifs = onSnapshot(
        q,
        (snapshot) => {
          this.notifications = snapshot.docs.map(d => ({
            id: d.id,
            ...(d.data() as any)
          })) as CollectorNotification[];
          this.unreadNotifCount = this.notifications.filter(n => !n.read).length;
        },
        (err) => { console.error('COLLECTOR NOTIF ERROR:', err); }
      );
    });
  }

  // ================= NOTIFICATION PANEL =================

  toggleNotifPanel(): void  { this.showNotifPanel = !this.showNotifPanel; }
  closeNotifPanel(): void   { this.showNotifPanel = false; }

  formatNotifDate(createdAt: string): string {
    if (!createdAt) return '';
    const d = new Date(createdAt);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true
    });
  }

  // ================= LIGHTBOX =================
  // Opens full-size photo when resident clicks evidence photo
  // in their notification panel.

  openLightbox(url: string): void {
    if (!url) return;
    this.lightboxPhotoUrl = url;
    this.showLightbox     = true;
  }

  closeLightbox(): void {
    this.showLightbox     = false;
    this.lightboxPhotoUrl = '';
  }

  // ================= STATS =================

  updateStats(): void {
    this.totalTasks    = this.tasks.length;
    this.pendingTasks  = this.tasks.filter(t => t.status === 'Pending').length;
    this.doneTasks     = this.tasks.filter(t => t.status === 'Done').length;
    this.rejectedTasks = this.tasks.filter(t => t.status === 'Rejected').length;
  }

  // ================= FILTER =================

  setFilter(f: string): void {
    this.activeFilter = f;
    this.applyFilter();
  }

  applyFilter(): void {
    this.filteredTasks = this.activeFilter === 'All'
      ? this.tasks
      : this.tasks.filter(t => t.status === this.activeFilter);
  }

  tasksTrackBy(_: number, task: CollectorTask): string { return task.id; }

  // ================= VIEW TASK MODAL =================

  viewTask(task: CollectorTask): void {
    this.selectedTask  = task;
    this.showTaskModal = true;
  }

  closeTaskModal(): void {
    this.selectedTask  = null;
    this.showTaskModal = false;
  }

  // ================= MARK DONE FLOW =================
  // Step 1: ask for note (existing flow)
  // Step 2: open evidence photo modal  ← NEW
  // Step 3: confirm modal
  // Step 4: commit batch

  askMarkDone(task: CollectorTask): void {
    this.pendingTask   = task;
    this.noteAction    = 'done';
    this.noteText      = '';
    this.showNoteModal = true;
  }

  askReject(task: CollectorTask): void {
    this.pendingTask   = task;
    this.noteAction    = 'reject';
    this.noteText      = '';
    this.showNoteModal = true;
  }

  // After note modal — if done, open evidence modal instead of confirm
  submitNote(): void {
    if (!this.pendingTask) return;

    if (this.noteAction === 'done') {
      // Close note modal, open evidence photo modal
      this.closeNoteModal();
      this.evidencePendingTask = this.pendingTask;
      this.evidenceBase64      = '';
      this.evidencePreview     = '';
      this.showEvidenceModal   = true;
    } else {
      // Reject flow — go straight to confirm
      this.openConfirm(
        'Reject Task',
        'Are you sure you want to reject this task?',
        async () => { await this.rejectTask(this.pendingTask!); }
      );
      this.closeNoteModal();
    }
  }

  closeNoteModal(): void {
    this.showNoteModal = false;
    this.noteText      = '';
    this.noteAction    = '';
  }

  // ================= EVIDENCE PHOTO MODAL =================

  // Called when collector selects a photo from device
  onEvidenceSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (!input.files || !input.files[0]) return;

    const file   = input.files[0];
    const reader = new FileReader();

    reader.onload = (e) => {
      const result          = e.target?.result as string;
      this.evidencePreview  = result;       // full data URL for preview
      this.evidenceBase64   = result;       // store full data URL (base64)
    };

    reader.readAsDataURL(file);
  }

  // Collector clicks "Submit Evidence" — opens confirm modal
  submitEvidence(): void {
    if (!this.evidenceBase64 || !this.evidencePendingTask) return;
    this.openConfirm(
      'Mark as Done',
      `Confirm that you have completed the task for ${this.evidencePendingTask.residentName || 'this resident'}? Your photo evidence will be sent to the resident.`,
      async () => { await this.markDone(this.evidencePendingTask!); }
    );
    this.closeEvidenceModal();
  }

  closeEvidenceModal(): void {
    this.showEvidenceModal   = false;
    this.evidenceBase64      = '';
    this.evidencePreview     = '';
    this.evidencePendingTask = null;
  }

  // ================= MARK DONE =================
  // ACID writeBatch:
  // Op1 — update collectorTasks/{id}  status → Done + evidencePhoto
  // Op2 — update reports/{reportId}   status → Completed (if linked)
  // Op3 — write notification to resident with evidencePhoto
  //        so resident can see + click the photo in their notif panel

  async markDone(task: CollectorTask): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      await runInInjectionContext(this.injector, async () => {
        const batch   = writeBatch(this.firestore);
        const taskRef = doc(this.firestore, 'collectorTasks', task.id);

        batch.update(taskRef, {
          status:        'Done',
          doneAt:        new Date().toISOString(),
          note:          this.noteText.trim() || '',
          evidencePhoto: this.evidenceBase64  || ''   // ← save evidence
        });

        if (task.reportId) {
          const reportRef = doc(this.firestore, 'reports', task.reportId);
          batch.update(reportRef, {
            status:      'Completed',
            completedAt: new Date().toISOString()
          });
        }

        if (task.uid) {
          const notifRef = doc(collection(this.firestore, 'notifications'));
          batch.set(notifRef, {
            type:          'specific',
            targetUid:     task.uid,
            reportId:      task.reportId   || '',
            reportType:    task.reportType || 'General',
            zone:          task.zone       || '',
            title:         'Task Completed ✅',
            message:       `Your ${task.reportType} concern in ${task.zone} has been resolved by our collector. Photo evidence is attached.`,
            status:        'Completed',
            evidencePhoto: this.evidenceBase64 || '',  // ← sent to resident
            read:          false,
            createdAt:     new Date().toISOString()
          });
        }

        await batch.commit();
      });

      // Clear evidence after commit
      this.evidenceBase64 = '';
      this.closeTaskModal();
      this.toast('Task marked as done. Evidence sent to resident.', 'success');

    } catch (err) {
      console.error('MARK DONE ERROR:', err);
      this.toast('Failed to update task. Try again.', 'error');
    } finally {
      this.isProcessing = false;
    }
  }

  // ================= REJECT TASK =================

  async rejectTask(task: CollectorTask): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      await runInInjectionContext(this.injector, async () => {
        const batch   = writeBatch(this.firestore);
        const taskRef = doc(this.firestore, 'collectorTasks', task.id);

        batch.update(taskRef, {
          status:     'Rejected',
          rejectedAt: new Date().toISOString(),
          note:       this.noteText.trim() || ''
        });

        if (task.uid) {
          const notifRef = doc(collection(this.firestore, 'notifications'));
          batch.set(notifRef, {
            type:       'specific',
            targetUid:  task.uid,
            reportId:   task.reportId   || '',
            reportType: task.reportType || 'General',
            zone:       task.zone       || '',
            title:      'Task Update',
            message:    `Your ${task.reportType} concern in ${task.zone} could not be completed at this time. Please contact the barangay.`,
            status:     'Rejected',
            read:       false,
            createdAt:  new Date().toISOString()
          });
        }

        await batch.commit();
      });

      this.closeTaskModal();
      this.toast('Task rejected.', 'error');

    } catch (err) {
      console.error('REJECT ERROR:', err);
      this.toast('Failed to reject task. Try again.', 'error');
    } finally {
      this.isProcessing = false;
    }
  }

  // ================= CONFIRM MODAL =================

  openConfirm(
    title:   string,
    message: string,
    action:  () => Promise<void>
  ): void {
    this.confirmTitle     = title;
    this.confirmMessage   = message;
    this.confirmAction    = action;
    this.showConfirmModal = true;
  }

  async runConfirm(): Promise<void> {
    if (!this.confirmAction) return;
    this.confirmProcessing = true;
    try {
      await this.confirmAction();
    } finally {
      this.confirmProcessing = false;
      this.closeConfirm();
    }
  }

  closeConfirm(): void {
    this.showConfirmModal  = false;
    this.confirmTitle      = '';
    this.confirmMessage    = '';
    this.confirmAction     = null;
    this.confirmProcessing = false;
  }

  // ================= FORMAT DATE =================

  formatDate(raw: any): string {
    if (!raw) return '—';
    const d = new Date(raw);
    if (isNaN(d.getTime())) return String(raw);
    return d.toLocaleString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true
    });
  }

  // ================= STATUS CLASS =================

  getStatusClass(status: string): string {
    switch ((status || '').toLowerCase()) {
      case 'pending':  return 'ct-badge-pending';
      case 'done':     return 'ct-badge-done';
      case 'rejected': return 'ct-badge-rejected';
      default:         return '';
    }
  }

  // ================= REPORT ICON =================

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

  // ================= TOAST =================

  toast(msg: string, type: 'success' | 'error'): void {
    clearTimeout(this.toastTimer);
    this.toastMsg  = msg;
    this.toastType = type;
    this.showToast = true;
    this.toastTimer = setTimeout(() => { this.showToast = false; }, 3500);
  }

  // ================= NAVIGATION =================

  goDashboard(): void { this.router.navigate(['/collector-dashboard']); }

  async logout(): Promise<void> {
    try {
      await signOut(this.auth);
      this.router.navigate(['/collector-login']);
    } catch (err) { console.error('LOGOUT ERROR:', err); }
  }

  // ================= DESTROY =================

  ngOnDestroy(): void {
    if (this.unsubProfile) this.unsubProfile();
    if (this.unsubTasks)   this.unsubTasks();
    if (this.unsubNotifs)  this.unsubNotifs();
    clearTimeout(this.toastTimer);
  }
}
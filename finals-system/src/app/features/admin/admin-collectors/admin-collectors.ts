import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  EnvironmentInjector,
  runInInjectionContext
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { FormsModule }  from '@angular/forms';
import { RouterModule, Router } from '@angular/router';

import {
  Firestore,
  collection,
  onSnapshot,
  query,
  orderBy,
  doc,
  writeBatch
} from '@angular/fire/firestore';



interface Report {
  id:                string;
  residentName:      string;
  fullName:          string;
  email:             string;
  reportType:        string;
  zone:              string;
  status:            string;
  createdAt:         string;
  assignedCollector: string;
  taskAssigned:      boolean;
  uid:               string;
  proofImage?:       string;
}

interface Collector {
  id:       string;
  fullName: string;
  email:    string;
}


@Component({
  selector:    'app-admin-collectors',
  standalone:  true,
  imports:     [CommonModule, FormsModule, RouterModule],
  templateUrl: './admin-collectors.html',
  styleUrls:   ['./admin-collectors.css']
})
export class AdminCollectors implements OnInit, OnDestroy {

  
  private injector  = inject(EnvironmentInjector);
  private router    = inject(Router);
  private firestore = inject(Firestore);

  
  reports:    Report[]    = [];
  collectors: Collector[] = [];

  loading           = true;
  loadingCollectors = true;

  
  selectedCollectors = new Map<string, string>();
  assigningMap       = new Map<string, boolean>();

  
  showPopup    = false;
  popupMessage = '';
  popupType    = '';
  private popupTimeout: ReturnType<typeof setTimeout> | null = null;

  
  private unsubReports:    (() => void) | null = null;
  private unsubCollectors: (() => void) | null = null;

  

  ngOnInit(): void {
    this.loadReports();
    this.loadCollectors();
  }

  ngOnDestroy(): void {
    this.unsubReports?.();
    this.unsubCollectors?.();
    if (this.popupTimeout) clearTimeout(this.popupTimeout);
  }

  

  private normalizeDate(raw: unknown): string {
    if (raw == null) return '';
    if (typeof raw === 'object' && typeof (raw as any).toDate === 'function')
      return (raw as any).toDate().toISOString();
    if (typeof raw === 'number')
      return new Date(raw).toISOString();
    if (typeof raw === 'string')
      return raw.includes('T') ? raw : raw.replace(' ', 'T');
    return '';
  }

  formatDate(raw: unknown): string {
    const iso = this.normalizeDate(raw);
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(raw);
    return d.toLocaleString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true
    });
  }

  

  loadReports(): void {
    this.unsubReports = runInInjectionContext(this.injector, () => {

      const ref = collection(this.firestore, 'reports');
      const q   = query(ref, orderBy('createdAt', 'desc'));

      return onSnapshot(q,
        (snapshot) => {
          this.reports = snapshot.docs.map(docSnap => {
            const d = docSnap.data() as any;
            return {
              id:                docSnap.id,
              residentName:      d.residentName      || d.fullName     || '',
              fullName:          d.fullName          || d.residentName || '',
              email:             d.email             ?? '',
              reportType:        d.reportType        ?? '',
              zone:              d.zone              ?? '',
              status:            d.status            ?? '',
              uid:               d.uid               ?? '',
              proofImage:        d.proofImage        ?? '',
              assignedCollector: d.assignedCollector ?? '',
              taskAssigned:      d.taskAssigned      ?? false,
              createdAt:         this.normalizeDate(d.createdAt)
            } as Report;
          });
          this.loading = false;
        },
        (err) => {
          console.error('REPORTS ERROR:', err);
          this.loading = false;
        }
      );
    });
  }

  

  loadCollectors(): void {
    this.unsubCollectors = runInInjectionContext(this.injector, () => {

      const ref = collection(this.firestore, 'collectors');

      return onSnapshot(ref,
        (snapshot) => {
          this.collectors = snapshot.docs.map(docSnap => {
            const d = docSnap.data() as any;
            return {
              id:       docSnap.id,
              fullName: d.fullname || d.name || 'Unknown Collector',
              email:    d.email ?? ''
            } as Collector;
          });
          this.loadingCollectors = false;
        },
        (err) => {
          console.error('COLLECTORS ERROR:', err);
          this.loadingCollectors = false;
        }
      );
    });
  }

  

  getSelected(reportId: string): string          { return this.selectedCollectors.get(reportId) || ''; }
  setSelected(reportId: string, v: string): void { this.selectedCollectors.set(reportId, v); }
  isAssigning(reportId: string): boolean         { return this.assigningMap.get(reportId) ?? false; }


  trackById(_i: number, item: { id: string }): string { return item.id; }


  async assignTask(report: Report): Promise<void> {

    
    if (report.status !== 'Pending') {
      this.showPopupMessage(
        `Cannot assign — report is already ${report.status}.`,
        'error'
      );
      return;
    }

    const selected = this.getSelected(report.id);

    if (!selected?.trim()) {
      this.showPopupMessage('Please select a collector first.', 'error');
      return;
    }

    if (this.isAssigning(report.id)) return;

    this.assigningMap.set(report.id, true);

    try {

      await runInInjectionContext(this.injector, async () => {

        const reportRef = doc(this.firestore, 'reports', report.id);
        const taskRef   = doc(collection(this.firestore, 'collectorTasks'));
        const notifRef  = doc(collection(this.firestore, 'notifications'));

        const batch = writeBatch(this.firestore);

        // Op 1: update report
        // status → 'Assigned'
        // assignedCollector → collector's fullName (from Firestore)
        // taskAssigned → true

        batch.update(reportRef, {
          assignedCollector: selected,
          taskAssigned:      true,
          status:            'Assigned',
          assignedDate:      new Date().toISOString()
        });

        // Op 2: create collectorTasks doc
        // Collector main page listens to this collection
        // and shows new tasks assigned to them

        batch.set(taskRef, {
          reportId:          report.id,
          residentName:      report.residentName || report.fullName || '',
          residentEmail:     report.email        ?? '',
          reportType:        report.reportType   ?? '',
          zone:              report.zone         ?? '',
          uid:               report.uid          ?? '',
          assignedCollector: selected,
          status:            'Pending',
          createdAt:         new Date().toISOString()
        });

        // Op 3: specific notification for resident
        // type: 'specific' — resident-dashboard.ts filters by this
        // targetUid: report.uid — only that resident sees it
        // title/message shows collector name assigned

        batch.set(notifRef, {
          type:         'specific',
          targetUid:    report.uid                 ?? '',
          reportId:     report.id                  ?? '',
          residentName: report.residentName || report.fullName || '',
          reportType:   report.reportType   || 'General',
          zone:         report.zone         || 'Unknown Zone',
          title:        'Collector Assigned',
          message:      `A collector (${selected}) has been assigned to your ${report.reportType || 'waste'} report in ${report.zone || 'your zone'}. They will attend to it shortly.`,
          status:       'Assigned',
          read:         false,
          createdAt:    new Date().toISOString()
        });

        await batch.commit();

      });

      // Clear dropdown for this row after success
      this.selectedCollectors.delete(report.id);

      this.showPopupMessage(
        `${selected} assigned successfully. Resident notified.`,
        'success'
      );

    } catch (err) {
      console.error('ASSIGN TASK ERROR:', err);
      this.showPopupMessage('Assignment failed. Please try again.', 'error');
    } finally {
      this.assigningMap.set(report.id, false);
    }

  }

  // ─────────────────────────────────────────────────────────
  //  STAT HELPERS
  // ─────────────────────────────────────────────────────────

  getPendingCount():  number { return this.reports.filter(r => r.status?.toLowerCase() === 'pending').length;  }
  getAssignedCount(): number { return this.reports.filter(r => r.status?.toLowerCase() === 'assigned').length; }

  // ─────────────────────────────────────────────────────────
  //  REPORT TYPE ICON
  // ─────────────────────────────────────────────────────────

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
  //  STATUS CLASS
  // ─────────────────────────────────────────────────────────

  getStatusClass(status: string): string {
    switch (status?.toLowerCase()) {
      case 'completed': return 'badge-completed';
      case 'rejected':  return 'badge-rejected';
      case 'pending':   return 'badge-pending';
      case 'assigned':  return 'badge-assigned';
      default:          return '';
    }
  }

  // ─────────────────────────────────────────────────────────
  //  POPUP
  // ─────────────────────────────────────────────────────────

  showPopupMessage(message: string, type: string): void {
    if (this.popupTimeout) clearTimeout(this.popupTimeout);
    this.popupMessage = message;
    this.popupType    = type;
    this.showPopup    = true;
    this.popupTimeout = setTimeout(() => { this.showPopup = false; }, 3000);
  }

  // ─────────────────────────────────────────────────────────
  //  NAVIGATION
  // ─────────────────────────────────────────────────────────

  goDashboard():     void { this.router.navigate(['/admin-dashboard']);     }
  goResidents():     void { this.router.navigate(['/admin-residents']);     }
  goReports():       void { this.router.navigate(['/admin-reports']);       }
  goSchedules():     void { this.router.navigate(['/admin-schedule']);      }
  goAnnouncements(): void { this.router.navigate(['/admin-announcements']); }
  goProfile():       void { this.router.navigate(['/admin-profile']);       }
  goSettings():      void { this.router.navigate(['/admin-settings']);      }

}
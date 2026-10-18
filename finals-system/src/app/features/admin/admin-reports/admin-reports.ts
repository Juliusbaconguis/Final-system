import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  EnvironmentInjector,
  runInInjectionContext
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { RouterModule, Router } from '@angular/router';

import {
  Firestore,
  collection,
  doc,
  onSnapshot,
  query,
  orderBy,
  writeBatch
} from '@angular/fire/firestore';



interface Report {
  id:                 string;
  residentName:       string;
  reportType:         string;
  description:        string;
  zone:               string;
  status:             string;
  createdAt:          string;
  uid:                string;
  proofImage?:        string;
  assignedCollector?: string;
  assignedDate?:      string;
  collectorEmail?:    string;
  collectorUID?:      string;
  taskAssigned?:      boolean;
}

interface UserProfile {
  uid:      string;
  fullName: string;
  photoURL: string;
  zone:     string;
  email:    string;
}

interface Toast {
  id:      number;
  type:    'success' | 'error' | 'info';
  title:   string;
  message: string;
}



@Component({
  selector:    'app-admin-reports',
  standalone:  true,
  imports:     [CommonModule, RouterModule],
  templateUrl: './admin-reports.html',
  styleUrls:   ['./admin-reports.css']
})
export class AdminReports implements OnInit, OnDestroy {

 
  private injector  = inject(EnvironmentInjector);
  private router    = inject(Router);
  private firestore = inject(Firestore);

  
  reports:        Report[] = [];
  pendingCount   = 0;
  approvedCount  = 0;   
  completedCount = 0;  
  rejectedCount  = 0;
  assignedCount  = 0;
  loading        = true;

  
  activeFilter = 'all';

  get filteredReports(): Report[] {
    if (this.activeFilter === 'all') return this.reports;
    return this.reports.filter(
      r => r.status?.toLowerCase() === this.activeFilter
    );
  }

  
  private usersMap = new Map<string, UserProfile>();

  
  selectedReport:  Report | null = null;
  showReportModal  = false;
  showImagePreview = false;

  
  isProcessing = false;

  
  toasts: Toast[] = [];
  private toastCounter = 0;

  
  private unsubReports: (() => void) | null = null;
  private unsubUsers:   (() => void) | null = null;

  

  ngOnInit():    void { this.loadUsers(); }
  ngOnDestroy(): void { this.unsubReports?.(); this.unsubUsers?.(); }


  showToast(type: Toast['type'], title: string, message: string): void {
    const id = ++this.toastCounter;
    this.toasts.push({ id, type, title, message });
    setTimeout(() => {
      this.toasts = this.toasts.filter(t => t.id !== id);
    }, 3500);
  }

  dismissToast(id: number): void {
    this.toasts = this.toasts.filter(t => t.id !== id);
  }

  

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
      month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true
    });
  }

  

  loadUsers(): void {
    this.unsubUsers = runInInjectionContext(this.injector, () => {
      const ref = collection(this.firestore, 'users');
      return onSnapshot(ref, (snap) => {
        this.usersMap.clear();
        snap.docs.forEach(d => {
          const data = d.data() as any;
          if (data.role?.toLowerCase() === 'resident') {
            this.usersMap.set(d.id, {
              uid:      d.id,
              fullName: data.fullName  || data.username || 'Unknown Resident',
              photoURL: data.photoURL  || '',
              zone:     data.zone      || '',
              email:    data.email     || ''
            });
          }
        });
        if (!this.unsubReports) this.loadReports();
        else                    this.enrichReports();
      }, err => console.error('USERS ERROR:', err));
    });
  }

  

  loadReports(): void {
    this.unsubReports = runInInjectionContext(this.injector, () => {
      const ref = collection(this.firestore, 'reports');
      const q   = query(ref, orderBy('createdAt', 'desc'));

      return onSnapshot(q,
        (snap) => {
          this.reports = snap.docs.map(d => {
            const data = d.data() as any;
            
            const status: string = data.status || 'Pending';

            return {
              id:                d.id,
              residentName:      data.residentName      || '',
              reportType:        data.reportType        || '',
              description:       data.description       || '',
              zone:              data.zone              || '',
              status,
              uid:               data.uid               || '',
              proofImage:        data.proofImage        || '',
              assignedCollector: data.assignedCollector || '',
              assignedDate:      this.normalizeDate(data.assignedDate),
              collectorEmail:    data.collectorEmail    || '',
              collectorUID:      data.collectorUID      || '',
              taskAssigned:      data.taskAssigned      ?? false,
              createdAt:         this.normalizeDate(data.createdAt)
            } as Report;
          });

          this.enrichReports();
          this.updateCounts();
          this.loading = false;
        },
        err => {
          console.error('REPORTS ERROR:', err);
          this.loading = false;
        }
      );
    });
  }

  

  private enrichReports(): void {
    this.reports = this.reports.map(r => {
      const user = this.usersMap.get(r.uid);
      if (!user) return r;
      return {
        ...r,
        residentName: r.residentName?.trim() ? r.residentName : user.fullName,
        zone:         r.zone?.trim()         ? r.zone         : user.zone
      };
    });
  }

  

  private updateCounts(): void {
    const s = (status: string) =>
      this.reports.filter(r => r.status?.toLowerCase() === status).length;
    this.pendingCount   = s('pending');
    this.approvedCount  = s('approved');
    this.assignedCount  = s('assigned');
    this.completedCount = s('completed');
    this.rejectedCount  = s('rejected');
  }

  

  trackById(_i: number, r: Report): string { return r.id; }

  
  setFilter(filter: string): void { this.activeFilter = filter; }

  
  viewReport(report: Report): void {
    this.selectedReport   = report;
    this.showReportModal  = true;
    this.showImagePreview = false;
  }

  closeReportModal(): void {
    this.selectedReport   = null;
    this.showReportModal  = false;
    this.showImagePreview = false;
  }

  openImagePreview():  void { this.showImagePreview = true;  }
  closeImagePreview(): void { this.showImagePreview = false; }

  

  async approveReport(report: Report): Promise<void> {
    if (!report.id || !report.uid || this.isProcessing) return;
    this.isProcessing = true;
    try {
      await this.commitStatusUpdate(
        report,
        'Approved',                                 // ← 'Approved', not 'Completed'
        'Report Approved',
        `Your ${report.reportType || 'waste'} report for ${report.zone || 'your zone'} has been approved by the admin. A collector will be assigned shortly.`
      );
      this.closeReportModal();
      this.showToast('success', 'Report Approved', `${report.residentName || 'Resident'} has been notified.`);
    } catch (e) {
      console.error('APPROVE ERROR:', e);
      this.showToast('error', 'Action Failed', 'Could not approve the report. Try again.');
    } finally {
      this.isProcessing = false;
    }
  }

  

  async rejectReport(report: Report): Promise<void> {
    if (!report.id || !report.uid || this.isProcessing) return;
    this.isProcessing = true;
    try {
      await this.commitStatusUpdate(
        report,
        'Rejected',
        'Report Rejected',
        `Your ${report.reportType || 'waste'} report for ${report.zone || 'your zone'} could not be processed at this time. Please contact the barangay office.`
      );
      this.closeReportModal();
      this.showToast('info', 'Report Rejected', `${report.residentName || 'Resident'} has been notified.`);
    } catch (e) {
      console.error('REJECT ERROR:', e);
      this.showToast('error', 'Action Failed', 'Could not reject the report. Try again.');
    } finally {
      this.isProcessing = false;
    }
  }

  

  private commitStatusUpdate(
    report: Report, status: string, title: string, message: string
  ): Promise<void> {
    return runInInjectionContext(this.injector, async () => {
      const reportRef = doc(this.firestore, 'reports', report.id);
      const notifRef  = doc(collection(this.firestore, 'notifications'));
      const batch     = writeBatch(this.firestore);

      batch.update(reportRef, { status });

      batch.set(notifRef, {
        type:         'specific',
        targetUid:    report.uid           || '',
        reportId:     report.id            || '',
        residentName: report.residentName  || '',
        reportType:   report.reportType    || 'General',
        zone:         report.zone          || 'Unknown Zone',
        title,
        message,
        status,
        read:         false,
        createdAt:    new Date().toISOString()
      });

      await batch.commit();
    });
  }

  

  getStatusClass(status: string): string {
    switch (status?.toLowerCase()) {
      case 'approved':  return 'badge-approved';
      case 'completed': return 'badge-completed';
      case 'rejected':  return 'badge-rejected';
      case 'pending':   return 'badge-pending';
      case 'assigned':  return 'badge-assigned';
      default:          return 'badge-default';
    }
  }

 

  goDashboard():     void { this.router.navigate(['/admin-dashboard']);     }
  goToResidents():   void { this.router.navigate(['/admin-residents']);     }
  goToCollectors():  void { this.router.navigate(['/admin-collectors']);    }
  goToSchedules():   void { this.router.navigate(['/admin-schedule']);      }
  goAnnouncements(): void { this.router.navigate(['/admin-announcements']); }
  goProfile():       void { this.router.navigate(['/admin-profile']);       }
  goSettings():      void { this.router.navigate(['/admin-settings']);      }
}
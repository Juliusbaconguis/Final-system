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
import { RouterModule, Router } from '@angular/router';

import {
  Firestore,
  collection,
  doc,
  onSnapshot,
  query,
  orderBy,
  writeBatch,
  deleteDoc,
  addDoc,
  updateDoc
} from '@angular/fire/firestore';

// ================= INTERFACES =================

interface Schedule {
  id:        string;
  zone:      string;
  date:      string;       // "2026-05-11" (YYYY-MM-DD for input)
  time:      string;       // "8:00 AM"
  type:      string;       // Biodegradable | Non-Biodegradable | Recyclable | Hazardous
  note:      string;
  month:     string;       // "May"
  year:      string;       // "2026"
  createdAt: string;
  updatedAt: string;
}

interface ScheduleForm {
  zone:  string;
  date:  string;
  time:  string;
  type:  string;
  note:  string;
}

// ================= COMPONENT =================

@Component({
  selector: 'app-admin-schedule',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './admin-schedule.html',
  styleUrls: ['./admin-schedule.css']
})

export class AdminSchedule implements OnInit, OnDestroy {

  // ================= INJECTOR =================

  private injector  = inject(EnvironmentInjector);
  private router    = inject(Router);
  private firestore = inject(Firestore);

  // ================= DATA =================

  schedules: Schedule[] = [];
  loading = true;

  // ================= ZONES =================

  zones = ['Zone 1','Zone 2','Zone 3','Zone 4','Zone 5','Zone 6'];

  // ================= WASTE TYPES =================

  wasteTypes = [
    'Biodegradable',
    'Non-Biodegradable',
    'Recyclable',
    'Hazardous'
  ];

  // ================= FORM =================

  showForm     = false;
  isEditing    = false;
  editingId    = '';
  isSubmitting = false;

  form: ScheduleForm = {
    zone: '',
    date: '',
    time: '8:00 AM',
    type: '',
    note: ''
  };

  // ================= DELETE =================

  showDeleteConfirm = false;
  deletingId        = '';
  deletingSchedule: Schedule | null = null;
  isDeleting        = false;

  // ================= FILTER =================

  filterZone = 'All';
  filterType = 'All';

  // ================= POPUP =================

  showPopup    = false;
  popupMessage = '';
  popupType: 'success' | 'error' = 'success';
  private popupTimer: ReturnType<typeof setTimeout> | null = null;

  // ================= UNSUBSCRIBE =================

  private unsubSchedules: (() => void) | null = null;

  // ================= INIT =================

  ngOnInit(): void {
    this.loadSchedules();
  }

  // ================= LOAD SCHEDULES =================
  // Collection: 'schedules'
  // Ordered by date asc — soonest first
  // onSnapshot = residents see changes instantly
  // Both callbacks wrapped in runInInjectionContext

  loadSchedules(): void {

    runInInjectionContext(this.injector, () => {

      const schedulesRef   = collection(this.firestore, 'schedules');
      const schedulesQuery = query(schedulesRef, orderBy('date', 'asc'));

      this.unsubSchedules = onSnapshot(

        schedulesQuery,

        (snapshot) => {

          runInInjectionContext(this.injector, () => {

            this.schedules = snapshot.docs.map(docSnap => {

              const d = docSnap.data() as any;

              return {
                id:        docSnap.id,
                zone:      d.zone      ?? '',
                date:      d.date      ?? '',
                time:      d.time      ?? '',
                type:      d.type      ?? '',
                note:      d.note      ?? '',
                month:     d.month     ?? '',
                year:      d.year      ?? '',
                createdAt: d.createdAt ?? '',
                updatedAt: d.updatedAt ?? ''
              } as Schedule;

            });

            this.loading = false;

          });

        },

        (error) => {
          console.error('SCHEDULES ERROR:', error);
          this.loading = false;
        }

      );

    });

  }

  // ================= FILTERED SCHEDULES =================

  get filteredSchedules(): Schedule[] {
    return this.schedules.filter(s => {
      const zoneMatch = this.filterZone === 'All' || s.zone === this.filterZone;
      const typeMatch = this.filterType === 'All' || s.type === this.filterType;
      return zoneMatch && typeMatch;
    });
  }

  // ================= OPEN FORM (ADD) =================

  openAddForm(): void {
    this.isEditing = false;
    this.editingId = '';
    this.form = { zone: '', date: '', time: '8:00 AM', type: '', note: '' };
    this.showForm = true;
  }

  // ================= OPEN FORM (EDIT) =================

  openEditForm(schedule: Schedule): void {
    this.isEditing = true;
    this.editingId = schedule.id;
    this.form = {
      zone: schedule.zone,
      date: schedule.date,
      time: schedule.time,
      type: schedule.type,
      note: schedule.note
    };
    this.showForm = true;
  }

  // ================= CLOSE FORM =================

  closeForm(): void {
    this.showForm  = false;
    this.isEditing = false;
    this.editingId = '';
  }

  // ================= SUBMIT FORM =================
  // ACID via writeBatch:
  //   Op 1 — add/update schedule in 'schedules'
  //   Op 2 — write zone-specific notification in 'notifications'
  //           type: 'schedule'
  //           zone: form.zone  ← ONLY residents of this zone receive it
  //
  // Resident-dashboard listens to:
  //   where('type', '==', 'schedule') + where('zone', '==', this.zone)
  // So only residents whose zone matches will see the notification.
  //
  // Edit mode also sends a notification so residents know schedule changed.

  async submitForm(): Promise<void> {

    if (!this.form.zone || !this.form.date || !this.form.time || !this.form.type) {
      this.showPopupMsg('Please fill in all required fields.', 'error');
      return;
    }

    if (this.isSubmitting) return;

    this.isSubmitting = true;

    try {

      await runInInjectionContext(this.injector, async () => {

        const dateObj     = new Date(this.form.date + 'T00:00:00');
        const month       = dateObj.toLocaleString('en-US', { month: 'long' });
        const year        = dateObj.getFullYear().toString();
        const displayDate = this.formatDate(this.form.date);
        const now         = new Date().toISOString();

        const batch = writeBatch(this.firestore);

        // ── Op 1: Schedule document ──

        const schedulePayload = {
          zone:      this.form.zone,
          date:      this.form.date,
          time:      this.form.time,
          type:      this.form.type,
          note:      this.form.note.trim(),
          month,
          year,
          updatedAt: now
        };

        if (this.isEditing && this.editingId) {

          const schedRef = doc(this.firestore, 'schedules', this.editingId);
          batch.update(schedRef, schedulePayload);

        } else {

          const schedRef = doc(collection(this.firestore, 'schedules'));
          batch.set(schedRef, { ...schedulePayload, createdAt: now });

        }

        // ── Op 2: Zone-specific notification ──
        // type: 'schedule' — resident-dashboard queries this
        // zone: form.zone  — ONLY residents of this zone receive it
        // Firestore composite index required:
        //   notifications: type ASC + zone ASC + createdAt DESC

        const notifRef = doc(collection(this.firestore, 'notifications'));

        batch.set(notifRef, {
          type:      'schedule',
          zone:      this.form.zone,
          title:     this.isEditing
                       ? `📅 Schedule Updated — ${this.form.zone}`
                       : `📅 New Collection Schedule — ${this.form.zone}`,
          message:   `${this.form.type} waste collection on ${displayDate} at ${this.form.time}.`
                       + (this.form.note ? ` Note: ${this.form.note}` : ''),
          date:      this.form.date,
          time:      this.form.time,
          wasteType: this.form.type,
          read:      false,
          createdAt: now
        });

        await batch.commit();

      });

      this.closeForm();

      this.showPopupMsg(
        this.isEditing
          ? 'Schedule updated. Residents notified.'
          : 'Schedule added. Residents notified.',
        'success'
      );

    } catch (error) {
      console.error('SUBMIT SCHEDULE ERROR:', error);
      this.showPopupMsg('Failed to save schedule. Please try again.', 'error');
    } finally {
      this.isSubmitting = false;
    }

  }

  // ================= CONFIRM DELETE =================

  confirmDelete(schedule: Schedule): void {
    this.deletingId        = schedule.id;
    this.deletingSchedule  = schedule;
    this.showDeleteConfirm = true;
  }

  cancelDelete(): void {
    this.deletingId        = '';
    this.deletingSchedule  = null;
    this.showDeleteConfirm = false;
  }

  // ================= DELETE SCHEDULE =================

  async deleteSchedule(): Promise<void> {

    if (!this.deletingId || this.isDeleting) return;

    this.isDeleting = true;

    try {

      await runInInjectionContext(this.injector, async () => {
        const schedRef = doc(this.firestore, 'schedules', this.deletingId);
        await deleteDoc(schedRef);
      });

      this.showPopupMsg('Schedule deleted.', 'success');
      this.cancelDelete();

    } catch (error) {
      console.error('DELETE SCHEDULE ERROR:', error);
      this.showPopupMsg('Failed to delete schedule.', 'error');
    } finally {
      this.isDeleting = false;
    }

  }

  // ================= FORMAT DATE =================
  // "2026-05-11" → "Monday, May 11, 2026"

  formatDate(raw: string): string {
    if (!raw) return '—';
    const d = new Date(raw + 'T00:00:00');
    if (isNaN(d.getTime())) return raw;
    return d.toLocaleDateString('en-US', {
      weekday: 'long',
      year:    'numeric',
      month:   'long',
      day:     'numeric'
    });
  }

  // ================= TYPE CLASS =================

  getTypeClass(type: string): string {
    switch ((type || '').toLowerCase()) {
      case 'biodegradable':     return 'type-bio';
      case 'non-biodegradable': return 'type-nonbio';
      case 'recyclable':        return 'type-recycle';
      case 'hazardous':         return 'type-hazard';
      default:                  return '';
    }
  }

  // ================= POPUP =================

  showPopupMsg(message: string, type: 'success' | 'error'): void {
    if (this.popupTimer) clearTimeout(this.popupTimer);
    this.popupMessage = message;
    this.popupType    = type;
    this.showPopup    = true;
    this.popupTimer   = setTimeout(() => {
      this.showPopup  = false;
      this.popupTimer = null;
    }, 3000);
  }

  // ================= NAVIGATION =================

  goDashboard():     void { this.router.navigate(['/admin-dashboard']);     }
  goToResidents():   void { this.router.navigate(['/admin-residents']);     }
  goToReports():     void { this.router.navigate(['/admin-reports']);       }
  goToCollectors():  void { this.router.navigate(['/admin-collectors']);    }
  goAnnouncements(): void { this.router.navigate(['/admin-announcements']); }
  goProfile():       void { this.router.navigate(['/admin-profile']);       }
  goSettings():      void { this.router.navigate(['/admin-settings']);      }

  // ================= DESTROY =================

  ngOnDestroy(): void {
    if (this.unsubSchedules) this.unsubSchedules();
    if (this.popupTimer)     clearTimeout(this.popupTimer);
  }

}
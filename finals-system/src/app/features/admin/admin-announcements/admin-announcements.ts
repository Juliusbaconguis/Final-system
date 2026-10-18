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
import { Router }       from '@angular/router';

import {
  Firestore,
  collection,
  addDoc,
  onSnapshot,
  deleteDoc,
  doc,
  query,
  orderBy
} from '@angular/fire/firestore';



interface Announcement {
  id:        string;
  title:     string;
  message:   string;
  createdAt: string;
}


@Component({
  selector: 'app-admin-announcements',
  standalone: true,
  imports: [ CommonModule, FormsModule ],
  templateUrl: './admin-announcements.html',
  styleUrls: ['./admin-announcements.css']
})

export class AdminAnnouncements
implements OnInit, OnDestroy {

  

  private injector  = inject(EnvironmentInjector);
  private router    = inject(Router);
  private firestore = inject(Firestore);

  

  announcements: Announcement[] = [];

  title   = '';
  message = '';

  isPosting   = false;
  showSuccess = false;
  successMessage = '';

 
  private unsubAnnouncements: (() => void) | null = null;

  

  ngOnInit(): void {
    this.loadAnnouncements();
  }

  

  private normalizeDate(raw: any): string {
    if (raw == null) return '';
    if (typeof raw === 'object' && typeof raw.toDate === 'function')
      return raw.toDate().toISOString();
    if (typeof raw === 'number')
      return new Date(raw).toISOString();
    if (typeof raw === 'string')
      return raw.includes('T') ? raw : raw.replace(' ', 'T');
    return String(raw);
  }

  formatDate(raw: any): string {
    const iso = this.normalizeDate(raw);
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(raw);
    return d.toLocaleString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true
    });
  }

  

  loadAnnouncements(): void {

    runInInjectionContext(this.injector, () => {

      const announcementsRef   = collection(this.firestore, 'announcements');
      const announcementsQuery = query(announcementsRef, orderBy('createdAt', 'desc'));

      this.unsubAnnouncements = onSnapshot(

        announcementsQuery,

        (snapshot) => {

          this.announcements = snapshot.docs.map(docItem => {

            const d = docItem.data() as any;

            return {
              id:        docItem.id,
              title:     d.title   || '',
              message:   d.message || '',
              // Normalize — handles old number epoch + new ISO string
              createdAt: this.normalizeDate(d.createdAt)
            } as Announcement;

          });

        },

        (error) => {
          console.error('ANNOUNCEMENTS ERROR:', error);
        }

      );

    });

  }

  

  async postAnnouncement(): Promise<void> {

    if (!this.title.trim() || !this.message.trim()) {
      alert('Please complete all fields');
      return;
    }

    if (this.isPosting) return;

    this.isPosting = true;

    try {

      await runInInjectionContext(this.injector, async () => {

        const announcementsRef = collection(this.firestore, 'announcements');

        

        await addDoc(announcementsRef, {
          type:      'announcement',
          uid:       'admin',
          title:     this.title.trim(),
          message:   this.message.trim(),
          read:      false,
          createdAt: new Date().toISOString()
        });

      });

      this.successMessage = 'Announcement posted successfully';
      this.showSuccess    = true;

      setTimeout(() => {
        this.showSuccess = false;
      }, 3000);

      this.title   = '';
      this.message = '';

    } catch (error) {

      console.error('POST ANNOUNCEMENT ERROR:', error);
      alert('Error posting announcement. Please try again.');

    } finally {

      this.isPosting = false;

    }

  }

  

  async deleteAnnouncement(id: string): Promise<void> {

    const confirmDelete = confirm('Delete this announcement?');

    if (!confirmDelete) return;

    try {

      await runInInjectionContext(this.injector, async () => {

        await deleteDoc(doc(this.firestore, 'announcements', id));

      });

    } catch (error) {

      console.error('DELETE ANNOUNCEMENT ERROR:', error);
      alert('Failed to delete announcement.');

    }

  }

 

  goDashboard():  void { this.router.navigate(['/admin-dashboard']);     }
  goResidents():  void { this.router.navigate(['/admin-residents']);     }
  goCollectors(): void { this.router.navigate(['/admin-collectors']);    }
  goReports():    void { this.router.navigate(['/admin-reports']);       }
  goSchedules():  void { this.router.navigate(['/admin-schedule']);      }
  goSettings():   void { this.router.navigate(['/admin-settings']);      }
  goProfile():    void { this.router.navigate(['/admin-profile']);       }

  // ================= DESTROY =================

  ngOnDestroy(): void {
    if (this.unsubAnnouncements) this.unsubAnnouncements();
  }

}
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
  onSnapshot
} from '@angular/fire/firestore';

// ================= INTERFACE =================

interface Resident {
  id: string;
  fullName: string;
  username: string;
  email: string;
  zone: string;
  gender: string;
  photoURL: string;
  role: string;
}

// ================= COMPONENT =================

@Component({
  selector: 'app-admin-residents',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule
  ],
  templateUrl: './admin-residents.html',
  styleUrls: ['./admin-residents.css']
})

export class AdminResidents implements OnInit, OnDestroy {

  // ================= INJECTOR =================

  private injector  = inject(EnvironmentInjector);
  private router    = inject(Router);
  private firestore = inject(Firestore);

  // ================= DATA =================

  residents: Resident[] = [];

  totalResidents = 0;

  loading = true;

  // ================= UNSUBSCRIBE =================

  private unsubscribeResidents: (() => void) | null = null;

  // ================= INIT =================

  ngOnInit(): void {

    this.loadResidents();

  }

  // ================= LOAD RESIDENTS =================
  // Listens to 'users' collection in realtime
  // Filters only role === 'resident'
  // Explicitly maps each field — no spread undefined risk

  loadResidents(): void {

    runInInjectionContext(this.injector, () => {

      const usersRef = collection(
        this.firestore,
        'users'
      );

      this.unsubscribeResidents =
        onSnapshot(

          usersRef,

          (snapshot) => {

            const all = snapshot.docs.map(docItem => {

              const d = docItem.data() as any;

              return {
                id:       docItem.id,
                fullName: d.fullName  ?? d.username ?? 'Unknown',
                username: d.username  ?? '',
                email:    d.email     ?? '',
                zone:     d.zone      ?? '',
                gender:   d.gender    ?? '',
                photoURL: d.photoURL  ?? '',
                role:     d.role      ?? ''
              } as Resident;

            });

            this.residents =
              all.filter(
                user => user.role.toLowerCase() === 'resident'
              );

            this.totalResidents =
              this.residents.length;

            this.loading = false;

          },

          (error) => {

            console.error('RESIDENTS ERROR:', error);

            this.loading = false;

          }

        );

    });

  }

  // ================= NAVIGATION =================

  goDashboard():     void { this.router.navigate(['/admin-dashboard']);     }
  goToReports():     void { this.router.navigate(['/admin-reports']);       }
  goToCollectors():  void { this.router.navigate(['/admin-collectors']);    }
  goToSchedules():   void { this.router.navigate(['/admin-schedule']);      }
  goAnnouncements(): void { this.router.navigate(['/admin-announcements']); }
  goProfile():       void { this.router.navigate(['/admin-profile']);       }
  goSettings():      void { this.router.navigate(['/admin-settings']);      }

  // ================= DESTROY =================

  ngOnDestroy(): void {

    if (this.unsubscribeResidents) {
      this.unsubscribeResidents();
    }

  }

}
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
  onSnapshot,
  query,
  orderBy
} from '@angular/fire/firestore';



interface Report {
  id: string;
  residentName: string;
  reportType: string;
  description: string;
  zone: string;
  status: string;
  createdAt: string;
  uid: string;
  proofImage?: string;
  assignedCollector?: string;
}

interface User {
  id: string;
  role: string;
  fullName?: string;
}



@Component({
  selector: 'app-admin-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule
  ],
  templateUrl: './admin-dashboard.html',
  styleUrls: ['./admin-dashboard.css']
})

export class AdminDashboard
implements OnInit, OnDestroy {

  

  private injector =
    inject(EnvironmentInjector);

  private router =
    inject(Router);

  private firestore =
    inject(Firestore);

  

  totalResidents = 0;

  activeCollectors = 0;

  pendingReports = 0;

  latestSchedule = 'No Schedule Update';

  

  notifications: Report[] = [];

  showNotifications = false;

  

  showPopup = false;

  popupMessage = '';

  private lastPopupReportId: string | null = null;

  

  private unsubscribeResidents: (() => void) | null = null;

  private unsubscribeCollectors: (() => void) | null = null;

  private unsubscribeReports: (() => void) | null = null;

  private unsubscribeSchedules: (() => void) | null = null;

  private popupTimer: ReturnType<typeof setTimeout> | null = null;

  

  ngOnInit(): void {

    this.loadResidents();

    this.loadCollectors();

    this.loadReports();

    this.loadSchedules();

  }

  

  loadResidents(): void {

    runInInjectionContext(
      this.injector,
      () => {

        const usersRef =
          collection(
            this.firestore,
            'users'
          );

        this.unsubscribeResidents =
          onSnapshot(

            usersRef,

            (snapshot) => {

              const users =
                snapshot.docs.map(
                  (docItem) => ({
                    id: docItem.id,
                    ...docItem.data()
                  } as User)
                );

              this.totalResidents =
                users.filter(
                  (user) =>
                    user.role &&
                    user.role.toLowerCase() === 'resident'
                ).length;

            },

            (error) => {

              console.error(
                'RESIDENTS ERROR:',
                error
              );

            }

          );

      }
    );

  }

  

  loadCollectors(): void {

    runInInjectionContext(
      this.injector,
      () => {

        const collectorsRef =
          collection(
            this.firestore,
            'collectors'
          );

        this.unsubscribeCollectors =
          onSnapshot(

            collectorsRef,

            (snapshot) => {

              this.activeCollectors =
                snapshot.docs.length;

            },

            (error) => {

              console.error(
                'COLLECTORS ERROR:',
                error
              );

            }

          );

      }
    );

  }

  

  loadReports(): void {

    runInInjectionContext(
      this.injector,
      () => {

        const reportsRef =
          collection(
            this.firestore,
            'reports'
          );

        const reportsQuery = query(

          reportsRef,

          orderBy('createdAt', 'desc')

        );

        this.unsubscribeReports =
          onSnapshot(

            reportsQuery,

            (snapshot) => {

              const allReports: Report[] =
                snapshot.docs.map(
                  (docItem) => ({
                    id: docItem.id,
                    ...docItem.data()
                  } as Report)
                );

              

              const pendingReports =
                allReports.filter(
                  (report) =>
                    report.status &&
                    report.status.toLowerCase() === 'pending'
                );

              this.pendingReports =
                pendingReports.length;

              this.notifications =
                pendingReports;

              

              if (pendingReports.length > 0) {

                const latest = pendingReports[0];

                if (latest.id !== this.lastPopupReportId) {

                  this.lastPopupReportId = latest.id;

                  this.popupMessage =
                    `${latest.residentName} submitted a report`;

                  this.showPopup = true;

                  // Clear any existing timer before starting new one

                  if (this.popupTimer) {
                    clearTimeout(this.popupTimer);
                  }

                  this.popupTimer = setTimeout(() => {

                    this.showPopup = false;

                  }, 4000);

                }

              }

            },

            (error) => {

              console.error(
                'REPORTS ERROR:',
                error
              );

            }

          );

      }
    );

  }

  

  loadSchedules(): void {

    runInInjectionContext(
      this.injector,
      () => {

        const schedulesRef =
          collection(
            this.firestore,
            'schedules'
          );

        this.unsubscribeSchedules =
          onSnapshot(

            schedulesRef,

            (snapshot) => {

              this.latestSchedule =
                snapshot.docs.length > 0
                  ? 'Schedule Updated'
                  : 'No Schedule Update';

            },

            (error) => {

              console.error(
                'SCHEDULES ERROR:',
                error
              );

            }

          );

      }
    );

  }

  

  toggleNotifications(): void {

    this.showNotifications =
      !this.showNotifications;

  }

  

  goToResidents(): void {

    this.router.navigate([
      '/admin-residents'
    ]);

  }

  goToCollectors(): void {

    this.router.navigate([
      '/admin-collectors'
    ]);

  }

  goToReports(): void {

    this.router.navigate([
      '/admin-reports'
    ]);

  }

  goToSchedules(): void {

    this.router.navigate([
      '/admin-schedule'
    ]);

  }

  goAnnouncements(): void {

    this.router.navigate([
      '/admin-announcements'
    ]);

  }

  goProfile(): void {

    this.router.navigate([
      '/admin-profile'
    ]);

  }

  goSettings(): void {

    this.router.navigate([
      '/admin-settings'
    ]);

  }

  

  ngOnDestroy(): void {

    if (this.unsubscribeResidents) {
      this.unsubscribeResidents();
    }

    if (this.unsubscribeCollectors) {
      this.unsubscribeCollectors();
    }

    if (this.unsubscribeReports) {
      this.unsubscribeReports();
    }

    if (this.unsubscribeSchedules) {
      this.unsubscribeSchedules();
    }

    if (this.popupTimer) {
      clearTimeout(this.popupTimer);
    }

  }

}
import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  EnvironmentInjector,
  runInInjectionContext
} from '@angular/core';

import { CommonModule } from '@angular/common';

import { Router } from '@angular/router';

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
  orderBy,
  where
} from '@angular/fire/firestore';



interface Announcement {
  id: string;
  type: 'announcement';
  title: string;
  message: string;
  createdAt: string;
  uid: string;
  read: boolean;
}

interface SpecificNotification {
  id: string;
  type: 'specific';
  targetUid: string;
  reportId: string;
  residentName: string;
  title: string;
  message: string;
  status: string;
  read: boolean;
  createdAt: string;
}

type NotificationItem = Announcement | SpecificNotification;

interface UserProfile {
  fullName: string;
  username: string;
  email: string;
  zone: string;
  gender: string;
  photoURL: string;
  role: string;
}



@Component({
  standalone: true,
  imports: [CommonModule],
  templateUrl: './resident-dashboard.html',
  styleUrls: ['./resident-dashboard.css']
})

export class ResidentDashboard
implements OnInit, OnDestroy {

  

  private injector =
    inject(EnvironmentInjector);

  private router =
    inject(Router);

  private auth =
    inject(Auth);

  private firestore =
    inject(Firestore);

  

  fullName = 'Resident';

  username = 'resident';

  email = '';

  zone = '';

  gender = '';

  photoURL = '';

  uid = '';

  

  showProfileMenu = false;

  showNotifications = false;

  showLearnMore = false;

  
  announcements: Announcement[] = [];

  
  specificNotifications: SpecificNotification[] = [];

  
  notifications: NotificationItem[] = [];

  unreadCount = 0;

  

  private unsubscribeUser: (() => void) | null = null;

  private unsubscribeAnnouncements: (() => void) | null = null;

  private unsubscribeSpecific: (() => void) | null = null;

  

  ngOnInit(): void {

    const user =
      this.auth.currentUser;

    if (!user) {

      this.router.navigate([
        '/login'
      ]);

      return;

    }

    this.uid = user.uid;

    this.loadUserProfile();

    
    this.loadAnnouncements();

  }

 

  loadUserProfile(): void {

    const user =
      this.auth.currentUser;

    if (!user) return;

    runInInjectionContext(
      this.injector,
      () => {

        const userRef = doc(
          this.firestore,
          'users',
          user.uid
        );

        this.unsubscribeUser =
          onSnapshot(

            userRef,

            (snapshot) => {

              if (snapshot.exists()) {

                const data =
                  snapshot.data() as UserProfile;

                this.fullName =
                  data.fullName || 'Resident';

                this.username =
                  data.username || 'resident';

                this.email =
                  data.email ||
                  user.email ||
                  '';

                this.zone =
                  data.zone || '';

                this.gender =
                  data.gender || '';

                this.photoURL =
                  data.photoURL || '';

                
                this.loadSpecificNotifications();

              }

            },

            (error) => {

              console.error(
                'USER PROFILE ERROR:',
                error
              );

            }

          );

      }
    );

  }

  

  loadAnnouncements(): void {

    runInInjectionContext(
      this.injector,
      () => {

        const announcementsRef =
          collection(
            this.firestore,
            'announcements'
          );

        const announcementsQuery = query(

          announcementsRef,

          orderBy('createdAt', 'desc')

        );

        this.unsubscribeAnnouncements =
          onSnapshot(

            announcementsQuery,

            (snapshot) => {

              this.announcements =
                snapshot.docs.map(
                  (docItem) => ({
                    id: docItem.id,
                    type: 'announcement' as const,
                    read: false,
                    ...docItem.data()
                  } as Announcement)
                );

              this.mergeAndSortNotifications();

            },

            (error) => {

              console.error(
                'ANNOUNCEMENTS ERROR:',
                error
              );

            }

          );

      }
    );

  }

  

  loadSpecificNotifications(): void {

    if (!this.uid) return;

    if (this.unsubscribeSpecific) {
      this.unsubscribeSpecific();
    }

    runInInjectionContext(
      this.injector,
      () => {

        const notifRef =
          collection(
            this.firestore,
            'notifications'
          );

        const specificQuery = query(

          notifRef,

          where('type', '==', 'specific'),

          where('targetUid', '==', this.uid),

          orderBy('createdAt', 'desc')

        );

        this.unsubscribeSpecific =
          onSnapshot(

            specificQuery,

            (snapshot) => {

              this.specificNotifications =
                snapshot.docs.map(
                  (docItem) => ({
                    id: docItem.id,
                    ...docItem.data()
                  } as SpecificNotification)
                );

              this.mergeAndSortNotifications();

            },

            (error) => {

              console.error(
                'SPECIFIC NOTIFICATION ERROR:',
                error
              );

            }

          );

      }
    );

  }

  

  mergeAndSortNotifications(): void {

    const combined: NotificationItem[] = [
      ...this.announcements,
      ...this.specificNotifications
    ];

    combined.sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );

    this.notifications = combined;

    this.unreadCount =
      this.notifications.filter(
        (n) => n.read === false
      ).length;

  }

  

  toggleProfileMenu(): void {

    this.showProfileMenu =
      !this.showProfileMenu;

    this.showNotifications = false;

  }

  

  toggleNotifications(): void {

    this.showNotifications =
      !this.showNotifications;

    this.showProfileMenu = false;

    
    if (this.showNotifications) {
      this.markAllRead();
    }

  }

  

  private markAllRead(): void {

    this.announcements = this.announcements.map(n => ({
      ...n, read: true
    }));

    this.specificNotifications = this.specificNotifications.map(n => ({
      ...n, read: true
    }));

    this.notifications = this.notifications.map(n => ({
      ...n, read: true
    }));

    this.unreadCount = 0;

  }

  

  openLearnMore(): void {

    this.showLearnMore = true;

  }

  closeLearnMore(): void {

    this.showLearnMore = false;

  }

 

  goReport(): void {

    this.router.navigate([
      '/report'
    ]);

  }

  goGuide(): void {

    this.router.navigate([
      '/guide'
    ]);

  }

  goSchedule(): void {

    this.router.navigate([
      '/schedule'
    ]);

  }

  goProfile(): void {

    this.router.navigate([
      '/profile'
    ]);

  }

  

  async logout(): Promise<void> {

    try {

      await signOut(this.auth);

      this.router.navigate([
        '/login'
      ]);

    } catch (error) {

      console.error(
        'LOGOUT ERROR:',
        error
      );

    }

  }

  

  ngOnDestroy(): void {

    if (this.unsubscribeUser) {
      this.unsubscribeUser();
    }

    if (this.unsubscribeAnnouncements) {
      this.unsubscribeAnnouncements();
    }

    if (this.unsubscribeSpecific) {
      this.unsubscribeSpecific();
    }

  }

}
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

import { Auth } from '@angular/fire/auth';

import {
  Firestore,
  doc,
  collection,
  onSnapshot,
  query,
  orderBy,
  where
} from '@angular/fire/firestore';



interface Schedule {
  id:    string;
  zone:  string;
  date:  string;
  time:  string;
  type:  string;
  note:  string;
  month: string;
  year:  string;
}


@Component({
  standalone: true,
  imports: [CommonModule],
  templateUrl: './schedule.html',
  styleUrls: ['./schedule.css']
})

export class schedule implements OnInit, OnDestroy {

  

  private injector  = inject(EnvironmentInjector);
  private router    = inject(Router);
  private auth      = inject(Auth);
  private firestore = inject(Firestore);

  

  fullName = 'Resident';
  zone     = '';
  uid      = '';

  

  allSchedules:  Schedule[] = [];
  mySchedules:   Schedule[] = [];
  loadingSchedules = true;

  

  activeModal  = '';
  selectedSched: schedule | null = null;

  
  tips = [
    {
      icon:  '🗑️',
      title: 'Prepare Early',
      text:  'Put your garbage outside before the collection time so collectors can see it easily.'
    },
    {
      icon:  '♻️',
      title: 'Segregate Properly',
      text:  'Separate biodegradable, non-biodegradable, recyclable, and hazardous waste.'
    },
    {
      icon:  '📦',
      title: 'Secure Your Waste',
      text:  'Tie garbage bags properly to avoid scattered waste, bad smell, and pests.'
    },
    {
      icon:  '🚫',
      title: 'Avoid Hazardous Mixing',
      text:  'Do not mix batteries, glass, sharp objects, or chemicals with regular waste.'
    }
  ];

  

  private unsubUser:      (() => void) | null = null;
  private unsubSchedules: (() => void) | null = null;

  

  ngOnInit(): void {

    const user = this.auth.currentUser;

    if (!user) {
      this.router.navigate(['/login']);
      return;
    }

    this.uid = user.uid;

    this.loadUser();
    this.loadAllSchedules();

  }



  loadUser(): void {

    const user = this.auth.currentUser;
    if (!user) return;

    runInInjectionContext(this.injector, () => {

      const userRef = doc(this.firestore, 'users', user.uid);

      this.unsubUser = onSnapshot(

        userRef,

        (snap) => {

          runInInjectionContext(this.injector, () => {

            if (snap.exists()) {

              const data = snap.data() as any;

              this.fullName = data.fullName || data.username || 'Resident';
              this.zone     = data.zone     || '';

              
              this.filterMySchedules();

            }

          });

        },

        (error) => {
          console.error('USER ERROR:', error);
        }

      );

    });

  }

  

  loadAllSchedules(): void {

    runInInjectionContext(this.injector, () => {

      const schedulesRef   = collection(this.firestore, 'schedules');
      const schedulesQuery = query(schedulesRef, orderBy('date', 'asc'));

      this.unsubSchedules = onSnapshot(

        schedulesQuery,

        (snapshot) => {

          runInInjectionContext(this.injector, () => {

            this.allSchedules = snapshot.docs.map(docSnap => {

              const d = docSnap.data() as any;

              return {
                id:    docSnap.id,
                zone:  d.zone  ?? '',
                date:  d.date  ?? '',
                time:  d.time  ?? '',
                type:  d.type  ?? '',
                note:  d.note  ?? '',
                month: d.month ?? '',
                year:  d.year  ?? ''
              } as Schedule;

            });

            
            this.filterMySchedules();

            this.loadingSchedules = false;

          });

        },

        (error) => {
          console.error('SCHEDULES ERROR:', error);
          this.loadingSchedules = false;
        }

      );

    });

  }

  

  filterMySchedules(): void {

    if (!this.zone) {
      
      this.mySchedules = this.allSchedules;
      return;
    }

    this.mySchedules = this.allSchedules.filter(
      s => s.zone === this.zone
    );

  }

  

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

  

  isUpcoming(date: string): boolean {

    if (!date) return false;

    const d     = new Date(date + 'T00:00:00');
    const today = new Date();

    today.setHours(0, 0, 0, 0);

    return d >= today;

  }

  
  getTypeClass(type: string): string {
    switch ((type || '').toLowerCase()) {
      case 'biodegradable':     return 'type-bio';
      case 'non-biodegradable': return 'type-nonbio';
      case 'recyclable':        return 'type-recycle';
      case 'hazardous':         return 'type-hazard';
      default:                  return '';
    }
  }

  

  openModal(type: string, sched?: schedule): void {
    this.activeModal   = type;
    this.selectedSched = sched || null;
  }

  closeModal(): void {
    this.activeModal   = '';
    this.selectedSched = null;
  }

  

  goHome(): void {
    this.router.navigate(['/resident-dashboard']);
  }

  goReport(): void {
    this.router.navigate(['/report']);
  }

  

  ngOnDestroy(): void {
    if (this.unsubUser)      this.unsubUser();
    if (this.unsubSchedules) this.unsubSchedules();
  }

}
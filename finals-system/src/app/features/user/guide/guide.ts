import { Component, OnInit, inject, EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';

import { Auth } from '@angular/fire/auth';
import {
  Firestore,
  doc,
  onSnapshot
} from '@angular/fire/firestore';

@Component({
  standalone: true,
  imports: [CommonModule],
  templateUrl: './guide.html',
  styleUrls: ['./guide.css']
})
export class Guide implements OnInit {

  private injector = inject(EnvironmentInjector);

  fullName = 'Resident';
  username = '';
  uid = '';

  activeGuide = '';

  constructor(
    private router: Router,
    private auth: Auth,
    private firestore: Firestore
  ) {}

  ngOnInit() {
    this.loadUser();
  }

  loadUser() {
    const user = this.auth.currentUser;

    if (!user) {
      this.router.navigate(['/login']);
      return;
    }

    this.uid = user.uid;

    runInInjectionContext(this.injector, () => {
      const userRef = doc(this.firestore, 'users', user.uid);

      onSnapshot(userRef, (snap) => {
        if (snap.exists()) {
          const data: any = snap.data();

          this.fullName = data.fullName || data.username || 'Resident';
          this.username = data.username || '';
        }
      });
    });
  }

  openGuide(type: string) {
    this.activeGuide = type;
  }

  closeGuide() {
    this.activeGuide = '';
  }

  goHome() {
    this.router.navigate(['/resident-dashboard']);
  }
}
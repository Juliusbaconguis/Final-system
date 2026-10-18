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
import { Router } from '@angular/router';

import {
  Auth,
  signOut
} from '@angular/fire/auth';

import {
  Firestore,
  doc,
  onSnapshot,
  setDoc
} from '@angular/fire/firestore';



interface AdminProfileData {
  uid:      string;
  fullname: string;
  email:    string;
  phone:    string;
  role:     string;
  photoURL: string;
}



@Component({
  selector: 'app-admin-profile',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './admin-profile.html',
  styleUrls: ['./admin-profile.css']
})

export class AdminProfile implements OnInit, OnDestroy {

  

  private injector  = inject(EnvironmentInjector);
  private auth      = inject(Auth);
  private firestore = inject(Firestore);
  private router    = inject(Router);

  

  profile: AdminProfileData = {
    uid:      '',
    fullname: 'Administrator',
    email:    '',
    phone:    '',
    role:     'Admin',
    photoURL: ''
  };

  

  editFullName = '';
  editPhone    = '';
  isSaving     = false;
  loading      = true;

 

  showPopup    = false;
  popupMessage = '';
  popupType: 'success' | 'error' = 'success';
  private popupTimer: ReturnType<typeof setTimeout> | null = null;

  

  private unsubProfile: (() => void) | null = null;

  

  ngOnInit(): void {
    this.loadProfile();
  }

  

  loadProfile(): void {

    const user = this.auth.currentUser;

    if (!user) {
      this.router.navigate(['/login']);
      return;
    }

    runInInjectionContext(this.injector, () => {

      const profileRef = doc(this.firestore, 'admins', user.uid);

      this.unsubProfile = onSnapshot(

        profileRef,

        (snap) => {

          const d = snap.exists() ? snap.data() as any : {};

          this.profile = {
            uid: user.uid,
            fullname: d.fullname || d.fullName || 'Administrator',
            email:    d.email    || user.email  || '',
            phone:    d.phone    || '',
            role:     d.role     || 'Admin',
            photoURL: d.photoURL || user.photoURL || ''
          };

          this.editFullName = this.profile.fullname;
          this.editPhone    = this.profile.phone;
          this.loading      = false;

        },

        (err) => {
          console.error('PROFILE ERROR:', err);
          this.loading = false;
        }

      );

    });

  }

  

  get initials(): string {
    return (this.profile.fullname || 'A')
      .trim()
      .split(/\s+/)
      .map((n: string) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  }

  

  onPhotoSelected(event: Event): void {

    const input = event.target as HTMLInputElement;
    const file  = input.files?.[0];

    if (!file) return;

    const reader = new FileReader();

    reader.onload = async () => {

      const base64 = reader.result as string;

      await this.savePhotoToFirestore(base64);

      input.value = '';

    };

    reader.onerror = () => {
      this.showPopupMsg('Failed to read photo file.', 'error');
    };

    reader.readAsDataURL(file);

  }

  private async savePhotoToFirestore(base64: string): Promise<void> {

    const user = this.auth.currentUser;
    if (!user) return;

    try {

      await runInInjectionContext(this.injector, async () => {

        
        await setDoc(
          doc(this.firestore, 'admins', user.uid),
          { photoURL: base64 },
          { merge: true }
        );

      });

      this.showPopupMsg('Profile photo updated.', 'success');

    } catch (err) {
      console.error('PHOTO SAVE ERROR:', err);
      this.showPopupMsg('Failed to save photo.', 'error');
    }

  }

  

  async removePhoto(): Promise<void> {

    const user = this.auth.currentUser;
    if (!user || !this.profile.photoURL) return;

    try {

      await runInInjectionContext(this.injector, async () => {

        await setDoc(
          doc(this.firestore, 'admins', user.uid),
          { photoURL: '' },
          { merge: true }
        );

      });

      this.showPopupMsg('Profile photo removed.', 'success');

    } catch (err) {
      console.error('REMOVE PHOTO ERROR:', err);
      this.showPopupMsg('Failed to remove photo.', 'error');
    }

  }

  

  async saveProfile(): Promise<void> {

    const user = this.auth.currentUser;

    if (!user || !this.editFullName.trim()) {
      this.showPopupMsg('Full name cannot be empty.', 'error');
      return;
    }

    this.isSaving = true;

    try {

      await runInInjectionContext(this.injector, async () => {

        

        await setDoc(
          doc(this.firestore, 'admins', user.uid),
          {
            fullname: this.editFullName.trim(),
            phone:    this.editPhone.trim(),
            email:    this.profile.email,
            role:     this.profile.role,
            uid:      user.uid
          },
          { merge: true }
        );

      });

      this.showPopupMsg('Profile saved successfully.', 'success');

    } catch (err) {
      console.error('SAVE PROFILE ERROR:', err);
      this.showPopupMsg('Failed to save profile.', 'error');
    } finally {
      this.isSaving = false;
    }

  }

  

  async logout(): Promise<void> {
    await signOut(this.auth);
    this.router.navigate(['/login']);
  }

  
  showPopupMsg(message: string, type: 'success' | 'error'): void {

    if (this.popupTimer) clearTimeout(this.popupTimer);

    this.popupMessage = message;
    this.popupType    = type;
    this.showPopup    = true;

    this.popupTimer = setTimeout(() => {
      this.showPopup  = false;
      this.popupTimer = null;
    }, 3000);

  }

  

  goDashboard():     void { this.router.navigate(['/admin-dashboard']);     }
  goResidents():     void { this.router.navigate(['/admin-residents']);     }
  goReports():       void { this.router.navigate(['/admin-reports']);       }
  goCollectors():    void { this.router.navigate(['/admin-collectors']);    }
  goSchedules():     void { this.router.navigate(['/admin-schedule']);      }
  goAnnouncements(): void { this.router.navigate(['/admin-announcements']); }
  goSettings():      void { this.router.navigate(['/admin-settings']);      }

  

  ngOnDestroy(): void {
    if (this.unsubProfile) this.unsubProfile();
    if (this.popupTimer)   clearTimeout(this.popupTimer);
  }

}
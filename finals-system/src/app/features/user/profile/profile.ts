import { Component, OnInit, inject, EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import {
  Auth,
  updateEmail,
  updatePassword
} from '@angular/fire/auth';

import {
  Firestore,
  doc,
  onSnapshot,
  updateDoc,
  collection,
  query,
  where
} from '@angular/fire/firestore';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './profile.html',
  styleUrls: ['./profile.css']
})
export class Profile implements OnInit {

  private injector = inject(EnvironmentInjector);

  activeTab = 'history';

  fullName = '';
  username = '';
  email = '';
  zone = '';
  gender = '';
  photoURL = '';
  uid = '';

  reports: any[] = [];
  filteredReports: any[] = [];

  selectedMonth = 'All';
  selectedYear = 'All';

  months = [
    'All', 'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  years: string[] = ['All'];

  showProfileViewModal = false;
  showPhotoModal = false;
  showAvatarModal = false;
  showEmailModal = false;
  showPasswordModal = false;
  showConfirmModal = false;

  selectedPhoto: string | null = null;
  selectedAvatar: string | null = null;

  newEmail = '';
  newPassword = '';
  confirmPassword = '';

  confirmTitle = '';
  confirmMessage = '';
  confirmType = '';

  showToast = false;
  toastMessage = '';
  toastType = 'success';

  avatarChoices = [
    '😀', '😎', '😊', '🤓',
    '🙂', '😄', '🧑', '👩',
    '👨', '🧑‍💼', '🧑‍🎓', '🧑‍🔧'
  ];

  constructor(
    private router: Router,
    private auth: Auth,
    private firestore: Firestore
  ) {}

  ngOnInit() {
    this.loadProfile();
  }

  loadProfile() {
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

          this.fullName = data.fullName || '';
          this.username = data.username || '';
          this.email = data.email || user.email || '';
          this.zone = data.zone || '';
          this.gender = data.gender || '';
          this.photoURL = data.photoURL || '';
        }
      });

      this.loadReports();
    });
  }

  loadReports() {
    runInInjectionContext(this.injector, () => {
      const reportsRef = collection(this.firestore, 'reports');
      const q = query(reportsRef, where('uid', '==', this.uid));

      onSnapshot(q, (snapshot) => {
        this.reports = snapshot.docs
          .map(docSnap => {
            const data: any = docSnap.data();
            const dateObj = this.getDateObject(data.createdAt);

            return {
              id: docSnap.id,
              ...data,
              reportDateObject: dateObj,
              reportDate: this.formatDate(data.createdAt),
              reportMonth: dateObj ? dateObj.toLocaleString('en-US', { month: 'long' }) : 'No month',
              reportYear: dateObj ? String(dateObj.getFullYear()) : 'No year',
              collectionDate: data.collectionDate ? this.formatDate(data.collectionDate) : 'Waiting for admin'
            };
          })
          .sort((a, b) => {
            const aTime = a.reportDateObject ? a.reportDateObject.getTime() : 0;
            const bTime = b.reportDateObject ? b.reportDateObject.getTime() : 0;
            return bTime - aTime;
          });

        this.buildYears();
        this.applyFilter();
      });
    });
  }

  getDateObject(dateValue: any) {
    if (!dateValue) return null;
    if (dateValue.toDate) return dateValue.toDate();
    return new Date(dateValue);
  }

  formatDate(dateValue: any) {
    const date = this.getDateObject(dateValue);

    if (!date) return 'No date';

    return date.toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric'
    });
  }

  buildYears() {
    const uniqueYears = Array.from(
      new Set(
        this.reports
          .map(report => report.reportYear)
          .filter(year => year && year !== 'No year')
      )
    );

    uniqueYears.sort((a, b) => Number(b) - Number(a));

    this.years = ['All', ...uniqueYears];

    if (!this.years.includes(this.selectedYear)) {
      this.selectedYear = 'All';
    }
  }

  applyFilter() {
    this.filteredReports = this.reports.filter(report => {
      const monthMatch =
        this.selectedMonth === 'All' ||
        report.reportMonth === this.selectedMonth;

      const yearMatch =
        this.selectedYear === 'All' ||
        report.reportYear === this.selectedYear;

      return monthMatch && yearMatch;
    });
  }

  setTab(tab: string) {
    this.activeTab = tab;
  }

  isImageProfile() {
    return this.photoURL.startsWith('data:image') ||
           this.photoURL.startsWith('http');
  }

  openProfileView() {
    this.showProfileViewModal = true;
  }

  closeProfileView() {
    this.showProfileViewModal = false;
  }

  openPhotoModal() {
    this.showPhotoModal = true;
  }

  closePhotoModal() {
    this.showPhotoModal = false;
    this.selectedPhoto = null;
  }

  selectPhoto(event: any) {
    const file = event.target.files[0];

    if (!file) return;

    const reader = new FileReader();

    reader.onload = () => {
      this.selectedPhoto = reader.result as string;
    };

    reader.readAsDataURL(file);
  }

  askUpdatePhoto() {
    if (!this.selectedPhoto) {
      this.toast('Please select a photo first', 'error');
      return;
    }

    this.openConfirm(
      'Update Profile Photo?',
      'This photo will be saved to your account and dashboard.',
      'updatePhoto'
    );
  }

  async updatePhoto() {
    const user = this.auth.currentUser;

    if (!user || !this.selectedPhoto) {
      this.toast('Please select a photo first', 'error');
      return;
    }

    try {
      await updateDoc(doc(this.firestore, 'users', user.uid), {
        photoURL: this.selectedPhoto
      });

      this.closeConfirm();
      this.closePhotoModal();
      this.toast('Profile photo updated successfully', 'success');

    } catch (error) {
      console.log(error);
      this.closeConfirm();
      this.toast('Failed to update profile photo', 'error');
    }
  }

  openAvatarModal() {
    this.selectedAvatar = null;
    this.showAvatarModal = true;
  }

  closeAvatarModal() {
    this.showAvatarModal = false;
    this.selectedAvatar = null;
  }

  chooseAvatar(avatar: string) {
    this.selectedAvatar = avatar;
  }

  askSaveAvatar() {
    if (!this.selectedAvatar) {
      this.toast('Please choose an avatar first', 'error');
      return;
    }

    this.openConfirm(
      'Save Avatar?',
      'This avatar will be saved to your profile and dashboard.',
      'saveAvatar'
    );
  }

  async saveAvatar() {
    const user = this.auth.currentUser;

    if (!user || !this.selectedAvatar) {
      this.toast('Please choose an avatar first', 'error');
      return;
    }

    try {
      await updateDoc(doc(this.firestore, 'users', user.uid), {
        photoURL: this.selectedAvatar
      });

      this.closeConfirm();
      this.closeAvatarModal();
      this.toast('Avatar saved successfully', 'success');

    } catch (error) {
      console.log(error);
      this.closeConfirm();
      this.toast('Failed to save avatar', 'error');
    }
  }

  askRemovePhoto() {
    this.openConfirm(
      'Remove Profile Photo?',
      'Your profile photo or avatar will be removed from your account.',
      'removePhoto'
    );
  }

  async removePhoto() {
    const user = this.auth.currentUser;

    if (!user) return;

    try {
      await updateDoc(doc(this.firestore, 'users', user.uid), {
        photoURL: ''
      });

      this.closeConfirm();
      this.closePhotoModal();
      this.closeAvatarModal();
      this.toast('Profile photo removed successfully', 'success');

    } catch (error) {
      console.log(error);
      this.closeConfirm();
      this.toast('Failed to remove profile photo', 'error');
    }
  }

  openEmailModal() {
    this.newEmail = this.email;
    this.showEmailModal = true;
  }

  closeEmailModal() {
    this.showEmailModal = false;
    this.newEmail = '';
  }

  askChangeEmail() {
    if (!this.newEmail) {
      this.toast('Enter new Gmail', 'error');
      return;
    }

    this.openConfirm(
      'Change Gmail?',
      'Your Gmail will update in Firebase Authentication and Firestore.',
      'changeEmail'
    );
  }

  async changeEmail() {
    const user = this.auth.currentUser;

    if (!user) return;

    try {
      await updateEmail(user, this.newEmail);

      await updateDoc(doc(this.firestore, 'users', user.uid), {
        email: this.newEmail
      });

      this.closeConfirm();
      this.closeEmailModal();
      this.toast('Gmail updated successfully', 'success');

    } catch (error: any) {
      console.log(error);
      this.closeConfirm();

      if (error.code === 'auth/requires-recent-login') {
        this.toast('Please logout and login again before changing Gmail', 'error');
      } else {
        this.toast('Failed to update Gmail', 'error');
      }
    }
  }

  openPasswordModal() {
    this.newPassword = '';
    this.confirmPassword = '';
    this.showPasswordModal = true;
  }

  closePasswordModal() {
    this.showPasswordModal = false;
    this.newPassword = '';
    this.confirmPassword = '';
  }

  askChangePassword() {
    if (!this.newPassword || !this.confirmPassword) {
      this.toast('Fill all password fields', 'error');
      return;
    }

    if (this.newPassword !== this.confirmPassword) {
      this.toast('Password does not match', 'error');
      return;
    }

    if (this.newPassword.length < 6) {
      this.toast('Password must be at least 6 characters', 'error');
      return;
    }

    this.openConfirm(
      'Change Password?',
      'Your password will be changed immediately.',
      'changePassword'
    );
  }

  async changePassword() {
    const user = this.auth.currentUser;

    if (!user) return;

    try {
      await updatePassword(user, this.newPassword);

      this.closeConfirm();
      this.closePasswordModal();
      this.toast('Password updated successfully', 'success');

    } catch (error) {
      console.log(error);
      this.closeConfirm();
      this.toast('Please logout and login again before changing password', 'error');
    }
  }

  openConfirm(title: string, message: string, type: string) {
    this.confirmTitle = title;
    this.confirmMessage = message;
    this.confirmType = type;
    this.showConfirmModal = true;
  }

  runConfirm() {
    if (this.confirmType === 'updatePhoto') this.updatePhoto();
    if (this.confirmType === 'saveAvatar') this.saveAvatar();
    if (this.confirmType === 'removePhoto') this.removePhoto();
    if (this.confirmType === 'changeEmail') this.changeEmail();
    if (this.confirmType === 'changePassword') this.changePassword();
  }

  closeConfirm() {
    this.showConfirmModal = false;
    this.confirmTitle = '';
    this.confirmMessage = '';
    this.confirmType = '';
  }

  goHome() {
    this.router.navigate(['/resident-dashboard']);
  }

  toast(message: string, type: string) {
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;

    setTimeout(() => {
      this.showToast = false;
    }, 2500);
  }
}
import { Component, OnInit, inject, EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { Auth } from '@angular/fire/auth';
import {
  Firestore,
  doc,
  onSnapshot,
  collection,
  addDoc,
  serverTimestamp,
  query,
  where
} from '@angular/fire/firestore';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './report.html',
  styleUrls: ['./report.css']
})
export class Report implements OnInit {

  private injector = inject(EnvironmentInjector);

  fullName = 'Resident';
  username = 'resident';
  gender = '';
  zone = '';
  email = '';
  uid = '';

  showReportForm = false;
  showStatus = false;
  showImagePreview = false;

  reportType = '';
  reason = '';
  proofImage = '';
  proofSelected = false;
  imageLoading = false;
  isSubmitting = false;

  reasonLabel = 'Reason';
  reasonPlaceholder = 'Write your report details here...';

  reports: any[] = [];
  filteredReports: any[] = [];

  selectedMonth = 'All';
  selectedYear = 'All';

  months = [
    'All',
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December'
  ];

  years: string[] = ['All'];

  showPopup = false;
  popupMessage = '';
  popupType = 'success';

  constructor(
    private router: Router,
    private auth: Auth,
    private firestore: Firestore
  ) {}

  ngOnInit() {
    this.loadUserProfile();
  }

  loadUserProfile() {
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

          this.fullName = data.fullName || 'Resident';
          this.username = data.username || 'resident';
          this.gender = data.gender || 'Not specified';
          this.zone = data.zone || 'Not specified';
          this.email = data.email || user.email || '';
        }
      });

      this.loadUserReports();
    });
  }

  loadUserReports() {
    runInInjectionContext(this.injector, () => {
      const reportsRef = collection(this.firestore, 'reports');

      const q = query(
        reportsRef,
        where('uid', '==', this.uid)
      );

      onSnapshot(q, (snapshot) => {
        this.reports = snapshot.docs
          .map(docSnap => {
            const data: any = docSnap.data();
            const reportDateObject = this.getDateObject(data.createdAt);

            return {
              id: docSnap.id,
              ...data,
              reportDateObject,
              reportMonth: reportDateObject
                ? reportDateObject.toLocaleString('en-US', { month: 'long' })
                : 'No month',
              reportYear: reportDateObject
                ? String(reportDateObject.getFullYear())
                : 'No year',
              reportDate: this.formatDate(data.createdAt),
              collectionDate: data.collectionDate
                ? this.formatDate(data.collectionDate)
                : 'Waiting for admin'
            };
          })
          .sort((a, b) => {
            const aTime = a.reportDateObject ? a.reportDateObject.getTime() : 0;
            const bTime = b.reportDateObject ? b.reportDateObject.getTime() : 0;
            return bTime - aTime;
          });

        this.buildYears();
        this.applyStatusFilter();
      });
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

  applyStatusFilter() {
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

  selectMonth(month: string) {
    this.selectedMonth = month;
    this.applyStatusFilter();
  }

  selectYear(year: string) {
    this.selectedYear = year;
    this.applyStatusFilter();
  }

  getDateObject(dateValue: any) {
    if (!dateValue) return null;

    if (dateValue.toDate) {
      return dateValue.toDate();
    }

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

  openCreateReport() {
    this.clearForm();
    this.showReportForm = true;
    this.showStatus = false;
  }

  closeCreateReport() {
    this.showReportForm = false;
    this.clearForm();
  }

  openStatus() {
    this.showStatus = true;
    this.showReportForm = false;
    this.applyStatusFilter();
  }

  closeStatus() {
    this.showStatus = false;
  }

  onReportTypeChange() {
    const type = this.reportType;

    if (type === 'Missed Collection') {
      this.reasonLabel = 'Why was the collection missed?';
      this.reasonPlaceholder = 'Example: The garbage truck did not pass our area today.';
    } else if (type === 'Illegal Dumping') {
      this.reasonLabel = 'Where and why is illegal dumping happening?';
      this.reasonPlaceholder = 'Example: Someone dumped garbage near the road at Zone 2.';
    } else if (type === 'Overflowing Trash Bin') {
      this.reasonLabel = 'Where is the overflowing trash bin located?';
      this.reasonPlaceholder = 'Example: The trash bin near the basketball court is already full.';
    } else if (type === 'Uncollected Garbage') {
      this.reasonLabel = 'What garbage was not collected?';
      this.reasonPlaceholder = 'Example: Household garbage was left outside since yesterday.';
    } else if (type === 'Damaged Trash Bin') {
      this.reasonLabel = 'What is the damage of the trash bin?';
      this.reasonPlaceholder = 'Example: The trash bin cover is broken and garbage is scattered.';
    } else if (type === 'Others') {
      this.reasonLabel = 'Please explain your concern';
      this.reasonPlaceholder = 'Write the full details of your waste concern.';
    } else {
      this.reasonLabel = 'Reason';
      this.reasonPlaceholder = 'Write your report details here...';
    }

    this.reason = '';
  }

  onFileSelected(event: any) {
    const file = event.target.files[0];

    if (!file) {
      this.proofSelected = false;
      this.proofImage = '';
      return;
    }

    this.proofSelected = true;
    this.imageLoading = true;

    const reader = new FileReader();

    reader.onload = () => {
      this.proofImage = reader.result as string;
      this.imageLoading = false;
    };

    reader.onerror = () => {
      this.proofSelected = false;
      this.proofImage = '';
      this.imageLoading = false;
      this.popup('Failed to load image. Please try again.', 'error');
    };

    reader.readAsDataURL(file);
  }

  openImagePreview() {
    if (this.proofImage) {
      this.showImagePreview = true;
    }
  }

  closeImagePreview() {
    this.showImagePreview = false;
  }

  removeImage(fileInput?: HTMLInputElement) {
    this.proofImage = '';
    this.proofSelected = false;
    this.imageLoading = false;
    this.showImagePreview = false;

    if (fileInput) {
      fileInput.value = '';
    }
  }

  async submitReport() {
    if (this.isSubmitting) return;

    const cleanReportType = (this.reportType || '').trim();
    const cleanReason = (this.reason || '').trim();

    if (!cleanReportType) {
      this.popup('Please select report type', 'error');
      return;
    }

    if (!cleanReason) {
      this.popup('Please write your reason', 'error');
      return;
    }

    if (this.imageLoading) {
      this.popup('Please wait, image is still loading', 'error');
      return;
    }

    if (!this.proofSelected || !this.proofImage) {
      this.popup('Please upload proof photo', 'error');
      return;
    }

    this.isSubmitting = true;

    try {
      await runInInjectionContext(this.injector, async () => {
        await addDoc(collection(this.firestore, 'reports'), {
          uid: this.uid,
          fullName: this.fullName,
          username: this.username,
          email: this.email,
          gender: this.gender,
          zone: this.zone,
          reportType: cleanReportType,
          reasonQuestion: this.reasonLabel,
          reason: cleanReason,
          proofImage: this.proofImage,
          status: 'Pending',
          collectionDate: '',
          adminNote: '',
          createdAt: serverTimestamp()
        });
      });

      this.isSubmitting = false;
      this.showReportForm = false;
      this.clearForm();

      this.popup(
        'Report created successfully. Please wait for admin response.',
        'success'
      );

    } catch (error) {
      console.log(error);
      this.isSubmitting = false;
      this.popup('Failed to submit report. Please try again.', 'error');
    }
  }

  clearForm() {
    this.reportType = '';
    this.reason = '';
    this.proofImage = '';
    this.proofSelected = false;
    this.imageLoading = false;
    this.isSubmitting = false;
    this.showImagePreview = false;
    this.reasonLabel = 'Reason';
    this.reasonPlaceholder = 'Write your report details here...';
  }

  goHome() {
    this.router.navigate(['/resident-dashboard']);
  }

  popup(message: string, type: string) {
    this.popupMessage = message;
    this.popupType = type;
    this.showPopup = true;

    setTimeout(() => {
      this.showPopup = false;
    }, 2800);
  }

  closePopup() {
    this.showPopup = false;
  }
}
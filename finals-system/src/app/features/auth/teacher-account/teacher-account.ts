import { ChangeDetectorRef, Component, EnvironmentInjector, NgZone, OnInit, inject, runInInjectionContext } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { CommonModule } from '@angular/common';

import { Auth, signOut } from '@angular/fire/auth';
import { Firestore, collection, doc, getDoc, getDocs, query, where } from '@angular/fire/firestore';

import { AuthService, DEFAULT_TEACHER_PASSWORD } from '../../../services/auth.service';
import { SubjectDoc, effectiveSlots, slotLabel, toSubject } from '../../../shared/attendance';

type PageState = 'checking' | 'ready' | 'invalid';

// Opened from the email sent when the administrator adds a teacher. The link is
// a Firebase sign-in link: opening it signs the teacher in (their password is
// not changed) and this page shows their account details as plain text.
@Component({
  standalone: true,
  imports: [CommonModule],
  templateUrl: './teacher-account.html',
  styleUrls: ['../login/login.css', '../reset-password/reset-password.css', './teacher-account.css']
})
export class TeacherAccount implements OnInit {

  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private zone = inject(NgZone);
  // This app runs without zone.js, so the view is refreshed explicitly after async work.
  private cdr = inject(ChangeDetectorRef);
  private injector = inject(EnvironmentInjector);
  private auth = inject(Auth);
  private firestore = inject(Firestore);
  private authService = inject(AuthService);

  state: PageState = 'checking';
  invalidReason = '';
  logoFailed = false;

  fullName = '';
  username = '';
  email = '';
  contactNumber = '';
  passwordChanged = false;
  readonly defaultPassword = DEFAULT_TEACHER_PASSWORD;
  subjects: { code: string; name: string; details: string; schedule: string }[] = [];

  async ngOnInit(): Promise<void> {

    const teacherUid = this.route.snapshot.queryParamMap.get('t') ?? '';
    const url = window.location.href;

    if (!teacherUid) {
      this.fail('This link is not valid. Open the link from your account email again.');
      return;
    }

    try {

      if (this.authService.isTeacherAccountLink(url)) {
        await this.authService.openTeacherAccountLink(teacherUid, url);
      } else {
        // Opened again after the link was used: only show it to the same teacher.
        const user = await this.authService.waitForUser();
        if (user?.uid !== teacherUid) {
          this.fail('This link was already used or has expired. Sign in at Teacher Login with your username and password.');
          return;
        }
      }

      await this.load(teacherUid);

    } catch (error: any) {
      console.error('TEACHER ACCOUNT LINK ERROR:', error);
      const code = error?.code || '';
      this.fail(
        code === 'auth/invalid-action-code' || code === 'auth/expired-action-code'
          ? 'This link was already used or has expired. Sign in at Teacher Login with your username and password.'
          : code === 'auth/user-disabled'
            ? 'This account has been disabled. Please contact the administrator.'
            : 'Your account details could not be opened. Please try the link again or contact the administrator.'
      );
    }

  }

  private async load(uid: string): Promise<void> {

    const [teacherSnap, subjectSnap] = await runInInjectionContext(this.injector, () => Promise.all([
      getDoc(doc(this.firestore, 'teachers', uid)),
      getDocs(query(collection(this.firestore, 'subjects'), where('teacherUid', '==', uid)))
    ]));

    const t: any = teacherSnap.data();

    if (!t || t.active === false) {
      await signOut(this.auth);
      this.fail('This teacher account is not active. Please contact the administrator.');
      return;
    }

    const subjects: SubjectDoc[] = subjectSnap.docs
      .map((d) => toSubject(d.id, d.data()))
      .filter((s) => s.status !== 'archived')
      .sort((a, b) => a.code.localeCompare(b.code));

    this.zone.run(() => {
      this.fullName = t.fullName || 'Teacher';
      this.username = t.username || '';
      this.email = t.email || '';
      this.contactNumber = t.contactNumber || '';
      this.passwordChanged = t.passwordChanged === true;
      this.subjects = subjects.map((s) => ({
        code: s.code,
        name: s.name,
        details: [s.yearLevel, s.semester].filter(Boolean).join(' · '),
        schedule: effectiveSlots(s).map(slotLabel).join(', ')
      }));
      this.state = 'ready';
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    });

  }

  goToDashboard(): void {
    this.router.navigate(['/teacher-dashboard'], { state: { welcome: this.fullName } });
  }

  goToLogin(): void {
    this.router.navigate(['/teacher-login']);
  }

  // Shows the error message (refreshing the view, see cdr above).
  private fail(reason: string): void {
    this.zone.run(() => {
      this.state = 'invalid';
      this.invalidReason = reason;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    });
  }

}

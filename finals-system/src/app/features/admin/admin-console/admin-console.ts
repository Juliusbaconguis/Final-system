import {
  ChangeDetectorRef,
  Component,
  OnInit,
  OnDestroy,
  HostListener,
  NgZone,
  inject,
  EnvironmentInjector,
  runInInjectionContext
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { Auth, onAuthStateChanged, signOut } from '@angular/fire/auth';

import {
  Firestore,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  writeBatch,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
  updateDoc,
  setDoc,
  Timestamp
} from '@angular/fire/firestore';

// A separate Firebase app instance creates new teacher logins, so the
// administrator's own session is never replaced by the new account.
import { initializeApp as initFirebaseApp, deleteApp } from 'firebase/app';
import { getAuth as getAppAuth, createUserWithEmailAndPassword, signOut as signOutApp, deleteUser } from 'firebase/auth';

import { environment } from '../../../../environments/environment';

import { AuthService, DEFAULT_TEACHER_PASSWORD } from '../../../services/auth.service';

import { ChatService } from '../../../services/chat.service';

import { ChatWindow } from '../../chat/chat-window';

import { ChatDoc, ChatHandler, ChatMessage, chatHandler } from '../../../shared/chat';

import {
  SubjectDoc,
  SubjectStatus,
  AttendancePolicy,
  DEFAULT_POLICY,
  toPolicy,
  SEMESTERS,
  YEAR_LEVELS,
  WEEKDAY_NAMES,
  defaultMaxAbsences,
  scheduleLabel,
  subjectIdFor,
  toSubject,
  ScheduleSlot,
  compareSlots,
  effectiveSlots,
  legacyScheduleFields,
  slotsOverlap,
  timeRangeLabel,
  ATTENDANCE_STATUSES,
  AttendanceAuditEntry,
  AttendanceStatus,
  EMPTY_REASON,
  REPORT_STATUSES,
  attendanceDocId,
  isOpenReport,
  toAuditEntry
} from '../../../shared/attendance';

type Section = 'dashboard' | 'subjects' | 'assignments' | 'schedules' | 'enrollment' | 'notifications' | 'chat' | 'audit' | 'teacherReports' | 'students';

interface SlotRow {
  subject: SubjectDoc;
  slot: ScheduleSlot;
}

interface SlotForm {
  subjectId: string;
  day: number | null;
  start: string;
  end: string;
  room: string;
}

interface Teacher {
  uid: string;
  username: string;
  fullName: string;
  email: string;
  // Deactivated teachers keep their records but can't sign in or be assigned.
  active: boolean;
}

interface TeacherForm {
  uid: string;
  fullName: string;
  username: string;
  email: string;
  // Optional; shown in the welcome email.
  contactNumber: string;
  // Subjects picked in the Add Teacher form (two slots, like Teacher Assignments).
  subjectIds: string[];
}

// Every new teacher starts with this password. It is never written to Firestore;
// the emailed link shows it on the Teacher Account page.
const NEW_TEACHER_PASSWORD = DEFAULT_TEACHER_PASSWORD;

// enrollmentDrops/{id}: one permanent record per confirmed drop.
interface EnrollmentDrop {
  id: string;
  subjectId: string;
  subjectCode: string;
  studentUid: string;
  studentName: string;
  studentId: string;
  reason: string;
  note: string;
  droppedByName: string;
  droppedAt: Date | null;
}

const DROP_REASONS = [
  'Automatic drop: consecutive absences',
  'Officially dropped the subject',
  'Withdrew from the course',
  'Transferred to another section',
  'Other (see note)'
];

interface Student {
  uid: string;
  fullName: string;
  studentId: string;
  yearLevel: string;
  email: string;
  status: string;
  passwordChanged: boolean;
  mustChangePassword: boolean;
  createdAt: Date | null;
}

interface StudentForm {
  studentId: string;
  fullName: string;
  email: string;
  subjectIds: string[];
}

// Temporary first password for students added by the administrator; the
// student must replace it at their first login (mustChangePassword).
const NEW_STUDENT_PASSWORD = '123456';
const NEW_STUDENT_DAYS = 7;

interface Activity {
  id: string;
  type: string;
  message: string;
  createdAt: Date | null;
  // UIDs of administrators who have opened the bell since this was logged.
  readBy: string[];
  // Chat activity links to its conversation.
  chatId: string;
  // Correction activity links to its request.
  reportId: string;
  // Monthly report activity links to the submitted report.
  monthlyReportId: string;
  // Automatic drop (consecutive absences) links to the student and subject.
  subjectId: string;
  studentUid: string;
}

// monthlyReports/{teacherUid_month_subject_student}: submitted by teachers.
interface TeacherMonthlyReport {
  id: string;
  teacherName: string;
  month: string;
  monthLabel: string;
  scopeLabel: string;
  studentName: string;
  rate: number | null;
  totals: { expected: number; present: number; late: number; absent: number; excused: number; notRecorded: number };
  fileName: string;
  pdfData: string;
  submittedAt: Date | null;
}

// attendanceReports, as the Attendance Audit Trail shows them.
interface CorrectionRequest {
  id: string;
  uid: string;
  studentName: string;
  studentId: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  teacher: string;
  teacherUid: string;
  classDate: string;
  recordedStatus: string;
  problemType: string;
  reason: string;
  attachmentName: string;
  attachmentType: string;
  attachmentData: string;
  status: string;
  teacherResponse: string;
  correctedStatus: string;
  respondedByName: string;
  forwardedToAdmin: boolean;
  forwardedByName: string;
  approvedByName: string;
  createdAt: Date | null;
  respondedAt: Date | null;
  responseCount: number;
}

type AdminDecision = 'Approved' | 'Rejected' | 'Under Review';

interface AssignmentNotice {
  id: string;
  targetUid: string;
  subjectCode: string;
  action: string;
  message: string;
  read: boolean;
  createdAt: Date | null;
}

interface SubjectForm {
  code: string;
  name: string;
  yearLevel: string;
  semester: string;
  days: number[];
  time: string;
  room: string;
  termStart: string;
  maxAbsences: number | null;
}

interface ConfirmDialog {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  action: () => Promise<void>;
}

// The example subjects from the requirements. "Load example subjects" creates
// whichever of these don't exist yet, as drafts.
const EXAMPLE_SUBJECTS: Omit<SubjectForm, 'termStart' | 'maxAbsences'>[] = [
  { code: 'IT311',  name: 'Information Assurance Security', yearLevel: '3rd Year', semester: '1st Semester', days: [1, 3], time: '8:00 – 9:30 AM',   room: 'CL-1' },
  { code: 'IT312',  name: 'Networking 2',                   yearLevel: '3rd Year', semester: '1st Semester', days: [2, 4], time: '9:30 – 11:00 AM',  room: 'CL-2' },
  { code: 'IT313',  name: 'Mobile Programming',             yearLevel: '3rd Year', semester: '1st Semester', days: [1, 3], time: '10:00 – 11:30 AM', room: 'CL-3' },
  { code: 'IT314',  name: 'Software Engineering',           yearLevel: '3rd Year', semester: '1st Semester', days: [2, 4], time: '1:00 – 2:30 PM',   room: 'Rm 301' },
  { code: 'IT315',  name: 'IT Elective 1',                  yearLevel: '3rd Year', semester: '1st Semester', days: [5],    time: '1:00 – 4:00 PM',   room: 'CL-1' },
  { code: 'ES211a', name: 'Technopreneurship',              yearLevel: '3rd Year', semester: '1st Semester', days: [3, 5], time: '2:30 – 4:00 PM',   room: 'Rm 204' }
];

const ACCENTS = ['#3b82f6', '#8b5cf6', '#06b6d4', '#f59e0b', '#10b981', '#ef4444', '#ec4899', '#14b8a6'];

const DEFAULT_TERM_START = '2026-08-24';

const ASSIGNMENTS_PER_TEACHER = 2;

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule, ChatWindow],
  templateUrl: './admin-console.html',
  styleUrls: ['./admin-console.css']
})
export class AdminConsole implements OnInit, OnDestroy {

  private injector    = inject(EnvironmentInjector);
  private zone        = inject(NgZone);
  private router      = inject(Router);
  private auth        = inject(Auth);
  private firestore   = inject(Firestore);
  // Refreshes the view after loading supporting photos.
  private cdr         = inject(ChangeDetectorRef);
  private authService = inject(AuthService);

  private unsubs: (() => void)[] = [];
  private unsubAuth: (() => void) | null = null;

  readonly yearLevels = YEAR_LEVELS;
  readonly semesters = SEMESTERS;
  readonly weekdays = [1, 2, 3, 4, 5, 6].map((d) => ({ value: d, label: WEEKDAY_NAMES[d] }));
  readonly perTeacher = ASSIGNMENTS_PER_TEACHER;

  section: Section = 'dashboard';
  sidebarOpen = false;

  uid = '';
  adminName = 'Administrator';

  // Each collection reports in separately; the page shows once all have loaded once.
  private loaded = new Set<string>();
  loading = true;

  subjects: SubjectDoc[] = [];
  teachers: Teacher[] = [];
  students: Student[] = [];
  activity: Activity[] = [];
  notices: AssignmentNotice[] = [];

  // ---------- subjects ----------
  subjectSearch = '';
  subjectStatusFilter: 'all' | SubjectStatus = 'all';
  subjectYearFilter = 'All';
  subjectSemFilter = 'All';

  showSubjectForm = false;
  editingSubjectId: string | null = null;
  form: SubjectForm = this.blankForm();
  formSubmitted = false;
  formSaving = false;

  // ---------- assignments ----------
  // teacherUid → the two subject IDs being edited
  draftAssignments: Record<string, string[]> = {};
  assignmentSaving: string | null = null;

  // ---------- class schedules ----------
  scheduleSearch = '';
  scheduleTeacherFilter = 'All';
  scheduleView: 'week' | 'list' = 'week';
  showSlotForm = false;
  editingSlotId: string | null = null;
  slotForm: SlotForm = { subjectId: '', day: null, start: '', end: '', room: '' };
  slotSubmitted = false;
  slotSaving = false;
  readonly scheduleDays = [1, 2, 3, 4, 5, 6];

  // ---------- enrollment ----------
  enrollSubjectId = '';
  enrollSearch = '';
  enrollEligibleOnly = true;
  enrollDraft = new Set<string>();
  enrollSaving = false;
  yearLevelSaving: string | null = null;
  readonly dropReasons = DROP_REASONS;
  enrollmentDrops: EnrollmentDrop[] = [];
  dropTarget: Student | null = null;
  dropReason = DROP_REASONS[0];
  dropNote = '';
  dropConfirmed = false;
  dropSubmitted = false;
  dropSaving = false;

  // ---------- teacher accounts ----------
  teacherForm: TeacherForm | null = null;
  teacherFormSubmitted = false;
  teacherSaving = false;

  // ---------- notifications ----------
  showBell = false;
  // Items that were unread when the panel opened, highlighted until it closes.
  freshIds = new Set<string>();
  activityFilter = 'all';
  activitySearch = '';

  // ---------- attendance policy (settings/attendancePolicy) ----------
  policy: AttendancePolicy = { ...DEFAULT_POLICY };
  policyForm: AttendancePolicy = { ...DEFAULT_POLICY };
  policySaved = false;

  // ---------- student management ----------
  smSearch = '';
  studentForm: StudentForm | null = null;
  studentFormSubmitted = false;
  studentSaving = false;
  // Live duplicate checks against the database while the form is filled in.
  idTaken = false;
  emailTaken = false;
  nameConfirmed = false;
  dupChecking = false;
  private dupTimer: ReturnType<typeof setTimeout> | null = null;
  private dupRun = 0;
  studentDetail: Student | null = null;

  // Supporting photos teachers attached to this student's Excused/Late records
  // (attendanceProofs, readable by administrators only — plus the subject's teacher).
  studentProofs: { uid: string; loading: boolean; error: string; items: { id: string; subjectCode: string; date: string; status: string; fileName: string; teacherName: string; dataUrl: string }[] } | null = null;
  proofView: { title: string; subtitle: string; fileName: string; dataUrl: string } | null = null;

  // Edit Student (Student Management): year level and subject enrollment.
  editStudent: { student: Student; yearLevel: string; subjectIds: Set<string> } | null = null;
  editStudentSaving = false;

  // ---------- teacher monthly reports ----------
  monthlyReports: TeacherMonthlyReport[] = [];
  mrSearch = '';
  mrMonth = '';

  // ---------- attendance audit trail ----------
  readonly attendanceStatuses = ATTENDANCE_STATUSES;
  readonly requestStatuses: string[] = REPORT_STATUSES;
  auditTab: 'requests' | 'corrections' = 'requests';
  corrRequests: CorrectionRequest[] = [];
  auditEntries: AttendanceAuditEntry[] = [];
  auditSearch = '';
  auditSubject = 'All';
  auditStatus = 'All';
  auditFrom = '';
  auditTo = '';
  auditUser = 'All';
  adminReview: CorrectionRequest | null = null;
  adminDecision: AdminDecision = 'Approved';
  adminCorrected: AttendanceStatus | '' = '';
  adminReason = '';
  adminReviewTouched = false;
  adminReviewSaving = false;
  adminConfirming = false;

  // ---------- chat support (monitor) ----------
  private chatService = inject(ChatService);
  chats: ChatDoc[] = [];
  chatsLoaded = false;
  chatFilter: 'all' | ChatHandler | 'tapin' = 'all';
  botEnabled = true;
  botSaving = false;
  adminSending = false;
  chatSearch = '';
  activeChatId = '';
  chatMessages: ChatMessage[] = [];
  private unsubChatMessages: (() => void) | null = null;

  // ---------- shared UI ----------
  confirm: ConfirmDialog | null = null;
  confirmBusy = false;

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' = 'success';
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  // ================= LIFECYCLE =================

  ngOnInit(): void {

    this.unsubAuth = runInInjectionContext(this.injector, () =>
      onAuthStateChanged(this.auth, (user) => {

        if (!user) {
          this.authService.waitForUser().then((settled) => {
            if (!settled) this.zone.run(() => this.router.navigate(['/admin-login']));
          });
          return;
        }

        if (this.uid !== user.uid) {
          this.uid = user.uid;
          this.start(user.uid);
        }

      })
    );

    if (history.state?.welcome) {
      this.toast(`Welcome, ${history.state.welcome}!`, 'success');
    }

  }

  ngOnDestroy(): void {
    this.unsubAuth?.();
    this.unsubs.forEach((u) => u());
    this.unsubChatMessages?.();
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }

  // The route guard already checked the role; this re-checks in case the
  // session changes while the page is open.
  private async start(uid: string): Promise<void> {

    try {

      const snap = await runInInjectionContext(this.injector, () => getDoc(doc(this.firestore, 'users', uid)));
      const data: any = snap.data();

      if (!snap.exists() || data?.role !== 'admin') {
        this.zone.run(() => this.router.navigate(['/admin-login'], { state: { denied: true } }));
        return;
      }

      this.zone.run(() => (this.adminName = data.fullName || 'Administrator'));

    } catch (error) {
      console.error('ADMIN PROFILE ERROR:', error);
    }

    this.listen('subjects', collection(this.firestore, 'subjects'), (docs) => {
      this.subjects = docs.map((d) => toSubject(d.id, d.data())).sort((a, b) => a.code.localeCompare(b.code));
      this.syncDrafts();
      if (!this.enrollSubjectId || !this.subjectById(this.enrollSubjectId)) {
        this.enrollSubjectId = this.activeSubjects[0]?.id ?? '';
      }
      this.resetEnrollDraft();
    });

    this.listen('teachers', collection(this.firestore, 'teachers'), (docs) => {
      this.teachers = docs.map((d) => {
        const t: any = d.data();
        return { uid: d.id, username: t.username || '', fullName: t.fullName || t.username || 'Teacher', email: t.email || '', active: t.active !== false };
      }).sort((a, b) => a.username.localeCompare(b.username));
      this.syncDrafts();
    });

    this.listen('students', query(collection(this.firestore, 'users'), where('accountType', '==', 'student')), (docs) => {
      this.students = docs.map((d) => {
        const s: any = d.data();
        return {
          uid: d.id,
          fullName: s.fullName || 'Unnamed student',
          studentId: s.studentId || s.username || '',
          yearLevel: s.yearLevel || '',
          email: s.email || '',
          status: s.status || 'active',
          passwordChanged: s.passwordChanged === true,
          mustChangePassword: s.mustChangePassword === true,
          createdAt: s.createdAt?.toDate?.() ?? null
        };
      }).sort((a, b) => a.fullName.localeCompare(b.fullName));
    });

    // Monthly attendance reports submitted by teachers.
    this.listen('monthlyReports', query(collection(this.firestore, 'monthlyReports'), orderBy('submittedAt', 'desc')), (docs) => {
      this.monthlyReports = docs.map((d) => {
        const r: any = d.data();
        const t = r.totals || {};
        return {
          id: d.id,
          teacherName: r.teacherName || 'Teacher',
          month: r.month || '',
          monthLabel: r.monthLabel || r.month || '',
          scopeLabel: r.scopeLabel || '',
          studentName: r.studentName || '',
          rate: typeof r.rate === 'number' ? r.rate : null,
          totals: {
            expected: t.expected || 0, present: t.present || 0, late: t.late || 0,
            absent: t.absent || 0, excused: t.excused || 0, notRecorded: t.notRecorded || 0
          },
          fileName: r.fileName || 'monthly-report.pdf',
          pdfData: r.pdfData || '',
          submittedAt: r.submittedAt?.toDate?.() ?? null
        };
      });
    });

    // Confirmed drops (enrollment history; never deleted).
    this.listen('drops', query(collection(this.firestore, 'enrollmentDrops'), orderBy('droppedAt', 'desc')), (docs) => {
      this.enrollmentDrops = docs.map((d) => {
        const x: any = d.data();
        return {
          id: d.id,
          subjectId: x.subjectId || '',
          subjectCode: x.subjectCode || '',
          studentUid: x.studentUid || '',
          studentName: x.studentName || '',
          studentId: x.studentId || '',
          reason: x.reason || '',
          note: x.note || '',
          droppedByName: x.droppedByName || '',
          droppedAt: x.droppedAt?.toDate?.() ?? null
        };
      });
    });

    // Attendance Audit Trail: every correction request and every completed correction.
    this.listen('requests', collection(this.firestore, 'attendanceReports'), (docs) => {
      this.corrRequests = docs.map((d) => {
        const r: any = d.data();
        return {
          id: d.id,
          uid: r.uid || '',
          studentName: r.studentName || 'Student',
          studentId: r.studentId || '',
          subjectId: r.subjectId || '',
          subjectCode: r.subjectCode || '',
          subjectName: r.subjectName || '',
          teacher: r.teacher || '',
          teacherUid: r.teacherUid || '',
          classDate: r.classDate || '',
          recordedStatus: r.recordedStatus || '',
          problemType: r.problemType || '',
          reason: r.reason || '',
          attachmentName: r.attachmentName || '',
          attachmentType: r.attachmentType || '',
          attachmentData: r.attachmentData || '',
          status: r.status || 'Pending',
          teacherResponse: r.teacherResponse || '',
          correctedStatus: r.correctedStatus || '',
          respondedByName: r.respondedByName || '',
          forwardedToAdmin: r.forwardedToAdmin === true,
          forwardedByName: r.forwardedByName || '',
          approvedByName: r.approvedByName || '',
          createdAt: r.createdAt?.toDate?.() ?? null,
          respondedAt: r.respondedAt?.toDate?.() ?? null,
          responseCount: Array.isArray(r.responseHistory) ? r.responseHistory.length : 0
        };
      }).sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
      if (this.adminReview) this.adminReview = this.corrRequests.find((r) => r.id === this.adminReview!.id) ?? null;
    });

    this.listen('audit', query(collection(this.firestore, 'attendanceAudit'), orderBy('createdAt', 'desc')), (docs) => {
      this.auditEntries = docs.map((d) => toAuditEntry(d.id, d.data()));
    });

    // Chat Support: every conversation, plus the assistant ON/OFF switch.
    this.unsubs.push(this.chatService.watchBotEnabled((enabled) => (this.botEnabled = enabled)));
    this.unsubs.push(this.chatService.watchAllChats((chats) => {
      this.chats = chats;
      this.chatsLoaded = true;
    }, () => (this.chatsLoaded = true)));

    this.listen('activity', query(collection(this.firestore, 'adminActivity'), orderBy('createdAt', 'desc'), limit(100)), (docs) => {
      this.activity = docs.map((d) => {
        const a: any = d.data();
        return {
          id: d.id,
          type: a.type || 'info',
          message: a.message || '',
          createdAt: a.createdAt?.toDate?.() ?? null,
          readBy: Array.isArray(a.readBy) ? a.readBy : [],
          chatId: a.chatId || '',
          reportId: a.reportId || '',
          monthlyReportId: a.monthlyReportId || '',
          subjectId: a.subjectId || '',
          studentUid: a.studentUid || ''
        };
      });
    });

    // The school's attendance policy — read by teacher and student dashboards too.
    this.unsubs.push(runInInjectionContext(this.injector, () =>
      onSnapshot(doc(this.firestore, 'settings', 'attendancePolicy'), (snap) => {
        this.policy = toPolicy(snap.exists() ? snap.data() : null);
        this.policySaved = snap.exists();
        if (!this.policyDirty) this.policyForm = { ...this.policy };
      }, (error) => console.error('POLICY ERROR:', error))
    ) as () => void);

    this.listen('notices', query(collection(this.firestore, 'notifications'), where('type', '==', 'teacherAssignment')), (docs) => {
      this.notices = docs.map((d) => {
        const n: any = d.data();
        return {
          id: d.id,
          targetUid: n.targetUid || '',
          subjectCode: n.subjectCode || '',
          action: n.action || '',
          message: n.message || '',
          read: !!n.read,
          createdAt: n.createdAt?.toDate?.() ?? null
        };
      }).sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
    });

  }

  private listen(key: string, ref: any, onDocs: (docs: any[]) => void): void {
    const unsub = runInInjectionContext(this.injector, () =>
      onSnapshot(ref, (snap: any) => {
        onDocs(snap.docs);
        this.loaded.add(key);
        if (this.loaded.size >= 3) this.loading = false;
      }, (error: any) => {
        console.error(`ADMIN ${key.toUpperCase()} ERROR:`, error);
        this.loaded.add(key);
        if (this.loaded.size >= 3) this.loading = false;
        this.toast(`Could not load ${key}.`, 'error');
      })
    );
    this.unsubs.push(unsub as () => void);
  }

  // ================= DERIVED =================

  get activeSubjects(): SubjectDoc[] {
    return this.subjects.filter((s) => s.status !== 'archived');
  }

  get publishedCount(): number {
    return this.subjects.filter((s) => s.status === 'published').length;
  }

  get draftCount(): number {
    return this.subjects.filter((s) => s.status === 'draft').length;
  }

  get archivedCount(): number {
    return this.subjects.filter((s) => s.status === 'archived').length;
  }

  get unassignedActive(): SubjectDoc[] {
    return this.activeSubjects.filter((s) => !s.teacherUid);
  }

  get studentsWithoutYear(): number {
    return this.students.filter((s) => !s.yearLevel).length;
  }

  subjectById(id: string): SubjectDoc | undefined {
    return this.subjects.find((s) => s.id === id);
  }

  teacherByUid(uid: string): Teacher | undefined {
    return this.teachers.find((t) => t.uid === uid);
  }

  teacherName(uid: string): string {
    return this.teacherByUid(uid)?.fullName || (uid ? 'Unknown teacher' : 'Unassigned');
  }

  assignedTo(teacherUid: string): SubjectDoc[] {
    return this.activeSubjects.filter((s) => s.teacherUid === teacherUid);
  }

  scheduleLabel(days: number[]): string {
    return scheduleLabel(days) || 'No schedule';
  }

  subjectScheduleSummary(s: SubjectDoc): string {
    if (!s.schedules.length) return s.days.length ? `${scheduleLabel(s.days)} · ${s.time} (not in Class Schedules yet)` : 'No schedule yet';
    return s.schedules.map((x) => `${WEEKDAY_NAMES[x.day]} ${timeRangeLabel(x.start, x.end)}`).join(' · ');
  }

  get unreadNotices(): number {
    return this.notices.filter((n) => !n.read).length;
  }

  // ================= SUBJECTS =================

  get filteredSubjects(): SubjectDoc[] {
    const q = this.subjectSearch.trim().toLowerCase();
    return this.subjects.filter((s) =>
      (this.subjectStatusFilter === 'all' || s.status === this.subjectStatusFilter) &&
      (this.subjectYearFilter === 'All' || s.yearLevel === this.subjectYearFilter) &&
      (this.subjectSemFilter === 'All' || s.semester === this.subjectSemFilter) &&
      (!q || s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) ||
        this.teacherName(s.teacherUid).toLowerCase().includes(q))
    );
  }

  private blankForm(): SubjectForm {
    return { code: '', name: '', yearLevel: '', semester: '', days: [], time: '', room: '', termStart: DEFAULT_TERM_START, maxAbsences: null };
  }

  openAddSubject(): void {
    this.editingSubjectId = null;
    this.form = this.blankForm();
    this.formSubmitted = false;
    this.showSubjectForm = true;
  }

  openEditSubject(s: SubjectDoc): void {
    this.editingSubjectId = s.id;
    this.form = {
      code: s.code, name: s.name, yearLevel: s.yearLevel, semester: s.semester, days: [...s.days],
      time: s.time, room: s.room, termStart: s.termStart || DEFAULT_TERM_START, maxAbsences: s.maxAbsences || null
    };
    this.formSubmitted = false;
    this.showSubjectForm = true;
  }

  closeSubjectForm(): void {
    if (!this.formSaving) this.showSubjectForm = false;
  }

  toggleDay(day: number): void {
    this.form.days = this.form.days.includes(day)
      ? this.form.days.filter((d) => d !== day)
      : [...this.form.days, day].sort();
  }

  get formErrors(): Partial<Record<keyof SubjectForm, string>> {

    const e: Partial<Record<keyof SubjectForm, string>> = {};
    const code = this.form.code.trim();

    if (!code) e.code = 'Subject code is required.';
    else if (!/^[A-Za-z]{2,6}\s?\d{2,4}[A-Za-z]?$/.test(code)) e.code = 'Use a code like IT311 or ES211a.';
    else if (!this.editingSubjectId && this.subjectById(subjectIdFor(code))) {
      e.code = `${this.subjectById(subjectIdFor(code))!.code} already exists. Subject codes must be unique.`;
    }

    if (this.form.name.trim().length < 3) e.name = 'Subject name is required.';
    if (!this.form.yearLevel) e.yearLevel = 'Choose a year level.';
    if (!this.form.semester) e.semester = 'Choose a semester.';
    if (!this.form.termStart) e.termStart = 'Choose the first day of classes.';
    if (this.form.maxAbsences !== null && (this.form.maxAbsences < 1 || this.form.maxAbsences > 60)) {
      e.maxAbsences = 'Allowed absences must be between 1 and 60.';
    }

    return e;

  }

  formError(key: keyof SubjectForm): string {
    return this.formSubmitted ? (this.formErrors[key] ?? '') : '';
  }

  // 20% rule from the scheduled class days; two meetings a week until a schedule exists.
  get suggestedMaxAbsences(): number {
    return defaultMaxAbsences(this.form.days.length ? this.form.days : [1, 3]);
  }

  async saveSubject(): Promise<void> {

    this.formSubmitted = true;

    if (this.formSaving || Object.keys(this.formErrors).length) return;

    const editing = this.editingSubjectId;
    const code = this.form.code.trim();
    const id = editing ?? subjectIdFor(code);

    this.formSaving = true;

    try {

      await runInInjectionContext(this.injector, async () => {

        // Re-check on the server right before creating, in case another admin just added it.
        if (!editing && (await getDoc(doc(this.firestore, 'subjects', id))).exists()) {
          throw new Error('duplicate');
        }

        const batch = writeBatch(this.firestore);

        // Class days, times and rooms are managed in Class Schedules.
        const data: any = {
          name: this.form.name.trim(),
          yearLevel: this.form.yearLevel,
          semester: this.form.semester,
          termStart: this.form.termStart,
          maxAbsences: this.form.maxAbsences ?? this.suggestedMaxAbsences,
          updatedAt: serverTimestamp()
        };

        if (editing) {
          batch.update(doc(this.firestore, 'subjects', id), data);
        } else {
          batch.set(doc(this.firestore, 'subjects', id), {
            ...data,
            code,
            days: [],
            time: '',
            room: '',
            schedules: [],
            status: 'draft',
            teacherUid: '',
            teacherName: '',
            studentUids: [],
            accent: ACCENTS[this.subjects.length % ACCENTS.length],
            createdAt: serverTimestamp()
          });
        }

        this.logActivity(batch, editing ? 'subject' : 'subject', editing
          ? `Updated subject ${this.subjectById(id)?.code ?? code}.`
          : `Created subject ${code} — ${data.name} (draft).`);

        await batch.commit();

      });

      this.zone.run(() => {
        this.formSaving = false;
        this.showSubjectForm = false;
        this.toast(editing ? 'Subject updated.' : `${code} created as a draft. Publish it when it's ready for students.`, 'success');
      });

    } catch (error: any) {
      console.error('SAVE SUBJECT ERROR:', error);
      this.zone.run(() => {
        this.formSaving = false;
        this.toast(error?.message === 'duplicate' ? `${code} already exists.` : 'Failed to save the subject.', 'error');
      });
    }

  }

  async loadExampleSubjects(): Promise<void> {

    const missing = EXAMPLE_SUBJECTS.filter((e) => !this.subjectById(subjectIdFor(e.code)));

    if (!missing.length) {
      this.toast('All example subjects already exist.', 'success');
      return;
    }

    this.askConfirm({
      title: 'Load example subjects',
      message: `Create ${missing.map((m) => m.code).join(', ')} as drafts? Existing subjects are not changed.`,
      confirmLabel: `Create ${missing.length}`,
      danger: false,
      action: async () => {
        await runInInjectionContext(this.injector, async () => {
          const batch = writeBatch(this.firestore);
          missing.forEach((m, i) => {
            batch.set(doc(this.firestore, 'subjects', subjectIdFor(m.code)), {
              code: m.code,
              name: m.name,
              yearLevel: m.yearLevel,
              semester: m.semester,
              days: m.days,
              time: m.time,
              room: m.room,
              termStart: DEFAULT_TERM_START,
              maxAbsences: defaultMaxAbsences(m.days),
              status: 'draft',
              teacherUid: '',
              teacherName: '',
              studentUids: [],
              accent: ACCENTS[(this.subjects.length + i) % ACCENTS.length],
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp()
            });
          });
          this.logActivity(batch, 'subject', `Created example subjects: ${missing.map((m) => m.code).join(', ')}.`);
          await batch.commit();
        });
        this.toast(`Created ${missing.length} example subject${missing.length > 1 ? 's' : ''}.`, 'success');
      }
    });

  }

  setStatus(s: SubjectDoc, status: SubjectStatus): void {

    const copy: Record<SubjectStatus, { title: string; message: string; label: string; danger: boolean }> = {
      published: {
        title: `Publish ${s.code}?`,
        message: `${s.studentUids.length} enrolled student${s.studentUids.length === 1 ? '' : 's'} will see ${s.code} on their dashboard${s.teacherUid ? ` with ${this.teacherName(s.teacherUid)} as teacher` : ''}. Publishing does not enroll anyone — manage that in Student Enrollment.`,
        label: 'Publish',
        danger: false
      },
      draft: {
        title: `Unpublish ${s.code}?`,
        message: 'Students will no longer see this subject. Attendance records are kept.',
        label: 'Unpublish',
        danger: false
      },
      archived: {
        title: `Archive ${s.code}?`,
        message: `It will be hidden from students${s.teacherUid ? ` and removed from ${this.teacherName(s.teacherUid)}'s subjects` : ''}. Attendance and enrollment are kept, and you can restore it later as a draft.`,
        label: 'Archive',
        danger: true
      }
    };

    const c = s.status === 'archived' && status === 'draft'
      ? { title: `Restore ${s.code}?`, message: 'It comes back as an unpublished draft with no teacher assigned.', label: 'Restore', danger: false }
      : copy[status];

    this.askConfirm({
      title: c.title,
      message: c.message,
      confirmLabel: c.label,
      danger: c.danger,
      action: async () => {
        await runInInjectionContext(this.injector, async () => {
          const batch = writeBatch(this.firestore);
          const update: any = { status, updatedAt: serverTimestamp() };
          if (status === 'published') update.publishedAt = serverTimestamp();
          // Archiving frees the teacher's slot and tells them.
          if (status === 'archived' && s.teacherUid) {
            update.teacherUid = '';
            update.teacherName = '';
            this.queueAssignmentNotice(batch, s.teacherUid, s, 'unassigned');
          }
          batch.update(doc(this.firestore, 'subjects', s.id), update);
          this.logActivity(batch, 'subject', `${c.label === 'Restore' ? 'Restored' : c.label + (c.label.endsWith('e') ? 'd' : 'ed')} ${s.code}.`);
          await batch.commit();
        });
        this.toast(`${s.code} ${status === 'published' ? 'published' : status === 'archived' ? 'archived' : c.label === 'Restore' ? 'restored as a draft' : 'unpublished'}.`, 'success');
      }
    });

  }

  // ================= ATTENDANCE POLICY =================

  get policyDirty(): boolean {
    const a = this.policyForm, b = this.policy;
    return a.absenceLimit !== b.absenceLimit || a.warningAt !== b.warningAt ||
      a.lateToAbsence !== b.lateToAbsence || a.latesPerAbsence !== b.latesPerAbsence ||
      Number(a.lateThresholdPercent) !== Number(b.lateThresholdPercent) ||
      Number(a.followUpCooldownDays) !== Number(b.followUpCooldownDays);
  }

  get policyError(): string {
    const f = this.policyForm;
    if (!(f.absenceLimit >= 1 && f.absenceLimit <= 60)) return 'The drop value (absences in a row) must be between 1 and 60.';
    if (!(f.warningAt >= 1 && f.warningAt <= f.absenceLimit)) return 'The warning must be at or below the drop value.';
    if (f.lateToAbsence && !(f.latesPerAbsence >= 2 && f.latesPerAbsence <= 10)) return 'Lates per absence must be between 2 and 10.';
    const t = Number(f.lateThresholdPercent);
    if (!(t >= 0 && t <= 100)) return 'Lateness threshold must be between 0 and 100%.';
    if (!(Number(f.followUpCooldownDays) >= 1 && Number(f.followUpCooldownDays) <= 60)) return 'Follow-up cooldown must be between 1 and 60 days.';
    return '';
  }

  resetPolicy(): void {
    this.policyForm = { ...this.policy };
  }

  savePolicy(): void {

    if (this.policyError) {
      this.toast(this.policyError, 'error');
      return;
    }

    const f = {
      ...this.policyForm,
      lateThresholdPercent: Number(this.policyForm.lateThresholdPercent) || 0,
      followUpAfterDays: Number(this.policyForm.followUpAfterDays),
      followUpCooldownDays: Number(this.policyForm.followUpCooldownDays)
    };

    this.askConfirm({
      title: 'Update attendance policy?',
      message: `Automatic drop: after ${f.absenceLimit} absences in a row (per subject)\nWarning: after ${f.warningAt} absences in a row\n` +
        (f.lateToAbsence ? `${f.latesPerAbsence} consecutive lates may be converted to 1 absence (teacher confirms each one).` : 'Late-to-absence conversion: off') +
        `\nLate threshold: ${f.lateThresholdPercent ? f.lateThresholdPercent + '% of the class duration' : 'off (any arrival after the start)'}` +
        `\nReport follow-ups: any time while Pending, at most once every ${f.followUpCooldownDays} day${f.followUpCooldownDays === 1 ? '' : 's'}`,
      confirmLabel: 'Save policy',
      danger: false,
      action: async () => {
        await runInInjectionContext(this.injector, async () => {
          const batch = writeBatch(this.firestore);
          batch.set(doc(this.firestore, 'settings', 'attendancePolicy'), {
            ...f,
            updatedAt: serverTimestamp(),
            updatedBy: this.uid
          }, { merge: true });
          this.logActivity(batch, 'subject', `Attendance policy updated: drop after ${f.absenceLimit} absences in a row, warning at ${f.warningAt} in a row, ` +
            (f.lateToAbsence ? `${f.latesPerAbsence} consecutive lates = 1 absence.` : 'late conversion off.'));
          await batch.commit();
        });
        this.policyForm = { ...f };
        this.toast('Attendance policy saved.', 'success');
      }
    });

  }

  // ================= CLASS SCHEDULES =================

  // Every scheduled slot across active subjects, by day then start time.
  get allSlots(): SlotRow[] {
    return this.activeSubjects
      .flatMap((subject) => subject.schedules.map((slot) => ({ subject, slot })))
      .sort((a, b) => compareSlots(a.slot, b.slot) || a.subject.code.localeCompare(b.subject.code));
  }

  get filteredSlots(): SlotRow[] {
    const q = this.scheduleSearch.trim().toLowerCase();
    return this.allSlots.filter(({ subject, slot }) =>
      (this.scheduleTeacherFilter === 'All' ||
        (this.scheduleTeacherFilter === 'none' ? !subject.teacherUid : subject.teacherUid === this.scheduleTeacherFilter)) &&
      (!q || subject.code.toLowerCase().includes(q) || subject.name.toLowerCase().includes(q) ||
        slot.room.toLowerCase().includes(q) || this.teacherName(subject.teacherUid).toLowerCase().includes(q))
    );
  }

  slotsOnDay(day: number): SlotRow[] {
    return this.filteredSlots.filter((r) => r.slot.day === day);
  }

  get unscheduledSubjects(): SubjectDoc[] {
    return this.activeSubjects.filter((s) => !s.schedules.length);
  }

  timeRange(slot: { start: string; end: string }): string {
    return timeRangeLabel(slot.start, slot.end);
  }

  dayName(day: number | null): string {
    return day === null ? '' : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day];
  }

  openAddSlot(subjectId = ''): void {
    const subject = this.subjectById(subjectId);
    this.editingSlotId = null;
    this.slotForm = { subjectId, day: null, start: '', end: '', room: subject?.room.split(',')[0]?.trim() ?? '' };
    this.slotSubmitted = false;
    this.showSlotForm = true;
  }

  openEditSlot(row: SlotRow): void {
    this.editingSlotId = row.slot.id;
    this.slotForm = { subjectId: row.subject.id, day: row.slot.day, start: row.slot.start, end: row.slot.end, room: row.slot.room };
    this.slotSubmitted = false;
    this.showSlotForm = true;
  }

  closeSlotForm(): void {
    if (!this.slotSaving) this.showSlotForm = false;
  }

  get slotSubject(): SubjectDoc | undefined {
    return this.subjectById(this.slotForm.subjectId);
  }

  // Overlaps with the same subject, the same teacher, or the same classroom.
  get slotConflicts(): string[] {

    const f = this.slotForm;
    const subject = this.slotSubject;

    if (!subject || f.day === null || !f.start || !f.end || f.end <= f.start) return [];

    const candidate = { day: f.day, start: f.start, end: f.end };
    const room = f.room.trim().toLowerCase();
    const conflicts: string[] = [];

    for (const other of this.activeSubjects) {
      for (const slot of other.schedules) {

        if (slot.id === this.editingSlotId || !slotsOverlap(candidate, slot)) continue;

        const when = `${this.dayName(slot.day)} ${this.timeRange(slot)}`;

        if (other.id === subject.id) {
          conflicts.push(`${subject.code} already meets ${when}.`);
        } else if (subject.teacherUid && other.teacherUid === subject.teacherUid) {
          conflicts.push(`${this.teacherName(subject.teacherUid)} already teaches ${other.code} ${when}.`);
        } else if (room && slot.room.trim().toLowerCase() === room) {
          conflicts.push(`${slot.room} is already booked for ${other.code} ${when}.`);
        }

      }
    }

    return conflicts;

  }

  get slotErrors(): Partial<Record<keyof SlotForm | 'conflict', string>> {

    const f = this.slotForm;
    const e: Partial<Record<keyof SlotForm | 'conflict', string>> = {};

    if (!f.subjectId) e.subjectId = 'Choose a subject.';
    if (f.day === null) e.day = 'Choose a day.';
    if (!f.start) e.start = 'Enter a start time.';
    if (!f.end) e.end = 'Enter an end time.';
    else if (f.start && f.end <= f.start) e.end = 'End time must be after the start time.';
    if (f.room.trim().length < 2) e.room = 'Enter the classroom.';
    if (this.slotConflicts.length) e.conflict = 'This schedule conflicts with an existing class.';

    return e;

  }

  slotError(key: keyof SlotForm | 'conflict'): string {
    return this.slotSubmitted ? (this.slotErrors[key] ?? '') : '';
  }

  async saveSlot(): Promise<void> {

    this.slotSubmitted = true;

    const subject = this.slotSubject;

    if (this.slotSaving || !subject || Object.keys(this.slotErrors).length) return;

    const f = this.slotForm;
    const slot: ScheduleSlot = {
      id: this.editingSlotId ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      day: f.day!,
      start: f.start,
      end: f.end,
      room: f.room.trim()
    };

    const next = this.editingSlotId
      ? subject.schedules.map((x) => (x.id === this.editingSlotId ? slot : x))
      : [...subject.schedules, slot];

    const label = `${this.dayName(slot.day)} ${this.timeRange(slot)}, ${slot.room}`;

    this.slotSaving = true;

    try {
      await this.writeSchedule(subject, next, this.editingSlotId
        ? `Updated ${subject.code} schedule: ${label}.`
        : `Added ${subject.code} schedule: ${label}.`);
      this.zone.run(() => {
        this.slotSaving = false;
        this.showSlotForm = false;
        this.toast(`${subject.code} schedule saved${subject.teacherUid ? ` — ${this.teacherName(subject.teacherUid)} notified` : ''}.`, 'success');
      });
    } catch (error) {
      console.error('SAVE SCHEDULE ERROR:', error);
      this.zone.run(() => {
        this.slotSaving = false;
        this.toast('Failed to save the schedule.', 'error');
      });
    }

  }

  removeSlot(row: SlotRow): void {
    const label = `${this.dayName(row.slot.day)} ${this.timeRange(row.slot)}, ${row.slot.room}`;
    this.askConfirm({
      title: `Remove ${row.subject.code} schedule?`,
      message: `${label} will be removed from ${row.subject.code}${row.subject.teacherUid ? ` and from ${this.teacherName(row.subject.teacherUid)}'s schedule` : ''}. Attendance already recorded is kept.`,
      confirmLabel: 'Remove',
      danger: true,
      action: async () => {
        await this.writeSchedule(row.subject, row.subject.schedules.filter((x) => x.id !== row.slot.id),
          `Removed ${row.subject.code} schedule: ${label}.`);
        this.toast(`Removed ${row.subject.code} ${this.dayName(row.slot.day)} schedule.`, 'success');
      }
    });
  }

  // Seeds a subject's schedule from the days/time/room it had before schedules existed.
  importLegacySchedule(subject: SubjectDoc): void {
    const slots = effectiveSlots(subject).filter((x) => x.end > x.start);
    if (!slots.length) {
      this.openAddSlot(subject.id);
      return;
    }
    const withIds = slots.map((x, i) => ({ ...x, id: `${Date.now().toString(36)}${i}` }));
    this.askConfirm({
      title: `Use ${subject.code}'s current times?`,
      message: withIds.map((x) => `${this.dayName(x.day)} ${this.timeRange(x)}${x.room ? ', ' + x.room : ''}`).join('\n'),
      confirmLabel: 'Create schedule',
      danger: false,
      action: async () => {
        await this.writeSchedule(subject, withIds, `Created ${subject.code} schedule from its existing class times.`);
        this.toast(`${subject.code} schedule created.`, 'success');
      }
    });
  }

  // Saves the subject's schedule plus the derived days/time/room older screens
  // read, logs it, and tells the assigned teacher (one notice per subject, updated in place).
  private async writeSchedule(subject: SubjectDoc, slots: ScheduleSlot[], message: string): Promise<void> {

    const sorted = [...slots].sort(compareSlots);

    await runInInjectionContext(this.injector, async () => {

      const batch = writeBatch(this.firestore);

      batch.update(doc(this.firestore, 'subjects', subject.id), {
        schedules: sorted,
        ...legacyScheduleFields(sorted),
        updatedAt: serverTimestamp()
      });

      if (subject.teacherUid) {
        batch.set(doc(this.firestore, 'notifications', `schedule_${subject.id}_${subject.teacherUid}`), {
          type: 'scheduleChange',
          targetUid: subject.teacherUid,
          targetRole: 'teacher',
          subjectId: subject.id,
          subjectCode: subject.code,
          subjectName: subject.name,
          action: 'scheduleUpdated',
          title: 'Class schedule updated',
          message: sorted.length
            ? `${subject.code} now meets ${sorted.map((x) => `${WEEKDAY_NAMES[x.day]} ${timeRangeLabel(x.start, x.end)} (${x.room})`).join(', ')}.`
            : `${subject.code} no longer has scheduled class times.`,
          read: false,
          createdAt: serverTimestamp(),
          createdBy: this.uid
        });
      }

      this.logActivity(batch, 'schedule', message);

      await batch.commit();

    });

  }

  // ================= ASSIGNMENTS =================

  // Keeps each teacher's editable slots in step with Firestore unless they're mid-edit.
  private syncDrafts(): void {
    for (const t of this.activeTeachers) {
      const current = this.assignedTo(t.uid).map((s) => s.id);
      const draft = this.draftAssignments[t.uid];
      if (!draft || !this.isDirty(t.uid, draft)) {
        this.draftAssignments[t.uid] = [current[0] ?? '', current[1] ?? ''];
      }
    }
  }

  private isDirty(teacherUid: string, draft = this.draftAssignments[teacherUid]): boolean {
    const current = this.assignedTo(teacherUid).map((s) => s.id).sort().join('|');
    return [...(draft ?? [])].filter(Boolean).sort().join('|') !== current;
  }

  assignmentDirty(teacherUid: string): boolean {
    return this.isDirty(teacherUid);
  }

  // Options for a slot: active subjects not held by any other teacher — neither
  // saved to them nor picked in their unsaved selections — and not already
  // chosen in this teacher's other slot.
  slotOptions(teacherUid: string, slot: number): SubjectDoc[] {

    const pickedElsewhere = new Set(
      Object.entries(this.draftAssignments)
        .filter(([uid]) => uid !== teacherUid)
        .flatMap(([, ids]) => ids.filter(Boolean))
    );

    const otherSlot = this.draftAssignments[teacherUid]?.[1 - slot];

    return this.activeSubjects.filter((s) =>
      (!s.teacherUid || s.teacherUid === teacherUid) &&
      !pickedElsewhere.has(s.id) &&
      s.id !== otherSlot
    );

  }

  assignmentError(teacherUid: string): string {
    const slots = this.draftAssignments[teacherUid] ?? [];
    const picked = slots.filter(Boolean);
    if (picked.length !== ASSIGNMENTS_PER_TEACHER) return `Choose exactly ${ASSIGNMENTS_PER_TEACHER} subjects.`;
    if (new Set(picked).size !== picked.length) return 'Pick two different subjects.';
    return '';
  }

  resetAssignment(teacherUid: string): void {
    const current = this.assignedTo(teacherUid).map((s) => s.id);
    this.draftAssignments[teacherUid] = [current[0] ?? '', current[1] ?? ''];
  }

  saveAssignment(t: Teacher): void {

    const error = this.assignmentError(t.uid);

    if (error) {
      this.toast(error, 'error');
      return;
    }

    const next = new Set(this.draftAssignments[t.uid].filter(Boolean));
    const current = new Set(this.assignedTo(t.uid).map((s) => s.id));
    const added = [...next].filter((id) => !current.has(id)).map((id) => this.subjectById(id)!).filter(Boolean);
    const removed = [...current].filter((id) => !next.has(id)).map((id) => this.subjectById(id)!).filter(Boolean);

    const conflict = added.find((s) => s.teacherUid && s.teacherUid !== t.uid);
    if (conflict) {
      this.toast(`${conflict.code} is already assigned to ${this.teacherName(conflict.teacherUid)}.`, 'error');
      return;
    }

    const lines = [
      ...added.map((s) => `+ ${s.code} — ${s.name}`),
      ...removed.map((s) => `− ${s.code} — ${s.name}`)
    ];

    this.askConfirm({
      title: `Update ${t.fullName}'s subjects?`,
      message: `${lines.join('\n')}\n\n${t.fullName} will be notified right away.`,
      confirmLabel: 'Save assignments',
      danger: false,
      action: async () => {
        this.assignmentSaving = t.uid;
        try {
          await runInInjectionContext(this.injector, async () => {
            const batch = writeBatch(this.firestore);
            for (const s of added) {
              batch.update(doc(this.firestore, 'subjects', s.id), { teacherUid: t.uid, teacherName: t.fullName, updatedAt: serverTimestamp() });
              this.queueAssignmentNotice(batch, t.uid, s, 'assigned');
            }
            for (const s of removed) {
              batch.update(doc(this.firestore, 'subjects', s.id), { teacherUid: '', teacherName: '', updatedAt: serverTimestamp() });
              this.queueAssignmentNotice(batch, t.uid, s, 'unassigned');
            }
            this.logActivity(batch, 'assignment', `${t.fullName}: ${[...added.map((s) => 'assigned ' + s.code), ...removed.map((s) => 'removed ' + s.code)].join(', ')}.`);
            await batch.commit();
          });
          this.toast(`Saved ${t.fullName}'s assignments and notified them.`, 'success');
        } finally {
          this.assignmentSaving = null;
        }
      }
    });

  }

  get activeTeachers(): Teacher[] {
    return this.teachers.filter((t) => t.active);
  }

  get inactiveTeachers(): Teacher[] {
    return this.teachers.filter((t) => !t.active);
  }

  // ---------- add / edit teacher ----------

  openAddTeacher(): void {
    this.teacherForm = { uid: '', fullName: '', username: '', email: '', contactNumber: '', subjectIds: ['', ''] };
    this.teacherFormSubmitted = false;
  }

  openEditTeacher(t: Teacher): void {
    this.teacherForm = { uid: t.uid, fullName: t.fullName, username: t.username, email: t.email, contactNumber: '', subjectIds: [] };
    this.teacherFormSubmitted = false;
  }

  closeTeacherForm(): void {
    if (this.teacherSaving) return;
    this.teacherForm = null;
  }

  readonly newTeacherPassword = NEW_TEACHER_PASSWORD;

  // Subject choices in the Add Teacher form: active subjects nobody teaches yet,
  // not picked in an unsaved Teacher Assignments row, not chosen in the other slot.
  newTeacherSubjectOptions(slot: number): SubjectDoc[] {
    const pickedElsewhere = new Set(Object.values(this.draftAssignments).flatMap((ids) => ids.filter(Boolean)));
    const otherSlot = this.teacherForm?.subjectIds[1 - slot];
    return this.activeSubjects.filter((s) => !s.teacherUid && !pickedElsewhere.has(s.id) && s.id !== otherSlot);
  }

  get teacherFormErrors(): { fullName?: string; username?: string; email?: string; contactNumber?: string; subjects?: string } {
    const f = this.teacherForm;
    const errors: { fullName?: string; username?: string; email?: string; contactNumber?: string; subjects?: string } = {};
    if (!f) return errors;
    const name = f.fullName.trim();
    const username = f.username.trim().toLowerCase();
    if (name.length < 3) errors.fullName = 'Enter the teacher\'s full name.';
    if (!/^[a-z0-9._]{3,30}$/.test(username)) errors.username = 'Use 3–30 lowercase letters, numbers, dots or underscores.';
    else if (this.teachers.some((t) => t.username === username && t.uid !== f.uid)) errors.username = 'Another teacher already uses this username.';
    if (!f.uid) {
      const email = f.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email address.';
      else if (this.teachers.some((t) => t.email === email)) errors.email = 'Another teacher already uses this email.';
      const contact = f.contactNumber.trim();
      if (contact && !/^\+?[0-9][0-9\s-]{6,18}$/.test(contact)) errors.contactNumber = 'Enter a valid contact number, e.g. 09171234567.';
      // Required only while a free subject exists, so a teacher can still be
      // added (and assigned later) when every subject already has a teacher.
      if (!f.subjectIds.some(Boolean) && this.newTeacherSubjectOptions(0).length) {
        errors.subjects = 'Assign at least one subject so it appears in the welcome email.';
      }
    }
    return errors;
  }

  async saveTeacher(): Promise<void> {

    const f = this.teacherForm;
    this.teacherFormSubmitted = true;
    if (!f || this.teacherSaving || Object.keys(this.teacherFormErrors).length) return;

    this.teacherSaving = true;
    const fullName = f.fullName.trim();
    const username = f.username.trim().toLowerCase();

    try {

      if (f.uid) {
        // Name and username; the subjects they teach show the new name too.
        await runInInjectionContext(this.injector, async () => {
          const batch = writeBatch(this.firestore);
          batch.update(doc(this.firestore, 'teachers', f.uid), { fullName, username, updatedAt: serverTimestamp() });
          for (const s of this.subjects.filter((x) => x.teacherUid === f.uid)) {
            batch.update(doc(this.firestore, 'subjects', s.id), { teacherName: fullName, updatedAt: serverTimestamp() });
          }
          this.logActivity(batch, 'assignment', `Updated teacher ${fullName} (${username}).`);
          await batch.commit();
        });
        this.zone.run(() => {
          this.teacherSaving = false;
          this.teacherForm = null;
          this.toast(`Saved ${fullName}'s details.`, 'success');
        });
        return;
      }

      // New login in Firebase Authentication (separate app instance), then the
      // teachers/{uid} record written by this administrator.
      const email = f.email.trim().toLowerCase();
      const signupApp = initFirebaseApp(environment.firebase, `teacher-signup-${Date.now()}`);
      let uid = '';
      try {
        const signupAuth = getAppAuth(signupApp);
        const credential = await createUserWithEmailAndPassword(signupAuth, email, NEW_TEACHER_PASSWORD);
        uid = credential.user.uid;
        await signOutApp(signupAuth);
      } finally {
        await deleteApp(signupApp);
      }

      // Subjects chosen in the form, re-checked against the live list.
      const picked = f.subjectIds.filter(Boolean).map((id) => this.subjectById(id)).filter((s): s is SubjectDoc => !!s);
      const taken = picked.find((s) => !!s.teacherUid);
      const assign = taken ? [] : picked;
      const contactNumber = f.contactNumber.trim();

      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        batch.set(doc(this.firestore, 'teachers', uid), {
          uid,
          username,
          email,
          fullName,
          contactNumber,
          role: 'teacher',
          photoURL: '',
          passwordChanged: false,
          active: true,
          createdAt: serverTimestamp(),
          createdBy: this.uid
        });
        // Same writes as Teacher Assignments → Save & notify.
        for (const s of assign) {
          batch.update(doc(this.firestore, 'subjects', s.id), { teacherUid: uid, teacherName: fullName, updatedAt: serverTimestamp() });
          this.queueAssignmentNotice(batch, uid, s, 'assigned');
        }
        this.logActivity(batch, 'assignment', `Added teacher ${fullName} (${username})` +
          (assign.length ? `, assigned ${assign.map((s) => s.code).join(', ')}.` : '.'));
        await batch.commit();
      });

      // The account is saved; now the email (free Firebase sign-in link, sent
      // once here). The link opens the Teacher Account page with the details.
      const emailError = await this.sendTeacherAccountEmail(email, uid);

      this.zone.run(() => {
        this.teacherSaving = false;
        this.teacherForm = null;
        const base = `${fullName} can now sign in at Teacher Login with "${username}" and the default password ${NEW_TEACHER_PASSWORD}.`;
        const note = taken ? ` ${taken.code} was just assigned to another teacher, so assign subjects below.` : '';
        this.toast(emailError
          ? `${base}${note} The welcome email could not be sent: ${emailError}`
          : `${base}${note} A link to their account details was emailed to ${email}.`, emailError ? 'error' : 'success');
      });

    } catch (error: any) {
      console.error('SAVE TEACHER ERROR:', error);
      const code = error?.code || '';
      this.zone.run(() => {
        this.teacherSaving = false;
        this.toast(
          code === 'auth/email-already-in-use' ? 'That email already has a login. Use a different email.'
            : code === 'auth/weak-password' ? 'The initial password is too weak.'
            : code === 'auth/invalid-email' ? 'That email address is not valid.'
            : 'Could not save the teacher. Nothing was changed — please try again.',
          'error'
        );
      });
    }

  }

  // Firebase Authentication's own sign-in link email — free, no backend needed.
  // Returns '' when it was sent, otherwise a short reason to show the admin.
  private async sendTeacherAccountEmail(email: string, teacherUid: string): Promise<string> {
    try {
      await this.authService.sendTeacherAccountLink(email, teacherUid);
      return '';
    } catch (error: any) {
      console.error('TEACHER EMAIL ERROR:', error);
      const code = String(error?.code || '');
      if (code === 'auth/operation-not-allowed') return 'turn on "Email link (passwordless sign-in)" in Firebase Console → Authentication → Sign-in method → Email/Password.';
      if (code === 'auth/unauthorized-continue-uri') return 'add this site\'s domain under Firebase Console → Authentication → Settings → Authorized domains.';
      if (code === 'auth/too-many-requests' || code === 'auth/quota-exceeded') return 'the daily email limit was reached. Try again tomorrow.';
      if (code === 'auth/network-request-failed') return 'network error.';
      return error?.message || 'unknown error.';
    }
  }

  // ---------- deactivate / reactivate ----------
  // Records (attendance, reports, audit) stay; their subjects become unassigned
  // so they can be given to another teacher.

  deactivateTeacher(t: Teacher): void {
    const held = this.subjects.filter((s) => s.teacherUid === t.uid);
    this.askConfirm({
      title: `Deactivate ${t.fullName}?`,
      message: `${t.fullName} will no longer be able to sign in.` +
        (held.length ? `\n\nUnassigned (notified): ${held.map((s) => s.code).join(', ')}. Assign them to another teacher afterwards.` : '') +
        `\n\nTheir attendance records, reports and audit history are kept.`,
      confirmLabel: 'Deactivate',
      danger: true,
      action: async () => {
        await runInInjectionContext(this.injector, async () => {
          const batch = writeBatch(this.firestore);
          batch.update(doc(this.firestore, 'teachers', t.uid), { active: false, deactivatedAt: serverTimestamp(), deactivatedBy: this.uid, updatedAt: serverTimestamp() });
          for (const s of held) {
            batch.update(doc(this.firestore, 'subjects', s.id), { teacherUid: '', teacherName: '', updatedAt: serverTimestamp() });
            this.queueAssignmentNotice(batch, t.uid, s, 'unassigned');
          }
          this.logActivity(batch, 'assignment', `Deactivated ${t.fullName}${held.length ? ' and unassigned ' + held.map((s) => s.code).join(', ') : ''}.`);
          await batch.commit();
        });
        delete this.draftAssignments[t.uid];
        this.toast(`${t.fullName} was deactivated.`, 'success');
      }
    });
  }

  reactivateTeacher(t: Teacher): void {
    this.askConfirm({
      title: `Reactivate ${t.fullName}?`,
      message: `${t.fullName} will be able to sign in again. Assign two subjects to them afterwards.`,
      confirmLabel: 'Reactivate',
      danger: false,
      action: async () => {
        await runInInjectionContext(this.injector, async () => {
          const batch = writeBatch(this.firestore);
          batch.update(doc(this.firestore, 'teachers', t.uid), { active: true, updatedAt: serverTimestamp() });
          this.logActivity(batch, 'assignment', `Reactivated ${t.fullName}.`);
          await batch.commit();
        });
        this.toast(`${t.fullName} was reactivated.`, 'success');
      }
    });
  }

  // One notification per teacher+subject (fixed doc ID): a later change to the
  // same pair overwrites it as unread instead of piling up duplicates.
  private queueAssignmentNotice(batch: any, teacherUid: string, s: SubjectDoc, action: 'assigned' | 'unassigned'): void {
    const assigned = action === 'assigned';
    batch.set(doc(this.firestore, 'notifications', `assign_${s.id}_${teacherUid}`), {
      type: 'teacherAssignment',
      targetUid: teacherUid,
      targetRole: 'teacher',
      subjectId: s.id,
      subjectCode: s.code,
      subjectName: s.name,
      action,
      title: assigned ? 'New subject assigned' : 'Subject assignment removed',
      message: assigned
        ? `You have been assigned to teach ${s.code} — ${s.name} (${s.yearLevel || 'year level not set'}, ${s.semester || 'semester not set'}).`
        : `${s.code} — ${s.name} is no longer assigned to you.`,
      read: false,
      createdAt: serverTimestamp(),
      createdBy: this.uid
    });
  }

  // ================= ENROLLMENT =================

  get enrollSubject(): SubjectDoc | undefined {
    return this.subjectById(this.enrollSubjectId);
  }

  resetEnrollDraft(): void {
    if (this.enrollSaving) return;
    this.enrollDraft = new Set(this.enrollSubject?.studentUids ?? []);
  }

  selectEnrollSubject(id: string): void {
    if (this.enrollDirty && !confirm('Discard unsaved enrollment changes?')) return;
    this.enrollSubjectId = id;
    this.enrollDraft = new Set(this.enrollSubject?.studentUids ?? []);
  }

  isEligible(student: Student, subject = this.enrollSubject): boolean {
    return !!subject && !!subject.yearLevel && student.yearLevel === subject.yearLevel;
  }

  get enrollRows(): Student[] {
    const q = this.enrollSearch.trim().toLowerCase();
    return this.students.filter((s) =>
      (!this.enrollEligibleOnly || this.isEligible(s) || this.enrollDraft.has(s.uid)) &&
      (!q || s.fullName.toLowerCase().includes(q) || s.studentId.includes(q))
    );
  }

  get eligibleCount(): number {
    return this.students.filter((s) => this.isEligible(s)).length;
  }

  toggleEnroll(uid: string): void {
    if (this.enrollDraft.has(uid)) this.enrollDraft.delete(uid);
    else this.enrollDraft.add(uid);
    this.enrollDraft = new Set(this.enrollDraft);
  }

  enrollAllEligible(): void {
    for (const s of this.students) if (this.isEligible(s)) this.enrollDraft.add(s.uid);
    this.enrollDraft = new Set(this.enrollDraft);
  }

  get enrollDirty(): boolean {
    const current = new Set(this.enrollSubject?.studentUids ?? []);
    return current.size !== this.enrollDraft.size || [...this.enrollDraft].some((u) => !current.has(u));
  }

  async saveEnrollment(): Promise<void> {

    const subject = this.enrollSubject;

    if (!subject || !this.enrollDirty || this.enrollSaving) return;

    const before = new Set(subject.studentUids);
    const added = [...this.enrollDraft].filter((u) => !before.has(u)).length;
    const removed = [...before].filter((u) => !this.enrollDraft.has(u)).length;

    this.askConfirm({
      title: `Update enrollment for ${subject.code}?`,
      message: `${added} student${added === 1 ? '' : 's'} added, ${removed} removed. ${subject.status === 'published' ? 'Changes appear on their dashboards immediately.' : 'Students will see it once the subject is published.'}`,
      confirmLabel: 'Save enrollment',
      danger: removed > 0,
      action: async () => {
        this.enrollSaving = true;
        try {
          await runInInjectionContext(this.injector, async () => {
            const batch = writeBatch(this.firestore);
            batch.update(doc(this.firestore, 'subjects', subject.id), {
              studentUids: [...this.enrollDraft].sort(),
              updatedAt: serverTimestamp()
            });
            // Tell the subject's teacher about each change (one notice per student).
            if (subject.teacherUid) {
              const nameOf = (uid: string) => this.students.find((x) => x.uid === uid);
              for (const uid of [...this.enrollDraft].filter((u) => !before.has(u))) {
                const st = nameOf(uid);
                batch.set(doc(this.firestore, 'notifications', `enroll_${subject.id}_${uid}`), {
                  type: 'studentAdded', targetUid: subject.teacherUid, targetRole: 'teacher',
                  subjectId: subject.id, subjectCode: subject.code, subjectName: subject.name,
                  studentUid: uid, studentName: st?.fullName || 'A student', studentId: st?.studentId || '',
                  title: 'New Student Enrolled',
                  message: `${st?.fullName || 'A student'}${st?.studentId ? ' (' + st.studentId + ')' : ''} has been enrolled in ${subject.code} — ${subject.name}.`,
                  read: false, createdAt: serverTimestamp(), createdBy: this.uid
                });
              }
              for (const uid of [...before].filter((u) => !this.enrollDraft.has(u))) {
                const st = nameOf(uid);
                batch.set(doc(this.firestore, 'notifications', `unenroll_${subject.id}_${uid}`), {
                  type: 'studentDropped', targetUid: subject.teacherUid, targetRole: 'teacher',
                  subjectId: subject.id, subjectCode: subject.code, subjectName: subject.name,
                  studentUid: uid, studentName: st?.fullName || 'A student', studentId: st?.studentId || '',
                  title: `Student removed · ${subject.code}`,
                  message: `${st?.fullName || 'A student'}${st?.studentId ? ' (' + st.studentId + ')' : ''} was removed from ${subject.code} — ${subject.name}. Their earlier attendance records are kept.`,
                  read: false, createdAt: serverTimestamp(), createdBy: this.uid
                });
              }
            }
            this.logActivity(batch, 'enrollment', `${subject.code}: ${added} enrolled, ${removed} removed (${this.enrollDraft.size} total).`);
            await batch.commit();
          });
          this.toast(`Enrollment for ${subject.code} saved.`, 'success');
        } finally {
          this.enrollSaving = false;
        }
      }
    });

  }

  isEnrolledNow(student: Student): boolean {
    return !!this.enrollSubject?.studentUids.includes(student.uid);
  }

  // Most recent confirmed drop of this student from the selected subject.
  lastDrop(student: Student): EnrollmentDrop | undefined {
    const subject = this.enrollSubject;
    return subject ? this.enrollmentDrops.find((d) => d.subjectId === subject.id && d.studentUid === student.uid) : undefined;
  }

  get subjectDrops(): EnrollmentDrop[] {
    const subject = this.enrollSubject;
    return subject ? this.enrollmentDrops.filter((d) => d.subjectId === subject.id) : [];
  }

  openDrop(student: Student): void {
    if (this.enrollDirty) {
      this.toast('Save or undo your enrollment changes before removing a student.', 'error');
      return;
    }
    if (!this.isEnrolledNow(student)) {
      this.toast(`${student.fullName} is not enrolled in this subject.`, 'error');
      return;
    }
    this.dropTarget = student;
    this.dropReason = DROP_REASONS[0];
    this.dropNote = '';
    this.dropConfirmed = false;
    this.dropSubmitted = false;
  }

  closeDrop(): void {
    if (this.dropSaving) return;
    this.dropTarget = null;
  }

  get dropError(): string {
    if (!this.dropConfirmed) return 'Tick the box to confirm the student officially dropped this subject.';
    if (this.dropReason === 'Other (see note)' && this.dropNote.trim().length < 5) return 'Explain the reason in the note (at least 5 characters).';
    return '';
  }

  // Removes the student from this subject only. Attendance, reports and the
  // audit trail are untouched; a permanent drop record keeps the history.
  async confirmDrop(): Promise<void> {

    const student = this.dropTarget;
    const subject = this.enrollSubject;
    this.dropSubmitted = true;
    if (!student || !subject || this.dropSaving || this.dropError) return;

    if (!subject.studentUids.includes(student.uid)) {
      this.dropTarget = null;
      this.toast(`${student.fullName} was already removed from ${subject.code}.`, 'error');
      return;
    }

    this.dropSaving = true;
    const reason = this.dropReason;
    const note = this.dropNote.trim();
    const date = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const why = reason + (note ? ` — ${note}` : '');
    let dropId = '';

    try {

      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        const dropRef = doc(collection(this.firestore, 'enrollmentDrops'));
        dropId = dropRef.id;
        batch.update(doc(this.firestore, 'subjects', subject.id), { studentUids: arrayRemove(student.uid), updatedAt: serverTimestamp() });
        batch.set(dropRef, {
          subjectId: subject.id,
          subjectCode: subject.code,
          subjectName: subject.name,
          teacherUid: subject.teacherUid,
          studentUid: student.uid,
          studentName: student.fullName,
          studentId: student.studentId,
          reason,
          note,
          droppedBy: this.uid,
          droppedByName: this.adminName,
          droppedAt: serverTimestamp()
        });
        this.logActivity(batch, 'enrollment', `Removed ${student.fullName} (${student.studentId || 'no ID'}) from ${subject.code}: ${why}.`);
        await batch.commit();
      });

    } catch (error) {
      console.error('DROP ERROR:', error);
      this.zone.run(() => {
        this.dropSaving = false;
        this.toast(`Could not remove ${student.fullName}. Nothing was changed — please try again.`, 'error');
      });
      return;
    }

    // Saved — now notify (fixed IDs per drop, so a retry never duplicates).
    let notified = true;
    try {
      await runInInjectionContext(this.injector, async () => {
        if (subject.teacherUid) {
          await setDoc(doc(this.firestore, 'notifications', `drop_${dropId}_teacher`), {
            type: 'studentDropped', targetUid: subject.teacherUid, targetRole: 'teacher',
            subjectId: subject.id, subjectCode: subject.code, subjectName: subject.name,
            studentUid: student.uid, studentName: student.fullName, studentId: student.studentId, dropId,
            title: `Student dropped · ${subject.code}`,
            message: `${student.fullName}${student.studentId ? ' (' + student.studentId + ')' : ''} was removed from ${subject.code} — ${subject.name} on ${date}. Reason: ${why}. Their earlier attendance records are kept.`,
            read: false, createdAt: serverTimestamp(), createdBy: this.uid
          });
        }
        await setDoc(doc(this.firestore, 'notifications', `drop_${dropId}_student`), {
          type: 'enrollmentDropped', targetUid: student.uid, targetRole: 'student',
          subjectId: subject.id, subjectCode: subject.code, subjectName: subject.name, dropId,
          title: `Enrollment removed · ${subject.code}`,
          message: `Your enrollment in ${subject.code} — ${subject.name} was removed on ${date} because you were confirmed to have dropped it. Reason: ${why}. Your previous attendance records are kept. If this is a mistake, contact the school office.`,
          read: false, createdAt: serverTimestamp(), createdBy: this.uid
        });
      });
    } catch (error) {
      console.error('DROP NOTIFICATION ERROR:', error);
      notified = false;
    }

    this.zone.run(() => {
      this.enrollDraft.delete(student.uid);
      this.enrollDraft = new Set(this.enrollDraft);
      this.dropSaving = false;
      this.dropTarget = null;
      this.toast(notified
        ? `${student.fullName} was removed from ${subject.code}. The ${subject.teacherUid ? 'teacher and student were' : 'student was'} notified.`
        : `${student.fullName} was removed from ${subject.code}, but a notification could not be sent.`, notified ? 'success' : 'error');
    });

  }

  async setYearLevel(student: Student, yearLevel: string): Promise<void> {

    if (student.yearLevel === yearLevel) return;

    this.yearLevelSaving = student.uid;

    try {
      await runInInjectionContext(this.injector, () =>
        updateDoc(doc(this.firestore, 'users', student.uid), { yearLevel })
      );
      this.zone.run(() => {
        student.yearLevel = yearLevel;
        this.toast(`${student.fullName} set to ${yearLevel || 'no year level'}.`, 'success');
      });
    } catch (error) {
      console.error('YEAR LEVEL ERROR:', error);
      this.zone.run(() => this.toast('Could not update the year level.', 'error'));
    } finally {
      this.zone.run(() => (this.yearLevelSaving = null));
    }

  }

  // ================= NOTIFICATIONS =================

  get filteredActivity(): Activity[] {
    const q = this.activitySearch.trim().toLowerCase();
    return this.activity.filter((a) =>
      (this.activityFilter === 'all' || a.type === this.activityFilter) &&
      (!q || a.message.toLowerCase().includes(q))
    );
  }

  get unseenActivity(): number {
    return this.activity.filter((a) => this.isUnread(a)).length;
  }

  isUnread(a: Activity): boolean {
    return !!this.uid && !a.readBy.includes(this.uid);
  }

  // Opening the panel clears the badge at once and marks every unread item as
  // read for this administrator in Firestore, so they never count again.
  toggleBell(): void {
    if (this.showBell) {
      this.closeBell();
      return;
    }

    const unread = this.activity.filter((a) => this.isUnread(a));

    this.freshIds = new Set(unread.map((a) => a.id));
    this.showBell = true;

    if (!unread.length) return;

    // Optimistic: the badge drops to 0 before the write finishes.
    unread.forEach((a) => (a.readBy = [...a.readBy, this.uid]));

    this.markActivityRead(unread.map((a) => a.id));
  }

  // ================= STUDENT MANAGEMENT =================

  get managedStudents(): Student[] {
    const q = this.smSearch.trim().toLowerCase();
    return this.students
      .filter((s) => !q || s.studentId.toLowerCase().includes(q) || s.fullName.toLowerCase().includes(q))
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0) || a.fullName.localeCompare(b.fullName));
  }

  isNewStudent(s: Student): boolean {
    return !!s.createdAt && Date.now() - s.createdAt.getTime() < NEW_STUDENT_DAYS * 24 * 60 * 60 * 1000;
  }

  get newStudentCount(): number {
    return this.students.filter((s) => this.isNewStudent(s)).length;
  }

  // ---------- view student: supporting photos ----------

  openStudentDetail(st: Student): void {
    this.studentDetail = st;
    this.loadStudentProofs(st.uid);
  }

  private async loadStudentProofs(uid: string): Promise<void> {
    this.studentProofs = { uid, loading: true, error: '', items: [] };
    try {
      const snap = await runInInjectionContext(this.injector, () =>
        getDocs(query(collection(this.firestore, 'attendanceProofs'), where('studentUid', '==', uid))));
      if (this.studentProofs?.uid !== uid) return;
      this.studentProofs = {
        uid, loading: false, error: '',
        items: snap.docs.map((d) => {
          const p: any = d.data();
          return { id: d.id, subjectCode: p.subjectCode || '', date: p.date || '', status: p.status || '', fileName: p.fileName || 'photo.jpg', teacherName: p.teacherName || '', dataUrl: p.dataUrl || '' };
        }).sort((a, b) => b.date.localeCompare(a.date))
      };
    } catch (error) {
      console.error('PROOFS LOAD ERROR:', error);
      if (this.studentProofs?.uid === uid) this.studentProofs = { uid, loading: false, error: 'Supporting documents could not be loaded.', items: [] };
    }
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  openProofView(st: Student, p: { subjectCode: string; date: string; status: string; fileName: string; teacherName: string; dataUrl: string }): void {
    this.proofView = {
      title: `${st.fullName} · ${p.status}`,
      subtitle: `${p.subjectCode} · ${p.date}${p.teacherName ? ' · uploaded by ' + p.teacherName : ''}`,
      fileName: p.fileName,
      dataUrl: p.dataUrl
    };
  }

  // ---------- edit student (enrollment) ----------
  // Enrollment lives on subjects/{id}.studentUids — the same field the Student
  // Enrollment page and Add Student use — so each subject's assigned teacher
  // sees the change live. The student record, login and attendance are untouched.

  openEditStudent(st: Student): void {
    this.editStudent = {
      student: st,
      yearLevel: st.yearLevel,
      subjectIds: new Set(this.activeSubjects.filter((s) => s.studentUids.includes(st.uid)).map((s) => s.id))
    };
  }

  closeEditStudent(): void {
    if (!this.editStudentSaving) this.editStudent = null;
  }

  // A Set, so the same subject can never be picked twice.
  toggleEditSubject(id: string): void {
    const e = this.editStudent;
    if (!e) return;
    if (e.subjectIds.has(id)) e.subjectIds.delete(id);
    else e.subjectIds.add(id);
    e.subjectIds = new Set(e.subjectIds);
  }

  // Compared with the live subject list, so a subject enrolled meanwhile isn't added twice.
  get editStudentChanges(): { added: SubjectDoc[]; removed: SubjectDoc[]; yearChanged: boolean } {
    const e = this.editStudent;
    if (!e) return { added: [], removed: [], yearChanged: false };
    const uid = e.student.uid;
    return {
      added: this.activeSubjects.filter((s) => e.subjectIds.has(s.id) && !s.studentUids.includes(uid)),
      removed: this.activeSubjects.filter((s) => !e.subjectIds.has(s.id) && s.studentUids.includes(uid)),
      yearChanged: (e.yearLevel || '') !== (e.student.yearLevel || '')
    };
  }

  // Archived subjects stay as they are (not editable here).
  archivedSubjectsOf(st: Student): SubjectDoc[] {
    return this.subjects.filter((s) => s.status === 'archived' && s.studentUids.includes(st.uid));
  }

  saveEditStudent(): void {

    const e = this.editStudent;
    if (!e || this.editStudentSaving) return;

    const { added, removed, yearChanged } = this.editStudentChanges;

    if (!added.length && !removed.length && !yearChanged) {
      this.toast('No changes to save.', 'error');
      return;
    }

    if (removed.length) {
      this.askConfirm({
        title: `Remove ${e.student.fullName} from ${removed.map((s) => s.code).join(', ')}?`,
        message: `Their attendance history in ${removed.length === 1 ? 'that subject' : 'those subjects'} is kept. ` +
          (added.length ? `They will also be enrolled in ${added.map((s) => s.code).join(', ')}. ` : '') +
          'The assigned teachers are notified.',
        confirmLabel: 'Save changes',
        danger: true,
        action: () => this.commitEditStudent()
      });
      return;
    }

    this.commitEditStudent();

  }

  private async commitEditStudent(): Promise<void> {

    const e = this.editStudent;
    if (!e) return;

    const st = e.student;
    const { added, removed, yearChanged } = this.editStudentChanges;
    const when = new Date().toLocaleString('en-US', { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const who = `${st.fullName}${st.studentId ? ' (' + st.studentId + ')' : ''}`;

    this.editStudentSaving = true;

    try {

      await runInInjectionContext(this.injector, async () => {

        const batch = writeBatch(this.firestore);

        if (yearChanged) batch.update(doc(this.firestore, 'users', st.uid), { yearLevel: e.yearLevel });

        // arrayUnion/arrayRemove change only this student's entry in each subject.
        for (const s of added) {
          batch.update(doc(this.firestore, 'subjects', s.id), { studentUids: arrayUnion(st.uid), updatedAt: serverTimestamp() });
          // Only the teacher assigned to this subject; fixed ID per subject + student,
          // so saving again updates the same notice instead of adding another.
          if (s.teacherUid) {
            batch.set(doc(this.firestore, 'notifications', `enroll_${s.id}_${st.uid}`), {
              type: 'studentAdded', targetUid: s.teacherUid, targetRole: 'teacher',
              subjectId: s.id, subjectCode: s.code, subjectName: s.name,
              studentUid: st.uid, studentName: st.fullName, studentId: st.studentId,
              title: 'New Student Enrollment',
              message: `${who} has been newly enrolled in ${s.code} — ${s.name} on ${when}. The student has been added to your subject's student list.`,
              read: false, createdAt: serverTimestamp(), createdBy: this.uid
            });
          }
        }

        for (const s of removed) {
          batch.update(doc(this.firestore, 'subjects', s.id), { studentUids: arrayRemove(st.uid), updatedAt: serverTimestamp() });
          if (s.teacherUid) {
            batch.set(doc(this.firestore, 'notifications', `unenroll_${s.id}_${st.uid}`), {
              type: 'studentDropped', targetUid: s.teacherUid, targetRole: 'teacher',
              subjectId: s.id, subjectCode: s.code, subjectName: s.name,
              studentUid: st.uid, studentName: st.fullName, studentId: st.studentId,
              title: `Student removed · ${s.code}`,
              message: `${who} was removed from ${s.code} — ${s.name} on ${when}. Their earlier attendance records are kept.`,
              read: false, createdAt: serverTimestamp(), createdBy: this.uid
            });
          }
        }

        const parts = [
          ...(added.length ? [`enrolled in ${added.map((s) => s.code).join(', ')}`] : []),
          ...(removed.length ? [`removed from ${removed.map((s) => s.code).join(', ')}`] : []),
          ...(yearChanged ? [`year level set to ${e.yearLevel || 'none'}`] : [])
        ];
        this.logActivity(batch, 'enrollment', `Edited ${who}: ${parts.join('; ')}.`);

        await batch.commit();

      });

      const unassigned = added.filter((s) => !s.teacherUid).map((s) => s.code);

      this.zone.run(() => {
        if (yearChanged) st.yearLevel = e.yearLevel;
        this.editStudentSaving = false;
        this.editStudent = null;
        this.toast(`Saved ${st.fullName}'s enrollment.` +
          (added.some((s) => s.teacherUid) ? ' The assigned teachers were notified.' : '') +
          (unassigned.length ? ` ${unassigned.join(', ')} has no teacher yet, so no one was notified for it.` : ''), 'success');
      });

    } catch (error) {
      console.error('EDIT STUDENT ERROR:', error);
      this.zone.run(() => {
        this.editStudentSaving = false;
        this.toast(`Could not save ${st.fullName}'s changes. Nothing was changed — please try again.`, 'error');
      });
    }

  }

  subjectsOf(s: Student): SubjectDoc[] {
    return this.subjects.filter((x) => x.studentUids.includes(s.uid));
  }

  openAddStudent(): void {
    this.studentForm = { studentId: '', fullName: '', email: '', subjectIds: [] };
    this.studentFormSubmitted = false;
    this.idTaken = false;
    this.emailTaken = false;
    this.nameConfirmed = false;
  }

  // Same normalisation everywhere: trimmed; IDs and emails compared without case.
  private normId(v: string): string { return v.trim().toLowerCase(); }
  private normEmail(v: string): string { return v.trim().toLowerCase(); }
  private normName(v: string): string { return v.trim().replace(/\s+/g, ' ').toLowerCase(); }

  // Students already registered with this full name (a warning, not a block).
  get sameNameStudents(): Student[] {
    const name = this.normName(this.studentForm?.fullName || '');
    return name.length < 3 ? [] : this.students.filter((s) => this.normName(s.fullName) === name);
  }

  onStudentFieldChange(field: 'id' | 'email' | 'name'): void {
    if (field === 'name') { this.nameConfirmed = false; return; }
    if (this.dupTimer) clearTimeout(this.dupTimer);
    this.dupTimer = setTimeout(() => this.checkDuplicates(), 400);
  }

  // Queries Firestore (not just this page's list): student IDs in any letter
  // case, and the email on any student, other user record or teacher.
  private async findDuplicates(rawId: string, rawEmail: string): Promise<{ id: boolean; email: boolean }> {
    const id = rawId.trim();
    const email = this.normEmail(rawEmail);
    const idVariants = Array.from(new Set([id, id.toUpperCase(), id.toLowerCase()])).filter(Boolean);
    const [byId, byEmail, teacherEmail] = await runInInjectionContext(this.injector, () => Promise.all([
      idVariants.length ? getDocs(query(collection(this.firestore, 'users'), where('studentId', 'in', idVariants))) : Promise.resolve(null),
      email ? getDocs(query(collection(this.firestore, 'users'), where('email', '==', email))) : Promise.resolve(null),
      email ? getDocs(query(collection(this.firestore, 'teachers'), where('email', '==', email))) : Promise.resolve(null)
    ]));
    return {
      id: !!id && (!!byId && !byId.empty || this.students.some((s) => this.normId(s.studentId) === this.normId(id))),
      email: !!email && ((!!byEmail && !byEmail.empty) || (!!teacherEmail && !teacherEmail.empty) || this.students.some((s) => this.normEmail(s.email) === email))
    };
  }

  private async checkDuplicates(): Promise<void> {
    const f = this.studentForm;
    if (!f) return;
    const run = ++this.dupRun;
    this.dupChecking = true;
    try {
      const found = await this.findDuplicates(f.studentId, f.email);
      if (run !== this.dupRun || this.studentForm !== f) return;
      this.zone.run(() => {
        this.idTaken = found.id;
        this.emailTaken = found.email;
        this.dupChecking = false;
      });
    } catch (error) {
      console.error('DUPLICATE CHECK ERROR:', error);
      this.zone.run(() => (this.dupChecking = false));
    }
  }

  closeAddStudent(): void {
    if (this.studentSaving) return;
    this.studentForm = null;
  }

  toggleFormSubject(id: string): void {
    const f = this.studentForm;
    if (!f) return;
    f.subjectIds = f.subjectIds.includes(id) ? f.subjectIds.filter((x) => x !== id) : [...f.subjectIds, id];
  }

  get studentFormErrors(): { studentId?: string; fullName?: string; email?: string } {
    const f = this.studentForm;
    const errors: { studentId?: string; fullName?: string; email?: string } = {};
    if (!f) return errors;
    const id = f.studentId.trim();
    const email = f.email.trim().toLowerCase();
    if (!id) errors.studentId = 'Enter the Student ID Number.';
    else if (!/^[A-Za-z0-9-]{4,20}$/.test(id)) errors.studentId = 'Use 4–20 letters, numbers or dashes (e.g. 2026-001).';
    else if (this.idTaken || this.students.some((s) => this.normId(s.studentId) === this.normId(id))) errors.studentId = 'This student ID number is already registered. Please enter a different ID number.';
    if (f.fullName.trim().length < 3) errors.fullName = 'Enter the student\'s full name.';
    if (!email) errors.email = 'Enter the student\'s email address.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = 'Enter a valid email address.';
    else if (this.emailTaken || this.students.some((s) => this.normEmail(s.email) === email)) errors.email = 'This email address is already associated with an existing account. Please use a different email address.';
    return errors;
  }

  // Creates the Firebase Authentication login (separate app instance, so the
  // administrator stays signed in), then the users/{uid} profile, enrollment,
  // teacher notifications and activity log in one batch. If the batch fails
  // the new login is deleted again, so no half-created account remains.
  async saveStudent(): Promise<void> {

    const f = this.studentForm;
    this.studentFormSubmitted = true;
    if (!f || this.studentSaving || Object.keys(this.studentFormErrors).length) return;

    if (this.sameNameStudents.length && !this.nameConfirmed) {
      this.toast('A student with this full name is already registered. Confirm they are a different person before adding.', 'error');
      return;
    }

    // Set before any await, so rapid repeated clicks can't start a second run.
    this.studentSaving = true;
    const studentId = f.studentId.trim();
    const fullName = f.fullName.trim().replace(/\s+/g, ' ');
    const email = f.email.trim().toLowerCase();
    const subjects = f.subjectIds.map((id) => this.subjectById(id)).filter((s): s is SubjectDoc => !!s);
    const [firstName, ...rest] = fullName.split(' ');

    try {

      // Re-check against the database right before creating anything.
      const found = await this.findDuplicates(studentId, email);
      if (found.id) {
        this.zone.run(() => (this.idTaken = true));
        throw { code: 'app/id-taken' };
      }
      if (found.email) {
        this.zone.run(() => (this.emailTaken = true));
        throw { code: 'auth/email-already-in-use' };
      }

      const signupApp = initFirebaseApp(environment.firebase, `student-signup-${Date.now()}`);
      const signupAuth = getAppAuth(signupApp);

      try {

        const credential = await createUserWithEmailAndPassword(signupAuth, email, NEW_STUDENT_PASSWORD);
        const uid = credential.user.uid;

        try {
          await runInInjectionContext(this.injector, async () => {
            const batch = writeBatch(this.firestore);
            batch.set(doc(this.firestore, 'users', uid), {
              uid,
              studentId,
              username: studentId,
              email,
              firstName,
              lastName: rest.join(' '),
              fullName,
              gender: '',
              zone: '',
              yearLevel: '',
              role: 'resident',
              accountType: 'student',
              status: 'active',
              adminId: '',
              photoURL: '',
              passwordChanged: false,
              mustChangePassword: true,
              createdAt: serverTimestamp(),
              createdBy: this.uid
            });
            for (const s of subjects) {
              batch.update(doc(this.firestore, 'subjects', s.id), { studentUids: arrayUnion(uid), updatedAt: serverTimestamp() });
              if (s.teacherUid) {
                batch.set(doc(this.firestore, 'notifications', `newstudent_${uid}_${s.id}`), {
                  type: 'studentAdded',
                  targetUid: s.teacherUid,
                  targetRole: 'teacher',
                  subjectId: s.id,
                  subjectCode: s.code,
                  subjectName: s.name,
                  studentUid: uid,
                  studentName: fullName,
                  studentId,
                  title: 'New Student Added',
                  message: `${fullName} has been added to your student records for ${s.code} — ${s.name}. Student ID: ${studentId}`,
                  read: false,
                  createdAt: serverTimestamp(),
                  createdBy: this.uid
                });
              }
            }
            this.logActivity(batch, 'enrollment', `Added student ${fullName} (${studentId})${subjects.length ? ' and enrolled in ' + subjects.map((s) => s.code).join(', ') : ''}.`);
            await batch.commit();
          });
        } catch (error) {
          // Roll back the login so the same email can be used again.
          try { await deleteUser(credential.user); } catch (cleanup) { console.error('ROLLBACK ERROR:', cleanup); }
          throw { code: 'app/save-failed', cause: error };
        }

        await signOutApp(signupAuth);

      } finally {
        await deleteApp(signupApp);
      }

      this.zone.run(() => {
        this.studentSaving = false;
        this.studentForm = null;
        this.toast(`${fullName} was added. They can log in with Student ID ${studentId} and the temporary password ${NEW_STUDENT_PASSWORD}.` +
          (subjects.length ? ' Their teachers were notified.' : ''), 'success');
      });

    } catch (error: any) {
      console.error('ADD STUDENT ERROR:', error?.cause ?? error);
      const code = error?.code || '';
      this.zone.run(() => {
        this.studentSaving = false;
        if (code === 'auth/email-already-in-use') this.emailTaken = true;
        this.toast(
          code === 'app/id-taken' ? 'Student ID Number Already Exists! Please enter a different ID number.'
            : code === 'auth/email-already-in-use' ? 'Email Address Already Exists! Please use a different email address.'
            : code === 'auth/invalid-email' ? 'That email address is not valid.'
            : code === 'auth/network-request-failed' ? 'Network error — the student was not added. Please try again.'
            : code === 'app/save-failed' ? 'The student record could not be saved, so the account was not created. Please try again.'
            : 'Could not create the student account. Nothing was saved — please try again.',
          'error'
        );
      });
    }

  }

  // ================= TEACHER MONTHLY REPORTS =================

  get filteredMonthlyReports(): TeacherMonthlyReport[] {
    const q = this.mrSearch.trim().toLowerCase();
    return this.monthlyReports.filter((r) =>
      (!q || r.teacherName.toLowerCase().includes(q) || r.scopeLabel.toLowerCase().includes(q) || r.studentName.toLowerCase().includes(q)) &&
      (!this.mrMonth || r.month === this.mrMonth));
  }

  // ================= ATTENDANCE AUDIT TRAIL =================
  // Requests are attendanceReports; completed corrections are attendanceAudit
  // entries (create-only). Administrators may decide any open request; a
  // correction updates the record, the request and the audit trail in one batch.

  private inRange(date: string): boolean {
    return (!this.auditFrom || date >= this.auditFrom) && (!this.auditTo || date <= this.auditTo);
  }

  private matchesSubject(subjectId: string, code: string): boolean {
    return this.auditSubject === 'All' || subjectId === this.auditSubject || code === this.subjects.find((s) => s.id === this.auditSubject)?.code;
  }

  get filteredRequests(): CorrectionRequest[] {
    const q = this.auditSearch.trim().toLowerCase();
    return this.corrRequests.filter((r) =>
      (!q || r.studentName.toLowerCase().includes(q) || r.studentId.includes(q)) &&
      this.matchesSubject(r.subjectId, r.subjectCode) &&
      (this.auditStatus === 'All' || r.status === this.auditStatus) &&
      this.inRange(r.classDate) &&
      (this.auditUser === 'All' || [r.studentName, r.teacher, r.respondedByName, r.forwardedByName, r.approvedByName].includes(this.auditUser))
    );
  }

  get filteredAudit(): AttendanceAuditEntry[] {
    const q = this.auditSearch.trim().toLowerCase();
    return this.auditEntries.filter((e) =>
      (!q || e.studentName.toLowerCase().includes(q) || e.studentId.includes(q)) &&
      this.matchesSubject(e.subjectId, e.subjectCode) &&
      (this.auditStatus === 'All' || e.requestStatus === this.auditStatus) &&
      this.inRange(e.classDate) &&
      (this.auditUser === 'All' || [e.requestedByName, e.correctedByName, e.approvedByName].includes(this.auditUser))
    );
  }

  // Everyone who requested, handled or approved something.
  get auditUsers(): string[] {
    const names = new Set<string>();
    for (const r of this.corrRequests) [r.studentName, r.teacher, r.respondedByName, r.forwardedByName, r.approvedByName].forEach((n) => n && names.add(n));
    for (const e of this.auditEntries) [e.requestedByName, e.correctedByName, e.approvedByName].forEach((n) => n && names.add(n));
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  get openRequestCount(): number {
    return this.corrRequests.filter((r) => isOpenReport(r.status)).length;
  }

  // Requests teachers sent to the administrators and still waiting.
  get forwardedCount(): number {
    return this.corrRequests.filter((r) => r.forwardedToAdmin && isOpenReport(r.status)).length;
  }

  get auditFiltersActive(): boolean {
    return !!(this.auditSearch || this.auditFrom || this.auditTo) || this.auditSubject !== 'All' || this.auditStatus !== 'All' || this.auditUser !== 'All';
  }

  clearAuditFilters(): void {
    this.auditSearch = '';
    this.auditSubject = 'All';
    this.auditStatus = 'All';
    this.auditFrom = '';
    this.auditTo = '';
    this.auditUser = 'All';
  }

  requestClass(status: string): string {
    return status.toLowerCase().replace(/\s+/g, '-');
  }

  auditFor(r: CorrectionRequest): AttendanceAuditEntry | undefined {
    return this.auditEntries.find((e) => e.reportId === r.id);
  }

  openAdminReview(r: CorrectionRequest): void {
    this.adminReview = r;
    this.adminDecision = 'Approved';
    this.adminCorrected = (r.correctedStatus as AttendanceStatus) || this.suggestCorrection(r);
    this.adminReason = '';
    this.adminReviewTouched = false;
    this.adminReviewSaving = false;
    this.adminConfirming = false;
  }

  closeAdminReview(): void {
    if (this.adminReviewSaving) return;
    this.adminReview = null;
  }

  setAdminDecision(d: AdminDecision): void {
    this.adminDecision = d;
    this.adminConfirming = false;
  }

  private suggestCorrection(r: CorrectionRequest): AttendanceStatus | '' {
    const t = r.problemType.toLowerCase();
    if (t.includes('absent but i was present') || t.includes('late but i was on time')) return 'Present';
    if (t.includes('excused')) return 'Excused';
    return '';
  }

  get adminReviewError(): string {
    return this.adminReason.trim().length < 5 ? 'Write the reason for your decision (at least 5 characters). The student sees it.' : '';
  }

  async saveAdminReview(confirmed = false): Promise<void> {

    const r = this.adminReview;
    this.adminReviewTouched = true;
    if (!r || this.adminReviewSaving || this.adminReviewError) return;

    if (!isOpenReport(r.status)) {
      this.toast('This request has already been decided.', 'error');
      return;
    }

    if (this.adminDecision === 'Approved' && this.adminCorrected === 'Late') {
      this.toast('Late needs an arrival time checked against the lateness rule — the subject teacher records it on the Attendance page.', 'error');
      return;
    }

    const subject = this.subjects.find((s) => s.id === r.subjectId) ?? this.subjects.find((s) => s.code === r.subjectCode);
    const correct = this.adminDecision === 'Approved' && !!this.adminCorrected && !!r.classDate;

    if (correct && (!subject || !subject.studentUids.includes(r.uid))) {
      this.toast('The student is no longer enrolled in this subject, so the record can\'t be corrected.', 'error');
      return;
    }

    if (correct && !confirmed) {
      this.adminConfirming = true;
      return;
    }

    this.adminReviewSaving = true;
    const reason = this.adminReason.trim();
    const corrected = this.adminCorrected as AttendanceStatus;

    try {

      let originalStatus = '';
      let recordExists = false;
      const attendanceRef = correct ? doc(this.firestore, 'attendance', attendanceDocId(subject!.id, r.classDate, r.uid)) : null;

      if (attendanceRef) {
        const snap = await runInInjectionContext(this.injector, () => getDoc(attendanceRef));
        recordExists = snap.exists();
        originalStatus = recordExists ? (snap.data() as any).status ?? '' : '';
        if (originalStatus === corrected) {
          this.zone.run(() => {
            this.adminReviewSaving = false;
            this.adminConfirming = false;
            this.toast(`The record is already ${corrected}. Choose "Don't change the record" to approve without a correction.`, 'error');
          });
          return;
        }
      }

      await runInInjectionContext(this.injector, async () => {

        const batch = writeBatch(this.firestore);
        const auditRef = doc(collection(this.firestore, 'attendanceAudit'));

        batch.update(doc(this.firestore, 'attendanceReports', r.id), {
          status: this.adminDecision,
          teacherResponse: reason,
          correctedStatus: correct ? corrected : '',
          respondedAt: serverTimestamp(),
          respondedBy: this.uid,
          respondedByName: this.adminName,
          ...(this.adminDecision === 'Under Review' ? {} : { approvedBy: this.uid, approvedByName: this.adminName }),
          responseHistory: arrayUnion({ status: this.adminDecision, response: reason, at: Timestamp.now(), byName: `${this.adminName} (administrator)` }),
          ...(correct ? { auditId: auditRef.id } : {})
        });

        if (correct && attendanceRef && subject) {
          batch.set(auditRef, {
            attendanceId: attendanceRef.id,
            reportId: r.id,
            studentUid: r.uid,
            studentName: r.studentName,
            studentId: r.studentId,
            subjectId: subject.id,
            subjectCode: subject.code,
            subjectName: subject.name,
            teacherUid: subject.teacherUid,
            classDate: r.classDate,
            originalStatus,
            correctedStatus: corrected,
            reason,
            requestedBy: r.uid,
            requestedByName: r.studentName,
            correctedBy: this.uid,
            correctedByName: this.adminName,
            correctedByRole: 'admin',
            approvedBy: this.uid,
            approvedByName: this.adminName,
            requestStatus: 'Approved',
            createdAt: serverTimestamp()
          });
          const change = {
            status: corrected,
            ...(corrected === 'Excused' ? {} : EMPTY_REASON),
            lastCorrectionId: auditRef.id,
            updatedAt: serverTimestamp(),
            updatedBy: this.uid
          };
          if (recordExists) {
            batch.update(attendanceRef, change);
          } else {
            batch.set(attendanceRef, {
              subjectId: subject.id,
              subjectCode: subject.code,
              subjectName: subject.name,
              teacherUid: subject.teacherUid,
              teacherName: subject.teacherName,
              studentUid: r.uid,
              studentName: r.studentName,
              studentId: r.studentId,
              date: r.classDate,
              ...change
            });
          }
        }

        this.logActivity(batch, 'correction', correct
          ? `Corrected ${r.studentName}'s ${r.subjectCode} attendance (${r.classDate}): ${originalStatus || 'not recorded'} → ${corrected}.`
          : `${this.adminDecision === 'Under Review' ? 'Marked under review' : this.adminDecision}: ${r.studentName}'s ${r.subjectCode} correction request (${r.classDate}).`);

        await batch.commit();
      });

      this.notifyCorrection(r, this.adminDecision, reason, correct ? corrected : '');

      this.zone.run(() => {
        this.adminReviewSaving = false;
        this.adminConfirming = false;
        this.adminReview = null;
        this.toast(correct
          ? `Correction saved: ${originalStatus || 'not recorded'} → ${corrected}. Recorded in the audit trail.`
          : `Request marked as ${this.adminDecision}. The student and teacher were notified.`, 'success');
      });

    } catch (error) {
      console.error('ADMIN CORRECTION ERROR:', error);
      this.zone.run(() => {
        this.adminReviewSaving = false;
        this.adminConfirming = false;
        this.toast('Could not save. The record may have changed or the request was already decided — reopen it and try again.', 'error');
      });
    }

  }

  // Tells the student (and the subject teacher) about an administrator decision.
  private async notifyCorrection(r: CorrectionRequest, status: string, reason: string, corrected: string): Promise<void> {
    const n = r.responseCount + 1;
    const summary = reason.length > 140 ? reason.slice(0, 137) + '…' : reason;
    try {
      await runInInjectionContext(this.injector, async () => {
        await setDoc(doc(this.firestore, 'notifications', `response_${r.id}_${n}`), {
          type: 'reportResponse', targetUid: r.uid, targetRole: 'student', reportId: r.id,
          subjectId: r.subjectId, subjectCode: r.subjectCode, status, teacherName: this.adminName,
          title: `Report ${status.toLowerCase()} · ${r.subjectCode}`,
          message: `${this.adminName} (administrator) reviewed your ${r.subjectCode} attendance report for ${r.classDate}: "${summary}" — status: ${status}.` +
            (corrected ? ` Correction completed: your attendance was changed to ${corrected}.` : ''),
          read: false, createdAt: serverTimestamp(), createdBy: this.uid
        });
        if (r.teacherUid) {
          await setDoc(doc(this.firestore, 'notifications', `resolved_${r.id}_${n}`), {
            type: 'reportResolved', targetUid: r.teacherUid, targetRole: 'teacher', reportId: r.id, subjectId: r.subjectId,
            title: `Correction request ${status.toLowerCase()} · ${r.subjectCode}`,
            message: `${this.adminName} (administrator) marked ${r.studentName}'s request for ${r.classDate} as ${status}.` +
              (corrected ? ` The record was changed to ${corrected}.` : ''),
            read: false, createdAt: serverTimestamp(), createdBy: this.uid
          });
        }
      });
    } catch (error) {
      console.error('CORRECTION NOTIFICATION ERROR:', error);
      this.toast('Decision saved, but a notification could not be sent.', 'error');
    }
  }

  // ================= CHAT SUPPORT =================

  get filteredChats(): ChatDoc[] {
    const q = this.chatSearch.trim().toLowerCase();
    return this.chats.filter((c) =>
      (this.chatFilter === 'all' || (this.chatFilter === 'tapin' ? !!c.tapIn : this.handlerOf(c) === this.chatFilter)) &&
      (!q || c.studentName.toLowerCase().includes(q) || c.studentId.includes(q) ||
        c.subjectCode.toLowerCase().includes(q) || c.teacherName.toLowerCase().includes(q))
    );
  }

  get escalatedCount(): number {
    return this.chats.filter((c) => this.handlerOf(c) === 'teacher').length;
  }

  get adminCount(): number {
    return this.chats.filter((c) => this.handlerOf(c) === 'admin').length;
  }

  // Messages waiting for an administrator (incl. @Admin mentions and Tap-In requests).
  get adminUnread(): number {
    return this.chats.reduce((sum, c) => sum + (this.handlerOf(c) === 'admin' || c.adminMentionedAt ? c.unreadAdmin : 0), 0);
  }

  // Tap-In requests still waiting for an administrator.
  get tapInWaitingCount(): number {
    return this.chats.filter((c) => c.tapIn === 'requested').length;
  }

  // The administrator may write when handling the chat, or when a student or
  // teacher @mentioned them (a reply that doesn't pause the conversation).
  adminCanReply(c: ChatDoc): boolean {
    return c.tapIn !== 'requested' && (this.handlerOf(c) === 'admin' || !!c.adminMentionedAt);
  }

  adminReadonlyNote(c: ChatDoc): string {
    if (c.tapIn === 'requested') return `${c.tapInByName || 'A participant'} requested a Tap-In. Accept it above to join and reply.`;
    return this.handlerOf(c) === 'teacher'
      ? 'The student and teacher are talking directly. Take over to reply, or reply when someone @mentions the administrators.'
      : 'The assistant is answering. Take over to reply, or turn the chatbot off for manual mode.';
  }

  handlerOf(c: ChatDoc): ChatHandler {
    return chatHandler(c, this.botEnabled);
  }

  get activeChat(): ChatDoc | undefined {
    return this.chats.find((c) => c.id === this.activeChatId);
  }

  openChat(chatId: string): void {
    if (this.activeChatId === chatId) return;
    this.unsubChatMessages?.();
    this.chatMessages = [];
    this.activeChatId = chatId;
    this.unsubChatMessages = this.chatService.watchMessages(chatId, (m) => {
      this.chatMessages = m;
      const chat = this.activeChat;
      if (chat?.unreadAdmin && this.section === 'chat') this.chatService.markRead(chat.id, 'unreadAdmin').catch(() => {});
    });
  }

  // Manual mode: with the assistant off, administrators answer every conversation
  // that isn't with a teacher. Turning it back on resumes automated replies.
  toggleBot(): void {
    const next = !this.botEnabled;
    this.askConfirm({
      title: next ? 'Turn the chatbot on?' : 'Turn the chatbot off?',
      message: next
        ? 'The Attendance Assistant will answer students again. Conversations you took over stay with you until you return them.'
        : 'Manual mode: the Attendance Assistant stops replying and administrators answer students directly. Conversations with teachers are not affected.',
      confirmLabel: next ? 'Turn on' : 'Turn off',
      danger: false,
      action: async () => {
        this.botSaving = true;
        try {
          await this.chatService.setBotEnabled(next, this.uid);
          this.chatService.logForAdmin(this.uid, this.adminName, '', `${this.adminName} turned the Chat Support chatbot ${next ? 'ON' : 'OFF'}.`);
          this.zone.run(() => {
            this.botSaving = false;
            this.toast(next ? 'Chatbot is on.' : 'Chatbot is off — manual administrator mode.', 'success');
          });
        } catch (error) {
          console.error('CHATBOT TOGGLE ERROR:', error);
          this.zone.run(() => {
            this.botSaving = false;
            this.toast('Could not change the chatbot setting.', 'error');
          });
        }
      }
    });
  }

  // Take over one conversation: the assistant (or teacher) stops replying to it.
  async takeOver(c: ChatDoc): Promise<void> {
    await this.adminPost(c, `${this.adminName} (administrator) has joined this conversation and will reply here.`,
      { handledBy: 'admin', adminUid: this.uid, adminName: this.adminName, takenOverAt: serverTimestamp() },
      `${this.adminName} took over ${c.studentName}'s conversation (${c.studentId}).`);
  }

  // Hand it back to whoever had it before (teacher, assistant, or manual mode).
  // For a Tap-In this ends the intervention and restores direct messaging.
  async release(c: ChatDoc): Promise<void> {
    const back = c.status === 'escalated' ? (c.teacherName || 'the teacher') : this.botEnabled ? 'the Attendance Assistant' : 'the administrators';
    const tapIn = !!c.tapIn;
    await this.adminPost(c,
      tapIn
        ? `${this.adminName} ended the administrator intervention. ${c.studentName} and ${c.teacherName || 'the teacher'} can message each other directly again.`
        : `${this.adminName} has returned this conversation to ${back}.`,
      { handledBy: '', adminUid: '', adminName: '', tapIn: '', tapInBy: '', tapInByName: '', mutedStudent: false, mutedTeacher: true },
      tapIn
        ? `${this.adminName} ended the Tap-In intervention in ${c.studentName}'s conversation with ${c.teacherName || 'the teacher'} (${c.subjectCode}).`
        : `${this.adminName} returned ${c.studentName}'s conversation to ${back}.`,
      tapIn);
  }

  // Accept a Tap-In: the administrator takes control; both participants start unmuted.
  async acceptTapIn(c: ChatDoc): Promise<void> {
    if (c.tapIn !== 'requested') return;
    await this.adminPost(c,
      `${this.adminName} (administrator) accepted the Tap-In request and joined this conversation. Messaging is open again; the administrator may mute participants while resolving the issue.`,
      { handledBy: 'admin', adminUid: this.uid, adminName: this.adminName, takenOverAt: serverTimestamp(), tapIn: 'active', mutedStudent: false, mutedTeacher: false },
      `${this.adminName} accepted the Tap-In in ${c.studentName}'s conversation with ${c.teacherName || 'the teacher'} (${c.subjectCode}).`,
      true);
  }

  // Mute or unmute one participant while handling the conversation.
  async setMute(c: ChatDoc, who: 'student' | 'teacher', muted: boolean): Promise<void> {
    if (c.handledBy !== 'admin') return;
    const name = who === 'student' ? c.studentName : (c.teacherName || 'the teacher');
    await this.adminPost(c,
      muted ? `${this.adminName} muted ${name}. They can read the conversation but can't reply for now.` : `${this.adminName} unmuted ${name}. They can reply again.`,
      who === 'student' ? { mutedStudent: muted } : { mutedTeacher: muted },
      `${this.adminName} ${muted ? 'muted' : 'unmuted'} ${name} in ${c.studentName}'s conversation (${c.subjectCode || 'no subject'}).`,
      true);
  }

  sendAdminChat(text: string): void {
    const c = this.activeChat;
    if (!c || !this.adminCanReply(c)) return;
    this.adminPost(c, text, {}, '', true);
  }

  private async adminPost(c: ChatDoc, text: string, update: Record<string, any>, log: string, notify = false): Promise<void> {
    if (this.adminSending) return;
    this.adminSending = true;
    try {
      // In a student–teacher conversation the teacher sees administrator messages too.
      const withTeacher = c.status === 'escalated' && !!c.teacherUid;
      await this.chatService.post(c.id, this.uid, [{ sender: 'admin', senderName: this.adminName, text }], {
        ...update,
        unreadAdmin: 0,
        unreadStudent: this.chatService.unreadIncrement(),
        ...(withTeacher ? { unreadTeacher: this.chatService.unreadIncrement() } : {})
      });
      if (notify) {
        this.chatService.notify(`chat_${c.id}_student`, {
          type: 'chatReply', targetUid: c.studentUid, targetRole: 'student', chatId: c.id, subjectId: c.subjectId,
          title: `Chat Support · ${this.adminName} replied`,
          message: `"${text.slice(0, 160)}"`,
          createdBy: this.uid
        });
        if (withTeacher) {
          this.chatService.notify(`chat_${c.id}_teacher_admin`, {
            type: 'chatReply', targetUid: c.teacherUid, targetRole: 'teacher', chatId: c.id, subjectId: c.subjectId,
            title: `Chat Support · ${this.adminName} (administrator) · ${c.subjectCode}`,
            message: `"${text.slice(0, 160)}"`,
            createdBy: this.uid
          });
        }
      }
      if (log) this.chatService.logForAdmin(this.uid, this.adminName, c.id, log);
      this.zone.run(() => (this.adminSending = false));
    } catch (error) {
      console.error('ADMIN CHAT ERROR:', error);
      this.zone.run(() => {
        this.adminSending = false;
        this.toast('Message not sent. Please try again.', 'error');
      });
    }
  }

  // Clicking chat activity in the bell opens that conversation.
  openActivity(a: Activity): void {
    // Automatic drop: open Student Enrollment on that subject with the Remove
    // dialog for the student — the administrator confirms the removal by hand.
    if (a.type === 'consecutiveDrop' && a.subjectId) {
      this.closeBell();
      this.go('enrollment');
      if (this.enrollSubjectId !== a.subjectId) {
        this.enrollSubjectId = a.subjectId;
        this.enrollDraft = new Set(this.enrollSubject?.studentUids ?? []);
      }
      const st = this.students.find((x) => x.uid === a.studentUid);
      if (!st) return;
      if (!this.isEnrolledNow(st)) {
        this.toast(`${st.fullName} was already removed from ${this.enrollSubject?.code ?? 'this subject'}.`, 'success');
        return;
      }
      this.openDrop(st);
      this.dropReason = DROP_REASONS[0];
      this.dropNote = `Absent ${this.policy.absenceLimit} classes in a row (marked Dropped automatically).`;
      return;
    }
    if (a.monthlyReportId) {
      this.closeBell();
      this.go('teacherReports');
      return;
    }
    if (a.reportId) {
      this.closeBell();
      this.go('audit');
      this.auditTab = 'requests';
      const r = this.corrRequests.find((x) => x.id === a.reportId);
      if (r) this.openAdminReview(r);
      return;
    }
    if (!a.chatId) return;
    this.closeBell();
    this.go('chat');
    this.openChat(a.chatId);
  }

  closeBell(): void {
    this.showBell = false;
    this.freshIds = new Set();
  }

  private async markActivityRead(ids: string[]): Promise<void> {
    try {
      await runInInjectionContext(this.injector, async () => {
        // Firestore batches hold up to 500 writes.
        for (let i = 0; i < ids.length; i += 450) {
          const batch = writeBatch(this.firestore);
          ids.slice(i, i + 450).forEach((id) =>
            batch.update(doc(this.firestore, 'adminActivity', id), { readBy: arrayUnion(this.uid) })
          );
          await batch.commit();
        }
      });
    } catch (error) {
      console.error('MARK ACTIVITY READ ERROR:', error);
      this.toast('Could not sync notification status. It will retry next time you open the bell.', 'error');
    }
  }

  private logActivity(batch: any, type: string, message: string): void {
    batch.set(doc(collection(this.firestore, 'adminActivity')), {
      type,
      message,
      actorUid: this.uid,
      actorName: this.adminName,
      readBy: [],
      createdAt: serverTimestamp()
    });
  }

  // ================= SHARED UI =================

  askConfirm(dialog: ConfirmDialog): void {
    this.confirm = dialog;
    this.confirmBusy = false;
  }

  cancelConfirm(): void {
    if (!this.confirmBusy) this.confirm = null;
  }

  async runConfirm(): Promise<void> {
    if (!this.confirm || this.confirmBusy) return;
    this.confirmBusy = true;
    try {
      await this.confirm.action();
      this.zone.run(() => (this.confirm = null));
    } catch (error) {
      console.error('ADMIN ACTION ERROR:', error);
      this.zone.run(() => this.toast('Something went wrong. Nothing was changed — please try again.', 'error'));
    } finally {
      this.zone.run(() => (this.confirmBusy = false));
    }
  }

  go(section: Section): void {
    this.section = section;
    this.sidebarOpen = false;
  }

  async logout(): Promise<void> {
    try {
      await signOut(this.auth);
      this.zone.run(() => this.router.navigate(['/admin-login']));
    } catch (error) {
      console.error('LOGOUT ERROR:', error);
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.confirm) this.cancelConfirm();
    else if (this.showBell) this.closeBell();
    else if (this.showSlotForm) this.closeSlotForm();
    else if (this.showSubjectForm) this.closeSubjectForm();
    else this.sidebarOpen = false;
  }

  toast(message: string, type: 'success' | 'error'): void {
    this.zone.run(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      if (this.toastTimer) clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => (this.showToast = false), 3600);
    });
  }

  statusLabel(status: SubjectStatus): string {
    return status === 'published' ? 'Published' : status === 'archived' ? 'Archived' : 'Draft';
  }

  activityIcon(type: string): string {
    return type === 'assignment' ? '👩‍🏫' : type === 'enrollment' ? '🎓' : type === 'subject' ? '📘' : type === 'schedule' ? '🗓️' : type === 'chat' ? '💬' : type === 'correction' ? '🛠️' : type === 'monthlyReport' ? '📄' : type === 'consecutiveDrop' ? '⛔' : '🔔';
  }

}

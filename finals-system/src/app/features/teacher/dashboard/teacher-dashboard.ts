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
  documentId,
  writeBatch,
  setDoc,
  arrayUnion,
  Timestamp,
  serverTimestamp
} from '@angular/fire/firestore';

import { AuthService } from '../../../services/auth.service';

import { ChatService } from '../../../services/chat.service';

import { ChatWindow } from '../../chat/chat-window';

import { ChatDoc, ChatMessage, canRequestTapIn, canSend, mentionsAdmin, pausedNote } from '../../../shared/chat';

import { SimplePdf, PDF_COLORS } from '../../../shared/pdf';

import { PROOF_ACCEPT, PROOF_STATUSES, ProofDraft, ProofView, compressProof, proofCheck } from '../../../shared/proof';

import {
  AttendanceDoc,
  AttendanceStatus,
  ATTENDANCE_STATUSES,
  SubjectDoc,
  alertLevel,
  attendanceDocId,
  computeStats,
  dateKey,
  meetingDates,
  parseDateKey,
  scheduleLabel,
  toAttendance,
  toSubject,
  WEEKDAY_NAMES,
  AlertLevel,
  AttendanceStats,
  AttendanceReason,
  EMPTY_REASON,
  REPORT_STATUSES as CORRECTION_STATUSES,
  isOpenReport,
  REASON_OPTIONS,
  formatTime,
  reasonText,
  scheduledStartFrom,
  ClassSession,
  compareSessions,
  effectiveSlots,
  sessionsBetween,
  startOfWeek,
  timeRangeLabel,
  AttendancePolicy,
  DEFAULT_POLICY,
  RiskLevel,
  lateConversionId,
  lateStreaks,
  riskLevel,
  absenceStreak,
  streakAlertLevel,
  toPolicy,
  checkLateness,
  LatenessCheck,
  timeRangeLabel as rangeLabel
} from '../../../shared/attendance';

type Section = 'dashboard' | 'overview' | 'attendance' | 'students' | 'reports' | 'analytics' | 'alerts' | 'chat';

// ---------- attendance alerts ----------
interface LateAlert {
  id: string;                 // attendanceConversions doc ID (deterministic)
  student: Student;
  subject: SubjectDoc;
  records: AttendanceDoc[];   // the consecutive Late records, oldest first
}

// Consecutive-absence alert: 'approaching' = warning (2 in a row by default),
// 'high' = automatic drop (3 in a row), waiting for the administrator to remove.
interface RiskAlert {
  student: Student;
  subject: SubjectDoc;
  absences: number;        // total absences (never reset)
  consecutive: number;     // current absences in a row
  streakStart: string;     // first date of the run (drop: of the run that hit the limit)
  rate: number;
  remaining: number;       // absences in a row left before the drop
  level: Exclude<RiskLevel, 'none'>;
}

interface ConversionLog {
  id: string;
  studentName: string;
  studentId: string;
  subjectCode: string;
  dates: string[];
  convertedAt: Date | null;
  approvedByName: string;
}

// ---------- analytics ----------
interface TrendBar {
  label: string;
  sublabel: string;
  present: number;
  late: number;
  absent: number;
  excused: number;
  total: number;
  rate: number;
}

interface AnalyticsRow {
  student: Student;
  stats: AttendanceStats;
  maxConsecutiveAbsences: number;
  flags: string[];
  // Subject with the most absences + lates, used to target a reminder.
  worstSubjectId: string;
}

interface HistoryItem {
  date: string;
  subjectCode: string;
  status: AttendanceStatus;
  detail: string;
}

interface MonthPattern {
  label: string;
  stats: AttendanceStats;
}

// A student is flagged at or above these counts within the selected period.
const REPEATED_ABSENCES = 3;
const REPEATED_LATES = 3;
const CONSECUTIVE_ABSENCES = 2;

interface Student {
  uid: string;
  fullName: string;
  studentId: string;
  email: string;
}

// A class on today's schedule (dashboard).
interface TodayClass {
  subject: SubjectDoc;
  session: ClassSession;
  enrolled: number;
  recorded: number;
  present: number;
  late: number;
  absent: number;
  excused: number;
}

// One student in a subject's enrolled-students list (dashboard).
interface EnrolledRow {
  uid: string;
  fullName: string;
  studentId: string;
  email: string;
  status: 'Enrolled' | 'Dropped';
  droppedAt: Date | null;
  stats: AttendanceStats;
}

// One row of the Attendance Records table (an existing attendance document).
interface RecordRow {
  record: AttendanceDoc;
  subject: SubjectDoc;
  studentName: string;
  studentId: string;
  scheduledTime: string;
  sessionStart: string;
  sessionEnd: string;
  timeIn: string;
  remarks: string;
  // Edit is allowed only while the student is still enrolled.
  lockReason: string;
}

interface MonthlyCounts {
  expected: number;
  present: number;
  late: number;
  absent: number;
  excused: number;
  notRecorded: number;
}

interface MonthlyStudentRow extends MonthlyCounts {
  name: string;
  studentId: string;
  subjects: string;
  rate: number | null;
}

interface MonthlyPeriod extends MonthlyCounts {
  label: string;
}

interface MonthlyReport {
  month: string;
  monthLabel: string;
  scopeLabel: string;
  subjectId: string;
  studentUid: string;
  studentName: string;
  rows: MonthlyStudentRow[];
  totals: MonthlyCounts;
  rate: number | null;
  days: MonthlyPeriod[];
  weeks: MonthlyPeriod[];
  sentences: string[];
}

interface RosterRow {
  student: Student;
  saved: AttendanceStatus | null;
  status: AttendanceStatus | null;
  // Late (times) / Excused (reason) details as stored, and as currently edited.
  savedReason: AttendanceReason;
  reason: AttendanceReason;
  // Supporting photo (Excused / Late): name already saved, a new photo waiting
  // to be saved, and whether the saved one should be removed.
  savedProof: string;
  proof: ProofDraft | null;
  proofRemoved: boolean;
}

type ReasonForm = AttendanceReason;

// Only these statuses open a form: Late asks for times, Excused for a reason.
// Present and Absent are marked immediately.
const NEEDS_DETAILS: AttendanceStatus[] = ['Late', 'Excused'];

interface StudentSummary {
  student: Student;
  subject: SubjectDoc;
  stats: AttendanceStats;
  level: AlertLevel;
  // Current absences in a row (resets when the student attends); stats.absent is the total.
  consecutive: number;
}

interface MissingClass {
  subject: SubjectDoc;
  date: string;
  recorded: number;
  expected: number;
}

interface TeacherNotification {
  id: string;
  type: string;
  title: string;
  message: string;
  action: string;
  read: boolean;
  createdAt: Date | null;
  // For 'studentReport' notices: the attendanceReports document to open.
  reportId: string;
  // For 'lateStreak' / 'absenceRisk' notices: which student and subject to open.
  studentUid: string;
  subjectId: string;
  // For chat notices: the conversation to open.
  chatId: string;
}

// Notification types shown in the teacher's bell.
const TEACHER_NOTIFICATION_TYPES = ['teacherAssignment', 'scheduleChange', 'studentReport', 'reportFollowUp', 'lateStreak', 'absenceRisk', 'chatEscalated', 'chatMessage', 'chatReply', 'reportResolved', 'studentDropped', 'studentAdded'];

interface StudentReport {
  id: string;
  uid: string;
  studentName: string;
  studentId: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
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
  createdAt: Date | null;
  respondedAt: Date | null;
  followUpCount: number;
  lastFollowUpAt: Date | null;
  responseCount: number;
  // Sent to the administrators for a decision (the teacher can no longer decide).
  forwardedToAdmin: boolean;
  respondedByName: string;
  approvedByName: string;
}

// Teacher's choices in the review form ('Forward' = send to the administrators).
type ReviewDecision = 'Approved' | 'Rejected' | 'Under Review' | 'Forward';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule, ChatWindow],
  templateUrl: './teacher-dashboard.html',
  styleUrls: ['./teacher-dashboard.css']
})
export class TeacherDashboard implements OnInit, OnDestroy {

  private injector    = inject(EnvironmentInjector);
  private zone        = inject(NgZone);
  // Refreshes the view after the photo work, which runs outside Firebase's callbacks.
  private cdr         = inject(ChangeDetectorRef);
  private router      = inject(Router);
  private auth        = inject(Auth);
  private firestore   = inject(Firestore);
  private authService = inject(AuthService);

  private unsubAuth: (() => void) | null = null;
  private unsubSubjects: (() => void) | null = null;
  private unsubAttendance: (() => void) | null = null;
  private unsubReports: (() => void) | null = null;
  private unsubNotifications: (() => void) | null = null;

  readonly statuses = ATTENDANCE_STATUSES;
  readonly reportStatuses = CORRECTION_STATUSES;
  readonly weekdayNames = WEEKDAY_NAMES;

  // Dashboard overview is the landing page; 'overview' is Attendance Records.
  section: Section = 'dashboard';
  sidebarOpen = false;
  showProfileMenu = false;

  uid = '';
  teacherName = '';
  teacherEmail = '';
  teacherUsername = '';

  loading = true;
  loadError = '';

  todayKey = dateKey(new Date());
  today = new Date();

  // Only this teacher's subjects (queried by teacherUid) and the students enrolled in them.
  subjects: SubjectDoc[] = [];
  students = new Map<string, Student>();
  attendance: AttendanceDoc[] = [];

  // ---------- dashboard overview ----------
  dashSubjectId = '';
  dashSearch = '';
  dashStatus: 'All' | 'Enrolled' | 'Dropped' = 'Enrolled';
  dashSortDesc = false;
  // Students removed from this teacher's subjects (enrollmentDrops).
  drops: { subjectId: string; studentUid: string; studentName: string; studentId: string; droppedAt: Date | null }[] = [];
  private unsubDrops: (() => void) | null = null;

  // ---------- attendance records (main page) ----------
  recordRows: RecordRow[] = [];
  recSearch = '';
  recSubject = 'All';
  recFrom = '';
  recTo = '';
  recMonth = '';
  recStatus = 'All';
  // Each subject container has its own student search and page.
  subjSearch: Record<string, string> = {};
  subjPage: Record<string, number> = {};
  readonly recPageSize = 20;

  editRow: RecordRow | null = null;
  editStatus: AttendanceStatus = 'Present';
  editArrival = '';
  editExcuse = '';
  editExcuseOther = '';
  editReason = '';
  editSubmitted = false;
  editSaving = false;

  // ---------- monthly report export ----------
  exportOpen = false;
  exportMonth = dateKey(new Date()).slice(0, 7);
  exportSubject = 'All';
  exportStudent = 'All';
  exporting = false;
  exportError = '';
  reports: StudentReport[] = [];

  // ---------- overview ----------
  totalStudents = 0;
  completionPercent = 0;
  completionRecorded = 0;
  completionExpected = 0;
  subjectCompletion: { subject: SubjectDoc; percent: number; recorded: number; expected: number; nextClass: string }[] = [];
  missingClasses: MissingClass[] = [];

  // ---------- attendance sessions ----------
  // Every scheduled session (subject + date) for this teacher, in order.
  allSessions: ClassSession[] = [];
  // Recorded marks per session key "{subjectId}_{date}".
  private sessionMarks = new Map<string, number>();
  private attendanceLoaded = false;
  private sessionAutoPicked = false;
  justCompletedSession = false;

  // ---------- attendance ----------
  attSubjectId = '';
  attDate = '';
  roster: RosterRow[] = [];
  rosterSearch = '';
  rosterLoading = false;
  saving = false;

  // ---------- reason form (Late / Absent) ----------
  readonly reasonOptions = REASON_OPTIONS;
  reasonRow: RosterRow | null = null;
  reasonStatus: AttendanceStatus | null = null;
  reasonForm: ReasonForm = this.blankReasonForm();
  reasonSubmitted = false;

  // Supporting photo in the Late / Excused form (see shared/proof.ts).
  readonly proofAccept = PROOF_ACCEPT;
  reasonProof: ProofDraft | null = null;
  reasonProofRemoved = false;
  reasonProofError = '';
  reasonProofBusy = false;
  proofView: ProofView | null = null;

  // ---------- students ----------
  studentSubjectFilter = 'All';
  studentSearch = '';
  studentSummaries: StudentSummary[] = [];

  // ---------- reports ----------
  reportFilter = 'Pending';
  reportSearch = '';
  reviewing: StudentReport | null = null;
  readonly reportFilters = [...CORRECTION_STATUSES, 'All'];
  reviewDecision: ReviewDecision = 'Approved';
  // Second step before a correction is written.
  reviewConfirming = false;
  reviewResponse = '';
  reviewCorrected: AttendanceStatus | '' = '';
  reviewSaving = false;
  reviewTouched = false;

  // ---------- notifications ----------
  notifications: TeacherNotification[] = [];
  showNotifications = false;
  private notificationsLoaded = false;

  // ---------- attendance alerts ----------
  policy: AttendancePolicy = { ...DEFAULT_POLICY };
  private policyLoaded = false;
  lateAlerts: LateAlert[] = [];
  riskAlerts: RiskAlert[] = [];
  conversions: ConversionLog[] = [];
  convertTarget: LateAlert | null = null;
  converting = false;
  // Alert notification IDs already written this session (avoids repeat writes).
  private alertNoticesSent = new Set<string>();
  private unsubPolicy: (() => void) | null = null;
  private unsubConversions: (() => void) | null = null;

  // ---------- chat (conversations forwarded to this teacher) ----------
  private chatService = inject(ChatService);
  chats: ChatDoc[] = [];
  chatsLoaded = false;
  activeChatId = '';
  chatMessages: ChatMessage[] = [];
  chatSending = false;
  private unsubChats: (() => void) | null = null;
  private unsubChatMessages: (() => void) | null = null;

  // ---------- analytics ----------
  anSubject = 'All';
  anMonth = 'All';
  anFrom = '';
  anTo = '';
  anSearch = '';
  anSort: 'name' | 'rate' | 'absences' | 'lates' = 'rate';
  anMonths: { key: string; label: string }[] = [];
  anTotalStudents = 0;
  anCounts = { Present: 0, Late: 0, Absent: 0, Excused: 0 };
  anRate = 100;
  anTrend: TrendBar[] = [];
  anTrendByMonth = false;
  anRows: AnalyticsRow[] = [];
  anPatterns: AnalyticsRow[] = [];
  readonly chartHeight = 180;

  detailRow: AnalyticsRow | null = null;
  detailHistory: HistoryItem[] = [];
  detailMonths: MonthPattern[] = [];

  notifyRow: AnalyticsRow | null = null;
  notifySubjectId = '';
  notifyMessage = '';
  notifySending = false;
  notifySubmitted = false;
  // Reminder notification IDs sent today, so the button shows it's done.
  remindedToday = new Set<string>();

  // ---------- toast ----------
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
            if (!settled) this.zone.run(() => this.router.navigate(['/teacher-login']));
          });
          return;
        }

        if (this.uid !== user.uid) {
          this.uid = user.uid;
          this.loadTeacher(user.uid);
        }

      })
    );

    if (history.state?.welcome) {
      this.toast(`Welcome, ${history.state.welcome}!`, 'success');
    }

  }

  ngOnDestroy(): void {
    this.unsubAuth?.();
    this.unsubSubjects?.();
    this.unsubAttendance?.();
    this.unsubReports?.();
    this.unsubNotifications?.();
    this.unsubPolicy?.();
    this.unsubConversions?.();
    this.unsubChats?.();
    this.unsubChatMessages?.();
    this.unsubDrops?.();
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }

  // ================= LOADING =================

  // Only accounts with a teachers/{uid} record may use this page.
  private async loadTeacher(uid: string): Promise<void> {

    try {

      const snap = await runInInjectionContext(this.injector, () =>
        getDoc(doc(this.firestore, 'teachers', uid))
      );

      if (!snap.exists() || (snap.data() as any).active === false) {
        await signOut(this.auth);
        this.zone.run(() => this.router.navigate(['/teacher-login']));
        return;
      }

      const data: any = snap.data();

      this.zone.run(() => {
        this.teacherName = data.fullName || 'Teacher';
        this.teacherEmail = data.email || '';
        this.teacherUsername = data.username || '';
      });

      this.subscribeSubjects(uid);
      this.subscribeAttendance(uid);
      this.subscribeReports(uid);
      this.subscribeNotifications(uid);
      this.subscribePolicy();
      this.subscribeConversions(uid);
      this.subscribeChats(uid);
      this.subscribeDrops(uid);

    } catch (error) {
      console.error('TEACHER PROFILE ERROR:', error);
      this.zone.run(() => {
        this.loading = false;
        this.loadError = 'Could not load your teacher profile. Please refresh the page.';
      });
    }

  }

  private subscribeSubjects(uid: string): void {

    this.unsubSubjects?.();

    this.unsubSubjects = runInInjectionContext(this.injector, () =>
      onSnapshot(
        query(collection(this.firestore, 'subjects'), where('teacherUid', '==', uid)),
        (snapshot) => {
          // Assignments are managed by the administrator; this updates live
          // when a subject is assigned, removed or archived.
          this.subjects = snapshot.docs
            .map((d) => toSubject(d.id, d.data()))
            .filter((s) => s.status !== 'archived')
            .sort((a, b) => a.code.localeCompare(b.code));

          if (!this.attSubjectId || !this.subjects.some((s) => s.id === this.attSubjectId)) {
            this.attSubjectId = this.subjects[0]?.id ?? '';
            this.attDate = this.defaultDateFor(this.currentSubject);
            this.sessionAutoPicked = false;
          }

          this.loadStudents();
        },
        (error) => {
          console.error('SUBJECTS ERROR:', error);
          this.loading = false;
          this.loadError = 'Could not load your subjects.';
        }
      )
    );

  }

  // Fetches the enrolled students' existing records from users/{uid}.
  private async loadStudents(): Promise<void> {

    const uids = Array.from(new Set(this.subjects.flatMap((s) => s.studentUids)));

    const missing = uids.filter((u) => !this.students.has(u));

    try {

      for (let i = 0; i < missing.length; i += 30) {

        const chunk = missing.slice(i, i + 30);

        const snap = await runInInjectionContext(this.injector, () =>
          getDocs(query(collection(this.firestore, 'users'), where(documentId(), 'in', chunk)))
        );

        snap.docs.forEach((d) => {
          const data: any = d.data();
          this.students.set(d.id, {
            uid: d.id,
            fullName: data.fullName || 'Unnamed student',
            studentId: data.studentId || data.username || '',
            email: data.email || ''
          });
        });

      }

    } catch (error) {
      console.error('STUDENTS ERROR:', error);
      this.zone.run(() => this.toast('Could not load some student records.', 'error'));
    }

    this.zone.run(() => {
      this.loading = false;
      this.recompute();
    });

  }

  private subscribeAttendance(uid: string): void {

    this.unsubAttendance?.();

    this.unsubAttendance = runInInjectionContext(this.injector, () =>
      onSnapshot(
        query(collection(this.firestore, 'attendance'), where('teacherUid', '==', uid)),
        (snapshot) => {
          this.attendance = snapshot.docs.map((d) => toAttendance(d.id, d.data()));
          this.attendanceLoaded = true;
          this.recompute();
        },
        (error) => {
          console.error('ATTENDANCE ERROR:', error);
          this.toast('Could not load attendance records.', 'error');
        }
      )
    );

  }

  private subscribeReports(uid: string): void {

    this.unsubReports?.();

    this.unsubReports = runInInjectionContext(this.injector, () =>
      onSnapshot(
        query(collection(this.firestore, 'attendanceReports'), where('teacherUid', '==', uid)),
        (snapshot) => {
          this.reports = snapshot.docs.map((d) => {
            const data: any = d.data();
            return {
              id: d.id,
              uid: data.uid ?? '',
              studentName: data.studentName ?? '',
              studentId: data.studentId ?? '',
              subjectId: data.subjectId ?? '',
              subjectCode: data.subjectCode ?? '',
              subjectName: data.subjectName ?? '',
              classDate: data.classDate ?? '',
              recordedStatus: data.recordedStatus ?? '',
              problemType: data.problemType ?? '',
              reason: data.reason ?? '',
              attachmentName: data.attachmentName ?? '',
              attachmentType: data.attachmentType ?? '',
              attachmentData: data.attachmentData ?? '',
              status: data.status ?? 'Pending',
              teacherResponse: data.teacherResponse ?? '',
              correctedStatus: data.correctedStatus ?? '',
              createdAt: data.createdAt?.toDate?.() ?? null,
              respondedAt: data.respondedAt?.toDate?.() ?? null,
              followUpCount: Number(data.followUpCount) || 0,
              lastFollowUpAt: data.lastFollowUpAt?.toDate?.() ?? null,
              responseCount: Array.isArray(data.responseHistory) ? data.responseHistory.length : 0,
              forwardedToAdmin: data.forwardedToAdmin === true,
              respondedByName: data.respondedByName ?? '',
              approvedByName: data.approvedByName ?? ''
            };
          }).sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
        },
        (error) => {
          console.error('REPORTS ERROR:', error);
          this.toast('Could not load student reports.', 'error');
        }
      )
    );

  }

  // Assignment notices from the administrator (notifications where targetUid == this teacher).
  private subscribeNotifications(uid: string): void {

    this.unsubNotifications?.();

    this.unsubNotifications = runInInjectionContext(this.injector, () =>
      onSnapshot(
        query(collection(this.firestore, 'notifications'), where('targetUid', '==', uid)),
        (snapshot) => {

          const list = snapshot.docs
            .filter((d) => TEACHER_NOTIFICATION_TYPES.includes((d.data() as any).type))
            .map((d) => {
              const n: any = d.data();
              return {
                id: d.id,
                type: n.type || '',
                title: n.title || 'Notification',
                message: n.message || '',
                action: n.action || '',
                read: !!n.read,
                createdAt: n.createdAt?.toDate?.() ?? null,
                reportId: n.reportId || '',
                studentUid: n.studentUid || '',
                subjectId: n.subjectId || '',
                chatId: n.chatId || ''
              };
            })
            .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));

          // Pop up anything new that arrives while the dashboard is open.
          if (this.notificationsLoaded) {
            const fresh = snapshot.docChanges()
              .filter((c) => c.type !== 'removed' && !(c.doc.data() as any).read &&
                TEACHER_NOTIFICATION_TYPES.includes((c.doc.data() as any).type));
            if (fresh.length === 1) {
              this.toast((fresh[0].doc.data() as any).message || 'You have a new notification.', 'success');
            } else if (fresh.length > 1) {
              this.toast(`You have ${fresh.length} new subject assignment updates.`, 'success');
            }
          }

          this.notifications = list;
          this.notificationsLoaded = true;
          this.syncAlertNotifications();

        },
        (error) => console.error('NOTIFICATIONS ERROR:', error)
      )
    );

  }

  get unreadNotifications(): number {
    return this.notifications.filter((n) => !n.read).length;
  }

  toggleNotifications(): void {
    this.showNotifications = !this.showNotifications;
    if (this.showNotifications) this.markNotificationsRead();
  }

  // Opening the panel marks everything in it as read.
  private async markNotificationsRead(): Promise<void> {

    const unread = this.notifications.filter((n) => !n.read);

    if (!unread.length) return;

    try {
      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        unread.forEach((n) => batch.update(doc(this.firestore, 'notifications', n.id), { read: true, readAt: serverTimestamp() }));
        await batch.commit();
      });
    } catch (error) {
      console.error('MARK READ ERROR:', error);
    }

  }

  // ================= DERIVED DATA =================

  private recompute(): void {

    this.totalStudents = new Set(this.subjects.flatMap((s) => s.studentUids)).size;

    // Attendance index: subjectId → date → studentUid → status
    const index = new Map<string, Map<string, Map<string, AttendanceStatus>>>();

    for (const a of this.attendance) {
      if (!index.has(a.subjectId)) index.set(a.subjectId, new Map());
      const byDate = index.get(a.subjectId)!;
      if (!byDate.has(a.date)) byDate.set(a.date, new Map());
      byDate.get(a.date)!.set(a.studentUid, a.status);
    }

    let recordedTotal = 0;
    let expectedTotal = 0;

    this.missingClasses = [];

    this.subjectCompletion = this.subjects.map((subject) => {

      const dates = meetingDates(subject, this.todayKey);
      const byDate = index.get(subject.id);
      let recorded = 0;

      for (const date of dates) {
        const marks = byDate?.get(date);
        const count = subject.studentUids.filter((u) => marks?.has(u)).length;
        recorded += count;
        if (count < subject.studentUids.length) {
          this.missingClasses.push({ subject, date, recorded: count, expected: subject.studentUids.length });
        }
      }

      const expected = dates.length * subject.studentUids.length;

      recordedTotal += recorded;
      expectedTotal += expected;

      return {
        subject,
        recorded,
        expected,
        percent: expected ? Math.round((recorded / expected) * 100) : 100,
        nextClass: this.nextClassLabel(subject)
      };

    });

    this.missingClasses.sort((a, b) => b.date.localeCompare(a.date));

    this.completionRecorded = recordedTotal;
    this.completionExpected = expectedTotal;
    this.completionPercent = expectedTotal ? Math.round((recordedTotal / expectedTotal) * 100) : 100;

    this.buildStudentSummaries(index);
    this.buildSessions(index);
    this.buildRoster();
    this.buildAnalytics();
    this.buildAttendanceAlerts();
    this.buildRecordRows();

  }

  // ================= DASHBOARD OVERVIEW =================
  // Built from the same live data as every other section (subjects, students,
  // attendance, reports), so it updates as soon as the administrator changes
  // an assignment or enrollment.

  private subscribeDrops(uid: string): void {
    this.unsubDrops?.();
    this.unsubDrops = runInInjectionContext(this.injector, () =>
      onSnapshot(query(collection(this.firestore, 'enrollmentDrops'), where('teacherUid', '==', uid)), (snap) => {
        this.drops = snap.docs.map((d) => {
          const x: any = d.data();
          return { subjectId: x.subjectId || '', studentUid: x.studentUid || '', studentName: x.studentName || '', studentId: x.studentId || '', droppedAt: x.droppedAt?.toDate?.() ?? null };
        });
      }, (error) => console.error('DROPS ERROR:', error))
    );
  }

  // Unique students across all assigned subjects (a student in two subjects counts once).
  get uniqueEnrolled(): number {
    return new Set(this.subjects.flatMap((s) => s.studentUids)).size;
  }

  get todayClasses(): TodayClass[] {
    const list: TodayClass[] = [];
    for (const subject of this.subjects) {
      for (const session of sessionsBetween(subject, this.todayKey, this.todayKey)) {
        const marks = this.attendance.filter((a) => a.subjectId === subject.id && a.date === this.todayKey && subject.studentUids.includes(a.studentUid));
        const count = (st: AttendanceStatus) => marks.filter((m) => m.status === st).length;
        list.push({
          subject, session,
          enrolled: subject.studentUids.length,
          recorded: marks.length,
          present: count('Present'), late: count('Late'), absent: count('Absent'), excused: count('Excused')
        });
      }
    }
    return list.sort((a, b) => a.session.start.localeCompare(b.session.start));
  }

  get todayTotals(): { present: number; late: number; absent: number; excused: number; recorded: number; expected: number; percent: number } {
    const t = { present: 0, late: 0, absent: 0, excused: 0, recorded: 0, expected: 0, percent: 0 };
    for (const c of this.todayClasses) {
      t.present += c.present; t.late += c.late; t.absent += c.absent; t.excused += c.excused;
      t.recorded += c.recorded; t.expected += c.enrolled;
    }
    t.percent = t.expected ? Math.round((t.recorded / t.expected) * 100) : 0;
    return t;
  }

  todayStatus(subject: SubjectDoc): { label: string; tone: string } {
    const c = this.todayClasses.find((x) => x.subject.id === subject.id);
    if (!c) return { label: 'No class today', tone: 'muted' };
    if (!c.enrolled) return { label: 'No students enrolled', tone: 'muted' };
    if (c.recorded >= c.enrolled) return { label: 'Attendance complete', tone: 'good' };
    if (c.recorded) return { label: `${c.recorded} of ${c.enrolled} recorded`, tone: 'warn' };
    return { label: 'Not taken yet', tone: 'bad' };
  }

  slotLines(subject: SubjectDoc): { day: string; time: string; room: string }[] {
    return effectiveSlots(subject)
      .slice()
      .sort((a, b) => a.day - b.day || a.start.localeCompare(b.start))
      .map((x) => ({ day: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][x.day], time: x.end && x.end !== x.start ? timeRangeLabel(x.start, x.end) : formatTime(x.start), room: x.room || subject.room || '' }));
  }

  // Take Attendance: the existing attendance page, on today's session (or the
  // subject's most recent one when there's no class today).
  takeAttendance(subject: SubjectDoc): void {
    const today = sessionsBetween(subject, this.todayKey, this.todayKey)[0];
    if (today) {
      this.openAttendanceFor(subject.id, today.date);
    } else {
      this.go('attendance');
      this.selectAttSubject(subject.id);
    }
  }

  sessionTime(sess: ClassSession): string {
    return sess.end && sess.end !== sess.start ? timeRangeLabel(sess.start, sess.end) : formatTime(sess.start);
  }

  openDashSubject(subjectId: string): void {
    this.go('dashboard');
    this.dashSubjectId = subjectId;
    this.dashSearch = '';
    this.dashStatus = 'Enrolled';
    this.dashSortDesc = false;
  }

  get dashSubject(): SubjectDoc | undefined {
    return this.subjectById(this.dashSubjectId);
  }

  // Officially enrolled students (subject.studentUids) plus students dropped
  // from this subject, with their attendance summary for this subject only.
  get dashRows(): EnrolledRow[] {
    const subject = this.dashSubject;
    if (!subject) return [];
    const statsFor = (uid: string) => computeStats(this.attendance.filter((a) => a.subjectId === subject.id && a.studentUid === uid).map((a) => a.status));
    const rows: EnrolledRow[] = subject.studentUids.map((uid) => {
      const st = this.students.get(uid);
      return { uid, fullName: st?.fullName || 'Student', studentId: st?.studentId || '', email: st?.email || '', status: 'Enrolled' as const, droppedAt: null, stats: statsFor(uid) };
    });
    const seen = new Set(subject.studentUids);
    for (const d of this.drops.filter((x) => x.subjectId === subject.id && !seen.has(x.studentUid))) {
      seen.add(d.studentUid);
      rows.push({ uid: d.studentUid, fullName: d.studentName || 'Student', studentId: d.studentId, email: this.students.get(d.studentUid)?.email || '', status: 'Dropped', droppedAt: d.droppedAt, stats: statsFor(d.studentUid) });
    }
    const q = this.dashSearch.trim().toLowerCase();
    return rows
      .filter((r) => (this.dashStatus === 'All' || r.status === this.dashStatus) &&
        (!q || r.fullName.toLowerCase().includes(q) || r.studentId.toLowerCase().includes(q)))
      .sort((a, b) => (this.dashSortDesc ? -1 : 1) * a.fullName.localeCompare(b.fullName));
  }

  // That student's records in this subject, on the Attendance Records page.
  viewStudentRecords(row: EnrolledRow): void {
    const subject = this.dashSubject;
    if (!subject) return;
    this.clearRecFilters();
    this.recSubject = subject.id;
    this.subjSearch[subject.id] = row.studentId || row.fullName;
    this.go('overview');
  }

  // ================= ATTENDANCE RECORDS (main page) =================
  // Every recorded date for this teacher's assigned subjects (the live
  // attendance query already returns only records this teacher may read).

  private sessionFor(subject: SubjectDoc, date: string): ClassSession | undefined {
    return sessionsBetween({ ...subject, termStart: '' }, date, date)[0];
  }

  private buildRecordRows(): void {
    const rows: RecordRow[] = [];
    for (const record of this.attendance) {
      const subject = this.subjectById(record.subjectId);
      if (!subject) continue;
      const student = this.students.get(record.studentUid);
      const session = this.sessionFor(subject, record.date);
      const start = session?.start || record.scheduledStart || '';
      const end = session?.end || '';
      const remarks = [
        reasonText(record),
        record.handbookRule,
        record.lateConversionId ? 'Counted in a late → absence conversion' : ''
      ].filter(Boolean).join(' · ');
      rows.push({
        record,
        subject,
        studentName: student?.fullName || record.studentName || 'Student',
        studentId: student?.studentId || record.studentId || '',
        scheduledTime: start && end ? timeRangeLabel(start, end) : start ? formatTime(start) : '—',
        sessionStart: start,
        sessionEnd: end,
        timeIn: record.arrivalTime ? formatTime(record.arrivalTime) : '',
        remarks,
        lockReason: subject.studentUids.includes(record.studentUid) ? '' : 'Student is no longer enrolled in this subject'
      });
    }
    this.recordRows = rows.sort((a, b) =>
      b.record.date.localeCompare(a.record.date) || a.subject.code.localeCompare(b.subject.code) || a.studentName.localeCompare(b.studentName));
  }

  get filteredRecords(): RecordRow[] {
    const q = this.recSearch.trim().toLowerCase();
    return this.recordRows.filter((r) =>
      (!q || r.studentName.toLowerCase().includes(q) || r.studentId.toLowerCase().includes(q)) &&
      (this.recSubject === 'All' || r.subject.id === this.recSubject) &&
      (this.recStatus === 'All' || r.record.status === this.recStatus) &&
      (!this.recMonth || r.record.date.startsWith(this.recMonth)) &&
      (!this.recFrom || r.record.date >= this.recFrom) &&
      (!this.recTo || r.record.date <= this.recTo)
    );
  }

  get recordSubjects(): SubjectDoc[] {
    return this.recSubject === 'All' ? this.subjects : this.subjects.filter((s) => s.id === this.recSubject);
  }

  // One subject's rows: shared filters plus that container's own search.
  recordsFor(subjectId: string): RecordRow[] {
    const q = (this.subjSearch[subjectId] || '').trim().toLowerCase();
    return this.filteredRecords.filter((r) =>
      r.subject.id === subjectId &&
      (!q || r.studentName.toLowerCase().includes(q) || r.studentId.toLowerCase().includes(q)));
  }

  totalFor(subjectId: string): number {
    return this.recordRows.filter((r) => r.subject.id === subjectId).length;
  }

  pageCountFor(subjectId: string): number {
    return Math.max(1, Math.ceil(this.recordsFor(subjectId).length / this.recPageSize));
  }

  pageFor(subjectId: string): number {
    return Math.min(this.subjPage[subjectId] || 1, this.pageCountFor(subjectId));
  }

  pagedFor(subjectId: string): RecordRow[] {
    const page = this.pageFor(subjectId);
    return this.recordsFor(subjectId).slice((page - 1) * this.recPageSize, page * this.recPageSize);
  }

  setSubjPage(subjectId: string, page: number): void {
    this.subjPage[subjectId] = Math.max(1, Math.min(page, this.pageCountFor(subjectId)));
  }

  get recFiltersActive(): boolean {
    return !!(this.recSearch || this.recFrom || this.recTo || this.recMonth) || this.recSubject !== 'All' || this.recStatus !== 'All' ||
      Object.values(this.subjSearch).some(Boolean);
  }

  onRecFilter(): void {
    this.subjPage = {};
  }

  // Subject code or name clicked: show only that subject (by its Firestore ID).
  // Search, status, month and date filters stay as they are.
  selectRecSubject(subjectId: string): void {
    if (!this.subjectById(subjectId)) return;
    // Switching to another subject clears the per-subject student search so
    // the new subject isn't filtered by a name typed for the previous one.
    if (this.recSubject !== subjectId) this.subjSearch = {};
    this.recSubject = subjectId;
    this.onRecFilter();
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  viewAllSubjects(): void {
    this.recSubject = 'All';
    this.onRecFilter();
  }

  clearRecFilters(): void {
    this.recSearch = '';
    this.recSubject = 'All';
    this.recFrom = '';
    this.recTo = '';
    this.recMonth = '';
    this.recStatus = 'All';
    this.subjSearch = {};
    this.subjPage = {};
  }

  // ---------- edit one record ----------

  openEdit(row: RecordRow): void {
    if (row.lockReason) {
      this.toast(row.lockReason + ' — the record can\'t be edited.', 'error');
      return;
    }
    this.editRow = row;
    this.editStatus = row.record.status;
    this.editArrival = row.record.arrivalTime || '';
    this.editExcuse = row.record.reasonCategory || '';
    this.editExcuseOther = row.record.reasonOther || '';
    this.editReason = '';
    this.editSubmitted = false;
    this.editSaving = false;
  }

  closeEdit(): void {
    if (this.editSaving) return;
    this.editRow = null;
  }

  get editLateCheck() {
    const row = this.editRow;
    if (!row || this.editStatus !== 'Late') return null;
    return checkLateness(row.sessionStart, row.sessionEnd, this.editArrival, this.policy.lateThresholdPercent);
  }

  get editErrors(): { status?: string; arrival?: string; excuse?: string; reason?: string } {
    const errors: { status?: string; arrival?: string; excuse?: string; reason?: string } = {};
    const row = this.editRow;
    if (!row) return errors;
    if (this.editStatus === 'Late') {
      if (!row.sessionStart || !row.sessionEnd) errors.arrival = 'This class has no scheduled start and end time, so Late can\'t be checked. Ask the administrator to set the schedule.';
      else if (!this.editArrival) errors.arrival = 'Enter the time the student arrived.';
      else if (this.editLateCheck && !this.editLateCheck.ok) errors.arrival = this.editLateCheck.error;
    }
    if (this.editStatus === 'Excused') {
      if (!this.editExcuse) errors.excuse = 'Choose the reason for the excused absence.';
      else if (this.editExcuse === 'Other' && this.editExcuseOther.trim().length < 3) errors.excuse = 'Describe the reason.';
    }
    const same = this.editStatus === row.record.status &&
      (this.editStatus !== 'Late' || this.editArrival === row.record.arrivalTime) &&
      (this.editStatus !== 'Excused' || (this.editExcuse === row.record.reasonCategory && this.editExcuseOther.trim() === row.record.reasonOther));
    if (same) errors.status = 'Choose a different status (or change the details) to make a correction.';
    if (this.editReason.trim().length < 5) errors.reason = 'Write the reason for this correction (at least 5 characters).';
    return errors;
  }

  // Corrects the record and writes an attendanceAudit entry (original →
  // corrected, editor, reason, server time) in one batch; the student is
  // notified only after it saves.
  async saveEdit(): Promise<void> {

    const row = this.editRow;
    this.editSubmitted = true;
    if (!row || this.editSaving || Object.keys(this.editErrors).length) return;

    const subject = this.subjectById(row.subject.id);
    if (!subject || !subject.studentUids.includes(row.record.studentUid)) {
      this.toast('You can only edit records of students enrolled in your subjects.', 'error');
      return;
    }

    this.editSaving = true;
    const record = row.record;
    const status = this.editStatus;
    const reason = this.editReason.trim();
    const attendanceRef = doc(this.firestore, 'attendance', record.id);

    try {

      const snap = await runInInjectionContext(this.injector, () => getDoc(attendanceRef));
      const originalStatus = snap.exists() ? ((snap.data() as any).status ?? '') : '';

      const details = status === 'Late'
        ? { ...EMPTY_REASON, arrivalTime: this.editArrival, scheduledStart: row.sessionStart, scheduledEnd: row.sessionEnd }
        : status === 'Excused'
          ? { ...EMPTY_REASON, reasonCategory: this.editExcuse, reasonOther: this.editExcuse === 'Other' ? this.editExcuseOther.trim() : '' }
          : { ...EMPTY_REASON };

      let auditId = '';

      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        const auditRef = doc(collection(this.firestore, 'attendanceAudit'));
        auditId = auditRef.id;
        batch.set(attendanceRef, {
          subjectId: subject.id,
          subjectCode: subject.code,
          subjectName: subject.name,
          teacherUid: this.uid,
          teacherName: this.teacherName,
          studentUid: record.studentUid,
          studentName: row.studentName,
          studentId: row.studentId,
          date: record.date,
          status,
          ...details,
          ...(originalStatus !== status ? { lastCorrectionId: auditRef.id } : {}),
          updatedAt: serverTimestamp(),
          updatedBy: this.uid
        }, { merge: true });
        if (originalStatus !== status) {
          batch.set(auditRef, {
            attendanceId: record.id,
            reportId: '',
            studentUid: record.studentUid,
            studentName: row.studentName,
            studentId: row.studentId,
            subjectId: subject.id,
            subjectCode: subject.code,
            subjectName: subject.name,
            teacherUid: this.uid,
            classDate: record.date,
            originalStatus,
            correctedStatus: status,
            reason,
            requestedBy: this.uid,
            requestedByName: this.teacherName,
            correctedBy: this.uid,
            correctedByName: this.teacherName,
            correctedByRole: 'teacher',
            approvedBy: this.uid,
            approvedByName: this.teacherName,
            requestStatus: 'Approved',
            createdAt: serverTimestamp()
          });
        }
        await batch.commit();
      });

      // Saved — tell the student (fixed ID per correction, so no duplicates).
      let notified = true;
      try {
        await runInInjectionContext(this.injector, () => setDoc(doc(this.firestore, 'notifications', `corr_${auditId}`), {
          type: 'attendanceRecorded',
          targetUid: record.studentUid,
          targetRole: 'student',
          subjectId: subject.id,
          subjectCode: subject.code,
          subjectName: subject.name,
          date: record.date,
          status,
          title: `Attendance corrected · ${subject.code}`,
          message: `${this.teacherName} corrected your ${subject.code} attendance for ${this.formatDate(record.date)} from ${originalStatus || 'not recorded'} to ${status}. Reason: ${reason}`,
          read: false,
          createdAt: serverTimestamp(),
          createdBy: this.uid
        }));
      } catch (error) {
        console.error('CORRECTION NOTICE ERROR:', error);
        notified = false;
      }

      this.zone.run(() => {
        this.editSaving = false;
        this.editRow = null;
        this.toast(notified
          ? `Saved: ${row.studentName}'s ${subject.code} record for ${this.formatDate(record.date)} is now ${status}. The student was notified.`
          : `Saved the correction, but the student notification could not be sent.`, notified ? 'success' : 'error');
      });

    } catch (error) {
      console.error('EDIT ATTENDANCE ERROR:', error);
      this.zone.run(() => {
        this.editSaving = false;
        this.toast('Could not save the correction. Nothing was changed — please try again.', 'error');
      });
    }

  }

  // ================= EXPORT MONTHLY REPORT =================
  // A summary of ONE selected month (the records table above is unaffected),
  // downloaded as a PDF and submitted to the administrators.

  openExport(): void {
    this.exportOpen = true;
    this.exportError = '';
    // With one subject open on the records page, export that subject by default.
    if (this.recSubject !== 'All' && this.subjectById(this.recSubject)) {
      this.exportSubject = this.recSubject;
      this.onExportScopeChange();
    }
  }

  closeExport(): void {
    if (this.exporting) return;
    this.exportOpen = false;
  }

  get exportStudents(): Student[] {
    const scope = this.exportSubject === 'All' ? this.subjects : this.subjects.filter((s) => s.id === this.exportSubject);
    const uids = new Set(scope.flatMap((s) => s.studentUids));
    return [...uids].map((u) => this.students.get(u)).filter((s): s is Student => !!s)
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  onExportScopeChange(): void {
    if (this.exportStudent !== 'All' && !this.exportStudents.some((s) => s.uid === this.exportStudent)) this.exportStudent = 'All';
  }

  private pct(part: number, whole: number): number {
    return whole ? Math.round((part / whole) * 100) : 0;
  }

  // Expected = scheduled sessions in the month (up to today) × enrolled
  // students; each existing record is counted once; unrecorded opportunities
  // are reported separately and never counted as absences.
  private buildMonthlyReport(): MonthlyReport | string {

    const month = this.exportMonth;
    if (!/^\d{4}-\d{2}$/.test(month)) return 'Choose a month.';

    const first = `${month}-01`;
    const lastDay = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
    const last = `${month}-${String(lastDay).padStart(2, '0')}`;
    const until = last < this.todayKey ? last : this.todayKey;
    if (first > this.todayKey) return 'That month hasn\'t started yet, so there is nothing to report.';

    const scope = this.exportSubject === 'All' ? this.subjects : this.subjects.filter((s) => s.id === this.exportSubject);
    const studentFilter = this.exportStudent === 'All' ? '' : this.exportStudent;

    const byKey = new Map<string, AttendanceDoc>();
    for (const a of this.attendance) byKey.set(`${a.subjectId}_${a.date}_${a.studentUid}`, a);

    const blank = (): MonthlyCounts => ({ expected: 0, present: 0, late: 0, absent: 0, excused: 0, notRecorded: 0 });
    const add = (c: MonthlyCounts, status: AttendanceStatus | '') => {
      c.expected++;
      if (status === 'Present') c.present++;
      else if (status === 'Late') c.late++;
      else if (status === 'Absent') c.absent++;
      else if (status === 'Excused') c.excused++;
      else c.notRecorded++;
    };

    const totals = blank();
    const perStudent = new Map<string, { counts: MonthlyCounts; subjects: Set<string> }>();
    const perDay = new Map<string, MonthlyCounts>();
    const perWeek = new Map<string, MonthlyCounts>();

    for (const subject of scope) {
      const students = subject.studentUids.filter((u) => !studentFilter || u === studentFilter);
      for (const session of sessionsBetween(subject, first, until)) {
        const weekKey = dateKey(startOfWeek(parseDateKey(session.date)));
        for (const uid of students) {
          const status = byKey.get(`${subject.id}_${session.date}_${uid}`)?.status ?? '';
          add(totals, status);
          if (!perStudent.has(uid)) perStudent.set(uid, { counts: blank(), subjects: new Set() });
          const entry = perStudent.get(uid)!;
          add(entry.counts, status);
          entry.subjects.add(subject.code);
          if (!perDay.has(session.date)) perDay.set(session.date, blank());
          add(perDay.get(session.date)!, status);
          if (!perWeek.has(weekKey)) perWeek.set(weekKey, blank());
          add(perWeek.get(weekKey)!, status);
        }
      }
    }

    if (!totals.expected) {
      return 'No scheduled classes for this selection in that month (up to today), so there is no attendance to report.';
    }

    const rateOf = (c: MonthlyCounts): number | null => {
      const counted = c.present + c.late + c.absent;
      return counted ? Math.round(((c.present + c.late) / counted) * 100) : null;
    };

    const rows: MonthlyStudentRow[] = [...perStudent.entries()].map(([uid, e]) => {
      const st = this.students.get(uid);
      return { name: st?.fullName || 'Student', studentId: st?.studentId || '', subjects: [...e.subjects].join(', '), ...e.counts, rate: rateOf(e.counts) };
    }).sort((a, b) => a.name.localeCompare(b.name));

    const dayLabel = (key: string) => parseDateKey(key).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
    const days: MonthlyPeriod[] = [...perDay.keys()].sort().map((k) => ({ label: dayLabel(k), ...perDay.get(k)! }));
    const weeks: MonthlyPeriod[] = [...perWeek.keys()].sort().map((k, i) => {
      const start = parseDateKey(k);
      const end = new Date(start); end.setDate(start.getDate() + 6);
      const short = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      return { label: `Week ${i + 1} (${short(start)} - ${short(end)})`, ...perWeek.get(k)! };
    });

    // Plain-language explanations, computed from the numbers above.
    const sentences: string[] = [];
    const monthLabel = parseDateKey(first).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const attended = totals.present + totals.late;
    sentences.push(`In ${monthLabel}, ${this.pct(attended, totals.expected)}% of the ${totals.expected} expected student attendances were Present or Late, ` +
      `${this.pct(totals.absent, totals.expected)}% were Absent and ${this.pct(totals.excused, totals.expected)}% were Excused.` +
      (totals.notRecorded ? ` ${totals.notRecorded} (${this.pct(totals.notRecorded, totals.expected)}%) have not been recorded yet and are not counted as absences.` : ''));
    const overall = rateOf(totals);
    if (overall !== null) sentences.push(`Using the school's rule (Present and Late count as attended; Excused is not counted), the attendance rate for the month is ${overall}%.`);
    for (const d of days) {
      const parts = [`${this.pct(d.present + d.late, d.expected)}% of the expected student attendance was Present or Late`];
      if (d.absent) parts.push(`${this.pct(d.absent, d.expected)}% was Absent`);
      if (d.excused) parts.push(`${this.pct(d.excused, d.expected)}% was Excused`);
      if (d.notRecorded) parts.push(`${this.pct(d.notRecorded, d.expected)}% was not recorded`);
      sentences.push(`On ${d.label}, ${parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0]}.`);
    }
    weeks.forEach((w, i) => {
      const rate = this.pct(w.present + w.late, w.expected);
      sentences.push(`During ${w.label.split(' (')[0]}, attendance reached ${rate}%, while ${this.pct(w.absent, w.expected)}% was recorded as Absent.`);
      if (i > 0) {
        const prev = this.pct(weeks[i - 1].present + weeks[i - 1].late, weeks[i - 1].expected);
        const name = (x: MonthlyPeriod) => x.label.split(' (')[0];
        sentences.push(rate === prev
          ? `Attendance stayed at ${rate}% from ${name(weeks[i - 1])} to ${name(w)}.`
          : `Attendance ${rate > prev ? 'increased' : 'decreased'} from ${prev}% in ${name(weeks[i - 1])} to ${rate}% in ${name(w)}.`);
      }
    });
    const recordedDays = days.filter((d) => d.expected > d.notRecorded);
    if (recordedDays.length > 1) {
      const rateDay = (d: MonthlyPeriod) => this.pct(d.present + d.late, d.expected);
      const best = recordedDays.reduce((a, b) => (rateDay(b) > rateDay(a) ? b : a));
      const worst = recordedDays.reduce((a, b) => (rateDay(b) < rateDay(a) ? b : a));
      if (rateDay(best) !== rateDay(worst)) sentences.push(`The highest attendance was on ${best.label} (${rateDay(best)}%) and the lowest on ${worst.label} (${rateDay(worst)}%).`);
    }

    const subjectLabel = this.exportSubject === 'All'
      ? `All my subjects (${scope.map((s) => s.code).join(', ')})`
      : `${scope[0]?.code} - ${scope[0]?.name}`;
    const student = studentFilter ? this.students.get(studentFilter) : undefined;

    return {
      month,
      monthLabel,
      scopeLabel: subjectLabel,
      subjectId: this.exportSubject === 'All' ? '' : this.exportSubject,
      studentUid: studentFilter,
      studentName: student ? `${student.fullName}${student.studentId ? ' (' + student.studentId + ')' : ''}` : '',
      rows,
      totals,
      rate: overall,
      days,
      weeks,
      sentences
    };

  }

  private renderReportPdf(r: MonthlyReport): Blob {

    const pdf = new SimplePdf();
    const left = pdf.margin;
    const width = pdf.width - pdf.margin * 2;
    const C = PDF_COLORS;

    // Header
    pdf.rect(0, 0, pdf.width, 92, C['brand']);
    pdf.text(left, 38, 'Monthly Attendance Report', 20, true, C['white']);
    pdf.text(left, 60, `${r.monthLabel}  |  ${r.scopeLabel}`, 11, false, C['white']);
    pdf.text(left, 78, 'University of Science and Technology of Southern Philippines', 9, false, C['white']);
    pdf.y = 112;

    pdf.text(left, pdf.y, `Teacher: ${this.teacherName}`, 10, true); pdf.y += 15;
    if (r.studentName) { pdf.text(left, pdf.y, `Student: ${r.studentName}`, 10, true); pdf.y += 15; }
    pdf.text(left, pdf.y, `Generated: ${new Date().toLocaleString('en-US')}`, 9, false, C['muted']); pdf.y += 10;

    // Summary
    pdf.heading('Summary');
    const t = r.totals;
    const items: [string, number, number[]][] = [
      ['Expected', t.expected, C['brand']], ['Present', t.present, C['present']], ['Late', t.late, C['late']],
      ['Absent', t.absent, C['absent']], ['Excused', t.excused, C['excused']], ['Not recorded', t.notRecorded, C['muted']]
    ];
    const box = width / items.length;
    items.forEach(([label, value, color], i) => {
      pdf.rect(left + i * box + 2, pdf.y, box - 4, 44, C['shade']);
      pdf.text(left + i * box + 10, pdf.y + 18, label, 8, false, C['muted']);
      pdf.text(left + i * box + 10, pdf.y + 36, String(value), 15, true, color as any);
    });
    pdf.y += 56;
    pdf.paragraph(`Attendance rate: ${r.rate === null ? 'not available (no recorded classes)' : r.rate + '%'}  (Present + Late) / (Present + Late + Absent). Excused and not-recorded classes are not counted.`, 9, C['muted']);

    // Stacked bar helper
    const bar = (label: string, c: MonthlyCounts) => {
      pdf.ensure(20);
      const barX = left + 150, barW = width - 150 - 40;
      pdf.text(left, pdf.y + 10, label, 8.5);
      let x = barX;
      const seg = (n: number, color: number[]) => { const w = c.expected ? (n / c.expected) * barW : 0; pdf.rect(x, pdf.y + 2, w, 10, color as any); x += w; };
      seg(c.present, C['present']); seg(c.late, C['late']); seg(c.absent, C['absent']); seg(c.excused, C['excused']); seg(c.notRecorded, C['none']);
      pdf.text(barX + barW + 6, pdf.y + 10, `${this.pct(c.present + c.late, c.expected)}%`, 8.5, true);
      pdf.y += 16;
    };
    const legend = () => {
      pdf.ensure(16);
      let x = left;
      ([['Present', C['present']], ['Late', C['late']], ['Absent', C['absent']], ['Excused', C['excused']], ['Not recorded', C['none']]] as [string, number[]][])
        .forEach(([label, color]) => { pdf.rect(x, pdf.y + 2, 8, 8, color as any); pdf.text(x + 11, pdf.y + 9, label, 8, false, C['muted']); x += SimplePdf.textWidth(label, 8) + 26; });
      pdf.y += 16;
    };

    // Students
    pdf.heading(r.studentName ? 'Student summary' : 'Students');
    const cols = [
      { h: 'Student', w: 150 }, { h: 'ID', w: 72 }, { h: 'Subjects', w: 80 },
      { h: 'P', w: 30 }, { h: 'L', w: 30 }, { h: 'A', w: 30 }, { h: 'E', w: 30 }, { h: 'NR', w: 30 }, { h: 'Rate', w: 39 }
    ];
    const rowLine = (values: string[], bold: boolean, shade: boolean) => {
      pdf.ensure(16);
      if (shade) pdf.rect(left, pdf.y, width, 15, C['shade']);
      let x = left + 4;
      values.forEach((v, i) => {
        let text = v;
        while (SimplePdf.textWidth(text, 8.5, bold) > cols[i].w - 6 && text.length > 3) text = text.slice(0, -3) + '..';
        pdf.text(x, pdf.y + 11, text, 8.5, bold);
        x += cols[i].w;
      });
      pdf.y += 15;
    };
    rowLine(cols.map((c) => c.h), true, true);
    r.rows.forEach((row, i) => rowLine([row.name, row.studentId || '-', row.subjects, String(row.present), String(row.late), String(row.absent), String(row.excused), String(row.notRecorded), row.rate === null ? '-' : row.rate + '%'], false, i % 2 === 1));
    pdf.paragraph('P = Present, L = Late, A = Absent, E = Excused, NR = scheduled but not recorded.', 8, C['muted']);

    // Daily and weekly analytics
    pdf.heading('Daily attendance');
    legend();
    r.days.forEach((d) => bar(d.label, d));
    pdf.heading('Weekly attendance');
    legend();
    r.weeks.forEach((w) => bar(w.label, w));

    pdf.heading('What the numbers show');
    r.sentences.forEach((s) => pdf.paragraph('- ' + s, 9.5));

    return pdf.toBlob();

  }

  private reportFileName(r: MonthlyReport): string {
    const scope = r.subjectId ? (this.subjectById(r.subjectId)?.code || 'subject') : 'all-subjects';
    const who = r.studentUid ? '_' + (this.students.get(r.studentUid)?.studentId || 'student') : '';
    return `Monthly-Report_${this.teacherUsername || 'teacher'}_${r.month}_${scope}${who}.pdf`.replace(/[^\w.-]+/g, '-');
  }

  // Download first (the teacher keeps a copy), then submit the same file to
  // the administrators. One submission per teacher + month + scope: exporting
  // again replaces it instead of creating duplicates.
  async runExport(): Promise<void> {

    if (this.exporting) return;
    this.exportError = '';

    const built = this.buildMonthlyReport();
    if (typeof built === 'string') {
      this.exportError = built;
      return;
    }
    const report = built;

    this.exporting = true;

    let blob: Blob;
    const fileName = this.reportFileName(report);
    try {
      blob = this.renderReportPdf(report);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (error) {
      console.error('REPORT PDF ERROR:', error);
      this.exporting = false;
      this.exportError = 'Could not create the PDF. Please try again.';
      return;
    }

    try {
      const pdfData: string = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      if (pdfData.length > 900_000) throw new Error('Report too large to submit');

      const id = `${this.uid}_${report.month}_${report.subjectId || 'all'}_${report.studentUid || 'all'}`;

      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        batch.set(doc(this.firestore, 'monthlyReports', id), {
          teacherUid: this.uid,
          teacherName: this.teacherName,
          month: report.month,
          monthLabel: report.monthLabel,
          subjectId: report.subjectId,
          scopeLabel: report.scopeLabel,
          studentUid: report.studentUid,
          studentName: report.studentName,
          totals: report.totals,
          rate: report.rate,
          studentCount: report.rows.length,
          fileName,
          pdfData,
          submittedAt: serverTimestamp()
        });
        batch.set(doc(collection(this.firestore, 'adminActivity')), {
          type: 'monthlyReport',
          message: `${this.teacherName} submitted the ${report.monthLabel} attendance report (${report.scopeLabel}${report.studentName ? ', ' + report.studentName : ''}).`,
          monthlyReportId: id,
          actorUid: this.uid,
          actorName: this.teacherName,
          readBy: [],
          createdAt: serverTimestamp()
        });
        await batch.commit();
      });

      this.zone.run(() => {
        this.exporting = false;
        this.exportOpen = false;
        this.toast(`${report.monthLabel} report downloaded and submitted to the administrator.`, 'success');
      });

    } catch (error) {
      console.error('REPORT SUBMIT ERROR:', error);
      this.zone.run(() => {
        this.exporting = false;
        this.exportError = 'The PDF was downloaded, but submitting it to the administrator failed. Please try Export again.';
      });
    }

  }

  private buildStudentSummaries(index: Map<string, Map<string, Map<string, AttendanceStatus>>>): void {

    const rows: StudentSummary[] = [];

    for (const subject of this.subjects) {

      const byDate = index.get(subject.id);

      for (const uid of subject.studentUids) {

        const student = this.students.get(uid);
        if (!student) continue;

        const statuses: AttendanceStatus[] = [];
        byDate?.forEach((marks) => {
          const s = marks.get(uid);
          if (s) statuses.push(s);
        });

        const stats = computeStats(statuses);

        // Badge from consecutive absences (Present/Late resets the run).
        const records = this.attendance.filter((a) => a.subjectId === subject.id && a.studentUid === uid && a.date <= this.todayKey);
        const streak = absenceStreak(records, this.policy);
        rows.push({ student, subject, stats, level: streakAlertLevel(streak), consecutive: streak.consecutive });

      }

    }

    this.studentSummaries = rows.sort((a, b) =>
      a.subject.code.localeCompare(b.subject.code) || a.student.fullName.localeCompare(b.student.fullName)
    );

  }

  get filteredSummaries(): StudentSummary[] {
    const q = this.studentSearch.trim().toLowerCase();
    return this.studentSummaries.filter((r) =>
      (this.studentSubjectFilter === 'All' || r.subject.id === this.studentSubjectFilter) &&
      (!q || r.student.fullName.toLowerCase().includes(q) || r.student.studentId.includes(q))
    );
  }

  get pendingReports(): number {
    return this.reports.filter((r) => r.status === 'Pending').length;
  }

  get atRiskCount(): number {
    return this.studentSummaries.filter((r) => r.level === 'critical' || r.level === 'exceeded').length;
  }

  get firstName(): string {
    return this.teacherName.split(' ')[0] || 'Teacher';
  }

  get initials(): string {
    return this.teacherName.split(' ').map((p) => p.charAt(0)).slice(0, 2).join('').toUpperCase() || 'T';
  }

  subjectById(id: string): SubjectDoc | undefined {
    return this.subjects.find((s) => s.id === id);
  }

  scheduleLabel(days: number[]): string {
    return scheduleLabel(days);
  }

  // e.g. "Mon 7:00 – 10:00 AM · CL-1, Thu 9:00 AM – 12:00 PM · CL-2" from the admin's schedule.
  scheduleSummary(subject: SubjectDoc): string {
    const slots = effectiveSlots(subject);
    if (!slots.length) return 'No schedule yet';
    return slots.map((x) => `${WEEKDAY_NAMES[x.day]} ${timeRangeLabel(x.start, x.end)}${x.room ? ' · ' + x.room : ''}`).join(', ');
  }

  private nextClassLabel(subject: SubjectDoc): string {

    const slots = effectiveSlots(subject);

    if (!slots.length) return 'No schedule';

    const nowMin = this.today.getHours() * 60 + this.today.getMinutes();

    for (let i = 0; i < 8; i++) {
      const d = new Date(this.today);
      d.setDate(d.getDate() + i);
      const slot = slots
        .filter((x) => x.day === d.getDay())
        .find((x) => i > 0 || Number(x.end.slice(0, 2)) * 60 + Number(x.end.slice(3, 5)) > nowMin);
      if (slot) {
        const when = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : WEEKDAY_NAMES[d.getDay()];
        return `${when} · ${timeRangeLabel(slot.start, slot.end)}${slot.room ? ' · ' + slot.room : ''}`;
      }
    }

    return 'No schedule';

  }

  // ================= SESSIONS =================
  // A session is one subject on one scheduled date. It counts as completed only
  // when every enrolled student has a saved attendance record for it.

  private buildSessions(index: Map<string, Map<string, Map<string, AttendanceStatus>>>): void {

    const until = new Date(this.today);
    until.setDate(until.getDate() + 14);
    const untilKey = dateKey(until);

    this.allSessions = this.subjects
      .flatMap((subject) => sessionsBetween(subject, subject.termStart || this.todayKey, untilKey))
      .sort(compareSessions);

    this.sessionMarks = new Map();

    for (const sess of this.allSessions) {
      const subject = this.subjectById(sess.subjectId);
      const marks = index.get(sess.subjectId)?.get(sess.date);
      const count = subject ? subject.studentUids.filter((u) => marks?.has(u)).length : 0;
      this.sessionMarks.set(sess.key, count);
    }

    // Once subjects, students and attendance are all in, open the right session.
    if (!this.sessionAutoPicked && this.attendanceLoaded && this.subjects.length) {
      this.sessionAutoPicked = true;
      const pick = this.pickSession();
      if (pick) {
        this.attSubjectId = pick.subjectId;
        this.attDate = pick.date;
      }
    }

  }

  sessionRecorded(sess: ClassSession): number {
    return this.sessionMarks.get(sess.key) ?? 0;
  }

  sessionExpected(sess: ClassSession): number {
    return this.subjectById(sess.subjectId)?.studentUids.length ?? 0;
  }

  sessionComplete(sess: ClassSession): boolean {
    const expected = this.sessionExpected(sess);
    return expected > 0 && this.sessionRecorded(sess) >= expected;
  }

  // The session to work on: the first incomplete one this week up to today;
  // otherwise the next scheduled one; otherwise the most recent.
  private pickSession(subjectId?: string): ClassSession | undefined {

    const pool = this.allSessions.filter((x) => !subjectId || x.subjectId === subjectId);
    const weekStart = dateKey(startOfWeek(this.today));

    return pool.find((x) => x.date >= weekStart && x.date <= this.todayKey && !this.sessionComplete(x))
      ?? pool.find((x) => x.date > this.todayKey)
      ?? [...pool].reverse().find((x) => x.date <= this.todayKey);

  }

  get currentSession(): ClassSession | undefined {
    return this.allSessions.find((x) => x.subjectId === this.attSubjectId && x.date === this.attDate);
  }

  get isWorkingSession(): boolean {
    const pick = this.pickSession();
    return !!pick && pick.subjectId === this.attSubjectId && pick.date === this.attDate;
  }

  // Neighbouring sessions across all of this teacher's subjects.
  private neighbourSession(direction: 1 | -1): ClassSession | undefined {
    const here = { subjectId: this.attSubjectId, date: this.attDate, start: this.currentSession?.start ?? '00:00' };
    const sorted = this.allSessions;
    if (direction === 1) {
      return sorted.find((x) => compareSessions(x as ClassSession, here as ClassSession) > 0 && !(x.subjectId === here.subjectId && x.date === here.date));
    }
    return [...sorted].reverse().find((x) => compareSessions(x as ClassSession, here as ClassSession) < 0 && !(x.subjectId === here.subjectId && x.date === here.date));
  }

  get nextSession(): ClassSession | undefined {
    return this.neighbourSession(1);
  }

  get previousSession(): ClassSession | undefined {
    return this.neighbourSession(-1);
  }

  goToSession(sess: ClassSession | undefined): void {
    if (!sess) return;
    if (this.hasUnsavedChanges && !confirm('You have unsaved attendance changes. Discard them?')) return;
    this.attSubjectId = sess.subjectId;
    this.attDate = sess.date;
    this.justCompletedSession = false;
    this.buildRoster();
  }

  goToWorkingSession(): void {
    this.goToSession(this.pickSession());
  }

  sessionLabel(sess: ClassSession): string {
    const subject = this.subjectById(sess.subjectId);
    return `${subject?.code ?? ''} · ${this.formatDate(sess.date)} · ${timeRangeLabel(sess.start, sess.end)}${sess.room ? ' · ' + sess.room : ''}`;
  }

  // ================= ATTENDANCE =================

  get currentSubject(): SubjectDoc | undefined {
    return this.subjectById(this.attSubjectId);
  }

  // Most recent class day on or before today, so the form opens on a real meeting.
  private defaultDateFor(subject?: SubjectDoc): string {
    if (!subject?.days.length) return this.todayKey;
    const d = new Date(this.today);
    for (let i = 0; i < 7; i++) {
      if (subject.days.includes(d.getDay())) return dateKey(d);
      d.setDate(d.getDate() - 1);
    }
    return this.todayKey;
  }

  get dateIsClassDay(): boolean {
    const subject = this.currentSubject;
    if (!subject || !this.attDate) return true;
    return subject.days.includes(parseDateKey(this.attDate).getDay());
  }

  get attWeekdayName(): string {
    return this.attDate ? parseDateKey(this.attDate).toLocaleDateString('en-US', { weekday: 'long' }) + 's' : '';
  }

  get dateError(): string {
    if (!this.attDate) return 'Choose a date.';
    if (this.attDate > this.todayKey) return 'You can only record attendance for today or past dates.';
    const subject = this.currentSubject;
    if (subject?.termStart && this.attDate < subject.termStart) return 'This date is before the term started.';
    return '';
  }

  selectAttSubject(id: string): void {
    if (this.hasUnsavedChanges && !confirm('You have unsaved attendance changes. Discard them?')) return;
    this.attSubjectId = id;
    this.attDate = this.pickSession(id)?.date ?? this.defaultDateFor(this.currentSubject);
    this.justCompletedSession = false;
    this.buildRoster();
  }

  onDateChange(): void {
    this.justCompletedSession = false;
    this.buildRoster();
  }

  openAttendanceFor(subjectId: string, date: string): void {
    this.attSubjectId = subjectId;
    this.attDate = date;
    this.section = 'attendance';
    this.sidebarOpen = false;
    this.buildRoster();
  }

  // Merges saved records for the chosen subject/date with any edits in progress.
  buildRoster(): void {

    const subject = this.currentSubject;

    if (!subject) {
      this.roster = [];
      return;
    }

    // Keep in-progress edits when the same subject/date re-renders (e.g. a live update).
    const sameView = this.roster.length && this.rosterKey === `${subject.id}|${this.attDate}`;
    const pending = new Map(this.roster.filter((r) => this.rowChanged(r)).map((r) => [r.student.uid, r]));

    const saved = new Map(
      this.attendance
        .filter((a) => a.subjectId === subject.id && a.date === this.attDate)
        .map((a) => [a.studentUid, a])
    );

    this.roster = subject.studentUids
      .map((uid) => this.students.get(uid))
      .filter((s): s is Student => !!s)
      .sort((a, b) => a.fullName.localeCompare(b.fullName))
      .map((student) => {

        const record = saved.get(student.uid);
        const savedReason: AttendanceReason = record
          ? {
              reasonCategory: record.reasonCategory,
              reasonOther: record.reasonOther,
              arrivalTime: record.arrivalTime,
              scheduledStart: record.scheduledStart,
              handbookRule: record.handbookRule
            }
          : { ...EMPTY_REASON };
        const edited = sameView ? pending.get(student.uid) : undefined;

        return {
          student,
          saved: record?.status ?? null,
          savedReason,
          status: edited ? edited.status : record?.status ?? null,
          reason: edited ? edited.reason : { ...savedReason },
          savedProof: record?.proofFileName ?? '',
          proof: edited ? edited.proof : null,
          proofRemoved: edited ? edited.proofRemoved : false
        };

      });

    this.rosterKey = `${subject.id}|${this.attDate}`;

  }

  private rosterKey = '';

  get filteredRoster(): RosterRow[] {
    const q = this.rosterSearch.trim().toLowerCase();
    if (!q) return this.roster;
    return this.roster.filter((r) =>
      r.student.fullName.toLowerCase().includes(q) || r.student.studentId.includes(q)
    );
  }

  get rosterCounts(): Record<AttendanceStatus | 'Unmarked', number> {
    const counts = { Present: 0, Late: 0, Absent: 0, Excused: 0, Unmarked: 0 };
    for (const r of this.roster) counts[r.status ?? 'Unmarked']++;
    return counts;
  }

  // Changed = new status, or (for Late/Excused) edited details.
  rowChanged(r: RosterRow): boolean {
    if (!r.status) return false;
    if (r.status !== r.saved) return true;
    if (!this.needsReason(r.status)) return false;
    if (r.proof || r.proofRemoved) return true;
    const a = r.reason, b = r.savedReason;
    return a.reasonCategory !== b.reasonCategory || a.reasonOther !== b.reasonOther ||
      a.arrivalTime !== b.arrivalTime || a.scheduledStart !== b.scheduledStart;
  }

  get changedRows(): RosterRow[] {
    return this.roster.filter((r) => this.rowChanged(r));
  }

  // True for statuses that open a form (Late, Excused).
  needsReason(status: AttendanceStatus | null): boolean {
    return !!status && NEEDS_DETAILS.includes(status);
  }

  // Late needs both times; Excused needs a reason (typed text when "Other").
  rowMissingReason(r: RosterRow): boolean {
    if (r.status === 'Late') {
      if (!r.reason.arrivalTime || !r.reason.scheduledStart) return true;
      return !this.checkLate(this.attDate, r.reason.scheduledStart, r.reason.arrivalTime).ok;
    }
    if (r.status === 'Excused') return !r.reason.reasonCategory || (r.reason.reasonCategory === 'Other' && !r.reason.reasonOther.trim());
    return false;
  }

  reasonSummary(r: { reason?: AttendanceReason } & Partial<AttendanceReason>, status: AttendanceStatus | null): string {
    const d: AttendanceReason = (r as any).reason ?? r;
    if (status === 'Late') {
      if (!d.arrivalTime) return '';
      const late = this.minutesBetween(d.scheduledStart, d.arrivalTime);
      return `Arrived ${formatTime(d.arrivalTime)}${late ? ` · ${late} min late` : ''}`;
    }
    if (status === 'Excused') return reasonText(d);
    return '';
  }

  private minutesBetween(start: string, end: string): number | null {
    if (!start || !end) return null;
    const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const diff = toMin(end) - toMin(start);
    return diff > 0 ? diff : null;
  }

  get hasUnsavedChanges(): boolean {
    return this.changedRows.length > 0;
  }

  get rosterFullySaved(): boolean {
    return this.roster.length > 0 && this.roster.every((r) => r.saved);
  }

  // Late and Excused open their form (the status changes once it's filled in);
  // Present and Absent apply immediately.
  setStatus(row: RosterRow, status: AttendanceStatus): void {

    if (this.needsReason(status)) {
      this.openReasonForm(row, status);
      return;
    }

    row.status = status;
    row.reason = { ...EMPTY_REASON };

  }

  markAllUnmarked(status: AttendanceStatus): void {
    for (const r of this.roster) {
      if (!r.status) r.status = status;
    }
  }

  resetRoster(): void {
    for (const r of this.roster) {
      r.status = r.saved;
      r.reason = { ...r.savedReason };
    }
  }

  // ---------- reason form ----------

  private blankReasonForm(): ReasonForm {
    return { ...EMPTY_REASON };
  }

  openReasonForm(row: RosterRow, status: AttendanceStatus): void {

    // Start from what's already recorded for this status, so editing keeps it.
    const source = row.status === status ? row.reason
      : row.saved === status ? row.savedReason
      : null;

    this.reasonForm = { ...EMPTY_REASON, ...(source ?? {}) };

    // Late: the scheduled start comes from the administrator's schedule for that day.
    if (status === 'Late') {
      const slot = this.scheduledSlotFor(this.attDate);
      if (slot) this.reasonForm.scheduledStart = slot.start;
      else if (!this.reasonForm.scheduledStart) this.reasonForm.scheduledStart = scheduledStartFrom(this.currentSubject?.time ?? '');
    }

    this.reasonRow = row;
    this.reasonStatus = status;
    this.reasonSubmitted = false;
    this.reasonProof = row.proof;
    this.reasonProofRemoved = row.proofRemoved;
    this.reasonProofError = '';

  }

  closeReasonForm(): void {
    this.reasonRow = null;
    this.reasonStatus = null;
  }

  get reasonErrors(): Partial<Record<keyof ReasonForm, string>> {

    const f = this.reasonForm;
    const e: Partial<Record<keyof ReasonForm, string>> = {};

    if (this.reasonStatus === 'Late') {
      if (!f.scheduledStart) e.scheduledStart = 'Enter the scheduled start time.';
      if (!f.arrivalTime) e.arrivalTime = 'Enter the actual arrival time.';
      else if (f.scheduledStart && !this.lateCheck.ok) e.arrivalTime = this.lateCheck.error;
    }

    if (this.reasonStatus === 'Excused') {
      if (!f.reasonCategory) e.reasonCategory = 'Choose a reason for the excused absence.';
      else if (f.reasonCategory === 'Other' && f.reasonOther.trim().length < 3) e.reasonOther = 'Type the reason (at least 3 characters).';
    }

    return e;

  }

  reasonError(key: keyof ReasonForm): string {
    return this.reasonSubmitted ? (this.reasonErrors[key] ?? '') : '';
  }

  // The schedule slot for the subject on a given date (earliest one that day).
  scheduledSlotFor(dateKeyValue: string) {
    const subject = this.currentSubject;
    if (!subject || !dateKeyValue) return undefined;
    const weekday = parseDateKey(dateKeyValue).getDay();
    return effectiveSlots(subject).filter((x) => x.day === weekday && x.end > x.start).sort((a, b) => a.start.localeCompare(b.start))[0];
  }

  get lateSlotLabel(): string {
    const slot = this.scheduledSlotFor(this.attDate);
    return slot ? `${rangeLabel(slot.start, slot.end)}${slot.room ? ' · ' + slot.room : ''}` : '';
  }

  // Scheduled end of the session the given start belongs to ('' if it doesn't match the schedule).
  private scheduledEndFor(dateKeyValue: string, start: string): string {
    const slot = this.scheduledSlotFor(dateKeyValue);
    return slot && slot.start === start ? slot.end : '';
  }

  private checkLate(dateKeyValue: string, start: string, arrival: string): LatenessCheck {
    return checkLateness(start, this.scheduledEndFor(dateKeyValue, start), arrival, this.policy.lateThresholdPercent);
  }

  // Recomputed on every change of arrival time, start time or session date.
  get lateCheck(): LatenessCheck {
    return this.checkLate(this.attDate, this.reasonForm.scheduledStart, this.reasonForm.arrivalTime);
  }

  get lateMinutes(): number | null {
    return this.minutesBetween(this.reasonForm.scheduledStart, this.reasonForm.arrivalTime);
  }

  // Applies the form to the row; it's written to Firestore with Save Attendance.
  applyReasonForm(): void {

    this.reasonSubmitted = true;

    const row = this.reasonRow;
    const status = this.reasonStatus;

    if (!row || !status || Object.keys(this.reasonErrors).length) return;

    const f = this.reasonForm;
    const late = status === 'Late';

    row.status = status;
    row.reason = {
      reasonCategory: late ? '' : f.reasonCategory,
      reasonOther: !late && f.reasonCategory === 'Other' ? f.reasonOther.trim() : '',
      arrivalTime: late ? f.arrivalTime : '',
      scheduledStart: late ? f.scheduledStart : '',
      handbookRule: ''
    };
    row.proof = this.reasonProof;
    row.proofRemoved = this.reasonProofRemoved;

    this.closeReasonForm();

  }

  // ---------- supporting photo ----------

  // The saved photo's name while the form is open ('' when none or removed).
  get reasonSavedProof(): string {
    return this.reasonRow && !this.reasonProofRemoved ? this.reasonRow.savedProof : '';
  }

  async onProofFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const problem = proofCheck(file);
    if (problem) {
      this.reasonProofError = problem;
      return;
    }
    this.reasonProofBusy = true;
    this.reasonProofError = '';
    try {
      const draft = await compressProof(file);
      this.reasonProof = draft;
      this.reasonProofRemoved = false;
    } catch {
      this.reasonProofError = 'This image could not be read. Try another JPG or PNG photo.';
    }
    this.reasonProofBusy = false;
    this.refreshView();
  }

  private refreshView(): void {
    try {
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    } catch {
      // The page was closed meanwhile; nothing to refresh.
    }
  }

  // Removes the picked photo; a photo that was already saved is removed on Save Attendance.
  removeReasonProof(): void {
    if (this.reasonProof) this.reasonProof = null;
    else if (this.reasonRow?.savedProof) this.reasonProofRemoved = true;
    this.reasonProofError = '';
  }

  previewDraftProof(): void {
    const p = this.reasonProof;
    if (!p || !this.reasonRow) return;
    this.proofView = {
      title: `${this.reasonRow.student.fullName} · ${this.reasonStatus}`,
      subtitle: 'Not saved yet',
      fileName: p.fileName, dataUrl: p.dataUrl, loading: false, error: ''
    };
  }

  previewSavedProof(): void {
    const row = this.reasonRow;
    const subject = this.currentSubject;
    if (!row || !subject) return;
    this.openProof(attendanceDocId(subject.id, this.attDate, row.student.uid), `${row.student.fullName} · ${row.saved}`, this.formatDate(this.attDate));
  }

  // Loads a saved photo (only the subject's teacher and admins can read it).
  async openProof(attendanceId: string, title: string, subtitle: string): Promise<void> {
    this.proofView = { title, subtitle, fileName: '', dataUrl: '', loading: true, error: '' };
    try {
      const snap = await runInInjectionContext(this.injector, () => getDoc(doc(this.firestore, 'attendanceProofs', attendanceId)));
      const d: any = snap.data();
      if (this.proofView) {
        this.proofView = d?.dataUrl
          ? { ...this.proofView, fileName: d.fileName || 'photo.jpg', dataUrl: d.dataUrl, loading: false }
          : { ...this.proofView, loading: false, error: 'The supporting photo could not be found.' };
      }
    } catch (error) {
      console.error('PROOF LOAD ERROR:', error);
      if (this.proofView) this.proofView = { ...this.proofView, loading: false, error: 'You don\'t have access to this photo, or it could not be loaded.' };
    }
    this.refreshView();
  }

  openRecordProof(r: RecordRow): void {
    this.openProof(r.record.id, `${r.studentName} · ${r.record.status}`, `${r.subject.code} · ${this.formatDate(r.record.date)}`);
  }

  hasProof(record: AttendanceDoc): boolean {
    return !!record.proofFileName && PROOF_STATUSES.includes(record.status);
  }

  closeProofView(): void {
    this.proofView = null;
  }

  formatTime(t: string): string {
    return formatTime(t);
  }

  // Writes one doc per changed student with a fixed ID, so re-saving a
  // student/date updates the existing record instead of adding another.
  async saveAttendance(): Promise<void> {

    const subject = this.currentSubject;

    if (!subject || this.saving) return;

    if (this.dateError) {
      this.toast(this.dateError, 'error');
      return;
    }

    const unmarked = this.roster.filter((r) => !r.status).length;

    if (!this.changedRows.length) {
      this.toast(unmarked ? 'Mark at least one student before saving.' : 'No changes to save.', 'error');
      return;
    }

    const incomplete = this.changedRows.find((r) => this.rowMissingReason(r));

    if (incomplete) {
      const lateError = incomplete.status === 'Late' && incomplete.reason.arrivalTime
        ? this.checkLate(this.attDate, incomplete.reason.scheduledStart, incomplete.reason.arrivalTime).error : '';
      this.toast(lateError
        ? `${incomplete.student.fullName} cannot be saved as Late — ${lateError}`
        : `Add the ${incomplete.status === 'Late' ? 'arrival time' : 'reason'} for ${incomplete.student.fullName} (${incomplete.status}) before saving.`, 'error');
      this.openReasonForm(incomplete, incomplete.status!);
      return;
    }

    this.saving = true;

    const rows = this.changedRows;
    const savedDate = this.attDate;
    // Rows with a real attendance change (status or Late/Excused details).
    const attRows = rows.filter((r) => !this.onlyProofChanged(r));

    // Last check before anything is written: no Late below the policy threshold.
    const badLate = attRows.find((r) => r.status === 'Late' && !this.checkLate(savedDate, r.reason.scheduledStart, r.reason.arrivalTime).ok);
    if (badLate) {
      this.saving = false;
      this.toast(`${badLate.student.fullName} cannot be saved as Late — ${this.checkLate(savedDate, badLate.reason.scheduledStart, badLate.reason.arrivalTime).error}`, 'error');
      this.openReasonForm(badLate, 'Late');
      return;
    }

    try {

      await runInInjectionContext(this.injector, async () => {

        // Rows whose only change is the supporting photo skip this write (and the
        // student notice), exactly as before the photo feature existed.
        if (!attRows.length) return;

        const batch = writeBatch(this.firestore);

        for (const r of attRows) {

          const id = attendanceDocId(subject.id, this.attDate, r.student.uid);
          // Late/Excused details go on the same record; any other status clears them.
          // Late also stores the session's scheduled end so the rules can re-check the threshold.
          const details = this.needsReason(r.status) ? r.reason : { ...EMPTY_REASON };
          const lateEnd = r.status === 'Late' ? this.scheduledEndFor(savedDate, r.reason.scheduledStart) : '';

          batch.set(doc(this.firestore, 'attendance', id), {
            ...details,
            scheduledEnd: lateEnd,
            subjectId: subject.id,
            subjectCode: subject.code,
            subjectName: subject.name,
            teacherUid: this.uid,
            teacherName: this.teacherName,
            studentUid: r.student.uid,
            studentName: r.student.fullName,
            studentId: r.student.studentId,
            date: this.attDate,
            status: r.status,
            updatedAt: serverTimestamp(),
            updatedBy: this.uid
          }, { merge: true });
        }

        await batch.commit();

      });

      // Attendance is saved. Supporting photos are written separately, one
      // student at a time, so a photo problem can never block attendance.
      const proofFailed = await this.saveProofs(subject, savedDate, rows);

      this.zone.run(() => {
        this.saving = false;
        for (const r of attRows) {
          r.saved = r.status;
          r.savedReason = { ...r.reason };
        }
        const extra = unmarked ? ` ${unmarked} student${unmarked > 1 ? 's' : ''} still unmarked.` : '';
        if (attRows.length) {
          this.notifyStudentsOfAttendance(subject, savedDate, attRows.map((r) => ({ uid: r.student.uid, status: r.status! })));
        }
        this.justCompletedSession = !unmarked && !!this.currentSession;
        const photoNote = proofFailed.length
          ? ` The supporting photo for ${proofFailed.join(', ')} could not be saved — attach it again and save.`
          : '';
        this.toast(!attRows.length
          ? (proofFailed.length ? `Supporting photo not saved.${photoNote}` : 'Supporting photo saved.')
          : (this.justCompletedSession
            ? `Session complete — attendance saved for all ${this.roster.length} students in ${subject.code}.`
            : `Saved attendance for ${attRows.length} student${attRows.length > 1 ? 's' : ''} in ${subject.code}.${extra}`) + photoNote,
          proofFailed.length ? 'error' : 'success');
      });

    } catch (error) {
      console.error('SAVE ATTENDANCE ERROR:', error);
      this.zone.run(() => {
        this.saving = false;
        this.toast('Failed to save attendance. Please try again.', 'error');
      });
    }

  }

  // True when the status and its details are as saved and only the photo changed.
  private onlyProofChanged(r: RosterRow): boolean {
    if (r.status !== r.saved) return false;
    const a = r.reason, b = r.savedReason;
    return a.reasonCategory === b.reasonCategory && a.reasonOther === b.reasonOther &&
      a.arrivalTime === b.arrivalTime && a.scheduledStart === b.scheduledStart;
  }

  // Writes (or removes) each row's supporting photo in its own small write,
  // together with the record's proofFileName. Returns the students it failed for.
  private async saveProofs(subject: SubjectDoc, date: string, rows: RosterRow[]): Promise<string[]> {

    const failed: string[] = [];

    for (const r of rows) {

      const status = r.status!;
      const proofStatus = PROOF_STATUSES.includes(status);
      const id = attendanceDocId(subject.id, date, r.student.uid);
      const upload = proofStatus && !!r.proof;
      const remove = !upload && !!r.savedProof && (!proofStatus || r.proofRemoved);

      if (!upload && !remove) {
        r.proof = null;
        r.proofRemoved = false;
        continue;
      }

      try {
        await runInInjectionContext(this.injector, async () => {
          const batch = writeBatch(this.firestore);
          if (upload) {
            batch.set(doc(this.firestore, 'attendanceProofs', id), {
              attendanceId: id,
              subjectId: subject.id,
              subjectCode: subject.code,
              subjectName: subject.name,
              teacherUid: this.uid,
              teacherName: this.teacherName,
              studentUid: r.student.uid,
              studentName: r.student.fullName,
              studentId: r.student.studentId,
              date,
              status,
              fileName: r.proof!.fileName,
              contentType: 'image/jpeg',
              width: r.proof!.width,
              height: r.proof!.height,
              dataUrl: r.proof!.dataUrl,
              uploadedAt: serverTimestamp(),
              uploadedBy: this.uid
            });
            batch.update(doc(this.firestore, 'attendance', id), { proofFileName: r.proof!.fileName, proofUploadedAt: serverTimestamp() });
          } else {
            batch.delete(doc(this.firestore, 'attendanceProofs', id));
            batch.update(doc(this.firestore, 'attendance', id), { proofFileName: '' });
          }
          await batch.commit();
        });
        r.savedProof = upload ? r.proof!.fileName : '';
        r.proof = null;
        r.proofRemoved = false;
      } catch (error) {
        console.error('SUPPORTING PHOTO ERROR:', error);
        failed.push(r.student.fullName);
      }

    }

    return failed;

  }

  // One notification per student per class (fixed ID from the attendance record),
  // so saving the same student/date again updates it and marks it unread instead
  // of creating a duplicate. Only students whose records were just saved are notified.
  private async notifyStudentsOfAttendance(subject: SubjectDoc, date: string, saved: { uid: string; status: AttendanceStatus }[]): Promise<void> {

    if (!saved.length) return;

    try {
      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        for (const s of saved) {
          const attendanceId = attendanceDocId(subject.id, date, s.uid);
          batch.set(doc(this.firestore, 'notifications', `attendance_${attendanceId}`), {
            type: 'attendanceRecorded',
            targetUid: s.uid,
            targetRole: 'student',
            subjectId: subject.id,
            subjectCode: subject.code,
            subjectName: subject.name,
            date,
            status: s.status,
            attendanceId,
            title: `Attendance recorded · ${subject.code}`,
            message: `Your attendance for ${subject.code} — ${subject.name} on ${this.formatDate(date)} was recorded as ${s.status}.`,
            read: false,
            createdAt: serverTimestamp(),
            createdBy: this.uid,
            teacherName: this.teacherName
          });
        }
        await batch.commit();
      });
    } catch (error) {
      // Attendance is already saved; only the notices failed.
      console.error('ATTENDANCE NOTIFICATION ERROR:', error);
    }

  }

  // One notice per response (fixed ID from the response number), so the same
  // response never notifies twice.
  private async notifyStudentOfResponse(report: StudentReport, subject: SubjectDoc, status: string, response: string, corrected: string, forwarded = false): Promise<void> {

    const n = report.responseCount + 1;
    const date = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const title = `${report.subjectCode} attendance · ${report.classDate ? this.formatDate(report.classDate) : ''}`;
    const summary = response.length > 140 ? response.slice(0, 137) + '…' : response;

    try {
      await runInInjectionContext(this.injector, () =>
        setDoc(doc(this.firestore, 'notifications', `response_${report.id}_${n}`), {
          type: 'reportResponse',
          targetUid: report.uid,
          targetRole: 'student',
          reportId: report.id,
          subjectId: subject.id,
          subjectCode: subject.code,
          status,
          teacherName: this.teacherName,
          title: `Report ${status === 'Pending' ? 'updated' : status.toLowerCase()} · ${subject.code}`,
          message: `${this.teacherName} responded to "${title}" (${subject.name}) on ${date}: "${summary}" — status: ${status}.` +
            (corrected ? ` Correction completed: your attendance was changed to ${corrected}.` : '') +
            (forwarded ? ' Your report was forwarded to the administrators for a decision.' : ''),
          read: false,
          createdAt: serverTimestamp(),
          createdBy: this.uid
        })
      );
    } catch (error) {
      console.error('RESPONSE NOTIFICATION ERROR:', error);
      this.toast('Response saved, but the student notification could not be sent.', 'error');
    }

  }

  private async logForwardForAdmin(report: StudentReport): Promise<void> {
    try {
      await runInInjectionContext(this.injector, () => setDoc(doc(collection(this.firestore, 'adminActivity')), {
        type: 'correction',
        message: `${this.teacherName} forwarded ${report.studentName}'s attendance correction request (${report.subjectCode}, ${this.formatDate(report.classDate)}) for an administrator decision.`,
        reportId: report.id,
        actorUid: this.uid,
        actorName: this.teacherName,
        readBy: [],
        createdAt: serverTimestamp()
      }));
    } catch (error) {
      console.error('FORWARD LOG ERROR:', error);
    }
  }

  // Clicking a student-report notice opens that report for review.
  // ================= CHAT =================
  // Only conversations the assistant forwarded to this teacher (teacherUid == uid).

  private subscribeChats(uid: string): void {
    this.unsubChats?.();
    this.unsubChats = this.chatService.watchTeacherChats(uid, (chats) => {
      this.chats = chats;
      this.chatsLoaded = true;
    }, () => (this.chatsLoaded = true));
  }

  get activeChat(): ChatDoc | undefined {
    return this.chats.find((c) => c.id === this.activeChatId);
  }

  get chatUnread(): number {
    return this.chats.reduce((sum, c) => sum + c.unreadTeacher, 0);
  }

  openChat(chatId: string): void {
    if (this.activeChatId !== chatId) {
      this.unsubChatMessages?.();
      this.chatMessages = [];
      this.activeChatId = chatId;
      this.unsubChatMessages = this.chatService.watchMessages(chatId, (messages) => {
        this.chatMessages = messages;
        const chat = this.activeChat;
        if (chat?.unreadTeacher && this.section === 'chat') this.chatService.markRead(chat.id, 'unreadTeacher').catch(() => {});
      });
    }
    const chat = this.activeChat;
    if (chat?.unreadTeacher) this.chatService.markRead(chat.id, 'unreadTeacher').catch(() => {});
  }

  // Replies go into the same conversation; the student and the admin are notified.
  async sendChat(text: string): Promise<void> {

    const chat = this.activeChat;
    if (!chat || this.chatSending) return;

    // Paused by a waiting Tap-In, or muted / taken over by an administrator.
    if (!canSend(chat, 'teacher')) {
      this.toast(pausedNote(chat, 'teacher') || 'Messaging is paused in this conversation right now.', 'error');
      return;
    }

    this.chatSending = true;

    // "@Admin" alerts the administrators; the conversation carries on as normal.
    const mention = mentionsAdmin(text);

    try {
      await this.chatService.post(chat.id, this.uid, [{ sender: 'teacher', senderName: this.teacherName, text }], {
        ...(mention ? this.chatService.mentionUpdate() : {}),
        // During a Tap-In intervention the administrator follows the thread too.
        ...(!mention && chat.handledBy === 'admin' ? { unreadAdmin: this.chatService.unreadIncrement() } : {}),
        unreadStudent: this.chatService.unreadIncrement()
      });
      if (mention) {
        this.chatService.logForAdmin(this.uid, this.teacherName, chat.id,
          `@Admin mentioned by ${this.teacherName} (teacher) in Chat Support with ${chat.studentName} (${chat.subjectCode}): "${text.slice(0, 140)}"`);
      }
      this.chatService.notify(`chat_${chat.id}_student`, {
        type: 'chatReply', targetUid: chat.studentUid, targetRole: 'student', chatId: chat.id, subjectId: chat.subjectId,
        title: `Chat Support · ${this.teacherName} replied (${chat.subjectCode})`,
        message: `"${text.slice(0, 160)}"`,
        createdBy: this.uid
      });
      this.chatService.logForAdmin(this.uid, this.teacherName, chat.id,
        `${this.teacherName} replied to ${chat.studentName} (${chat.studentId}) in Chat Support (${chat.subjectCode}).`);
      this.zone.run(() => (this.chatSending = false));
    } catch (error) {
      console.error('TEACHER CHAT ERROR:', error);
      this.zone.run(() => {
        this.chatSending = false;
        this.toast('Message not sent. Please try again.', 'error');
      });
    }

  }

  chatCanSend(chat: ChatDoc): boolean {
    return canSend(chat, 'teacher');
  }

  chatPausedNote(chat: ChatDoc): string {
    return pausedNote(chat, 'teacher');
  }

  chatCanTapIn(chat: ChatDoc): boolean {
    return canRequestTapIn(chat);
  }

  // Ask an administrator to step in; messaging pauses until one accepts.
  async requestTapIn(reason: string): Promise<void> {
    const chat = this.activeChat;
    if (!chat || this.chatSending || !canRequestTapIn(chat)) return;
    this.chatSending = true;
    try {
      await this.chatService.requestTapIn(chat, 'teacher', this.uid, this.teacherName, reason);
      this.chatService.notify(`chat_${chat.id}_student`, {
        type: 'chatReply', targetUid: chat.studentUid, targetRole: 'student', chatId: chat.id, subjectId: chat.subjectId,
        title: `Chat Support · Tap-In requested (${chat.subjectCode})`,
        message: `${this.teacherName} asked an administrator to step in. Messaging is paused until an administrator joins.`,
        createdBy: this.uid
      });
      this.zone.run(() => {
        this.chatSending = false;
        this.toast('Tap-In requested. An administrator has been notified — messaging is paused until they join.', 'success');
      });
    } catch (error) {
      console.error('TAP-IN ERROR:', error);
      this.zone.run(() => {
        this.chatSending = false;
        this.toast('Could not request a Tap-In. Please try again.', 'error');
      });
    }
  }

  openNotification(n: TeacherNotification): void {
    if ((n.type === 'chatEscalated' || n.type === 'chatMessage' || n.type === 'chatReply') && n.chatId) {
      this.showNotifications = false;
      this.go('chat');
      this.openChat(n.chatId);
      return;
    }
    if (n.type === 'absenceRisk') {
      this.viewStudentAttendance(n.studentUid, n.subjectId);
      return;
    }
    if (n.type === 'studentAdded' || n.type === 'studentDropped' || n.type === 'teacherAssignment') {
      // The subject's enrolled-students list on the dashboard.
      this.showNotifications = false;
      if (this.subjectById(n.subjectId)) {
        this.openDashSubject(n.subjectId);
        this.dashStatus = n.type === 'studentDropped' ? 'All' : 'Enrolled';
      } else {
        this.go('dashboard');
      }
      return;
    }
    if (n.type === 'lateStreak') {
      this.showNotifications = false;
      this.go('alerts');
      return;
    }
    if (n.type !== 'studentReport' && n.type !== 'reportFollowUp' && n.type !== 'reportResolved') return;
    this.showNotifications = false;
    this.go('reports');
    const report = this.reports.find((r) => r.id === n.reportId);
    if (report) {
      this.reportFilter = 'All';
      this.openReview(report);
    }
  }

  statusSymbol(status: AttendanceStatus | null): string {
    return status ? status.charAt(0) : '—';
  }

  // ================= REPORTS =================

  get filteredReports(): StudentReport[] {
    const q = this.reportSearch.trim().toLowerCase();
    return this.reports.filter((r) =>
      (this.reportFilter === 'All' || r.status === this.reportFilter) &&
      (!q || r.studentName.toLowerCase().includes(q) || r.studentId.includes(q) || r.subjectCode.toLowerCase().includes(q))
    );
  }

  reportCount(status: string): number {
    return status === 'All' ? this.reports.length : this.reports.filter((r) => r.status === status).length;
  }

  openReview(report: StudentReport): void {
    this.reviewing = report;
    this.reviewDecision = report.status === 'Pending' || report.status === 'Under Review' ? 'Approved' : report.status as ReviewDecision;
    this.reviewResponse = this.reviewLocked(report) ? report.teacherResponse : '';
    this.reviewCorrected = (report.correctedStatus as AttendanceStatus) || this.suggestedCorrection(report);
    this.reviewTouched = false;
    this.reviewSaving = false;
    this.reviewConfirming = false;
  }

  // Decided, or forwarded to the administrators: view only.
  reviewLocked(report: StudentReport): boolean {
    return !isOpenReport(report.status) || report.forwardedToAdmin;
  }

  setReviewDecision(decision: ReviewDecision): void {
    this.reviewDecision = decision;
    this.reviewConfirming = false;
  }

  closeReview(): void {
    if (this.reviewSaving) return;
    this.reviewing = null;
  }

  // Pre-selects the status the student is asking for.
  private suggestedCorrection(report: StudentReport): AttendanceStatus | '' {
    const t = report.problemType.toLowerCase();
    if (t.includes('absent but i was present')) return 'Present';
    if (t.includes('late but i was on time')) return 'Present';
    if (t.includes('excused')) return 'Excused';
    return '';
  }

  get reviewError(): string {
    if (this.reviewResponse.trim().length < 5) return 'Write the reason for your decision (at least 5 characters). The student sees it.';
    return '';
  }

  // Saves the decision on the report itself. Approving with a corrected status
  // also updates that student's attendance record for the class date and writes
  // an audit entry (original → corrected) in the same batch. Forwarding hands the
  // decision to the administrators without touching the record.
  async saveReview(confirmed = false): Promise<void> {

    const report = this.reviewing;

    this.reviewTouched = true;

    if (!report || this.reviewSaving || this.reviewError) return;

    if (this.reviewLocked(report)) {
      this.toast(report.forwardedToAdmin ? 'This request is with the administrators.' : 'This request has already been decided.', 'error');
      return;
    }

    const subject = this.subjectById(report.subjectId) ??
      this.subjects.find((s) => s.code === report.subjectCode);

    if (!subject || !subject.studentUids.includes(report.uid)) {
      this.toast('This report is not for one of your enrolled students.', 'error');
      return;
    }

    if (this.reviewDecision === 'Approved' && this.reviewCorrected === 'Late') {
      this.toast('To record Late, use the Attendance page so the arrival time can be checked against the lateness rule.', 'error');
      return;
    }

    const correct = this.reviewDecision === 'Approved' && !!this.reviewCorrected && !!report.classDate;
    const forward = this.reviewDecision === 'Forward';
    const status = forward ? 'Under Review' : this.reviewDecision;
    const reason = this.reviewResponse.trim();

    // Clear confirmation before any attendance record changes.
    if (correct && !confirmed) {
      this.reviewConfirming = true;
      return;
    }

    this.reviewSaving = true;

    try {

      const attendanceRef = doc(this.firestore, 'attendance', attendanceDocId(subject.id, report.classDate, report.uid));

      // The record as it is now (not as it was when the student reported it).
      let originalStatus = '';
      if (correct) {
        const snap = await runInInjectionContext(this.injector, () => getDoc(attendanceRef));
        originalStatus = snap.exists() ? (snap.data() as any).status ?? '' : '';
        if (originalStatus === this.reviewCorrected) {
          this.zone.run(() => {
            this.reviewSaving = false;
            this.reviewConfirming = false;
            this.toast(`The record is already ${originalStatus}. Choose "Don't change the record" to approve without a correction.`, 'error');
          });
          return;
        }
      }

      await runInInjectionContext(this.injector, async () => {

        const batch = writeBatch(this.firestore);
        const auditRef = doc(collection(this.firestore, 'attendanceAudit'));

        batch.update(doc(this.firestore, 'attendanceReports', report.id), {
          status,
          teacherResponse: reason,
          correctedStatus: correct ? this.reviewCorrected : '',
          respondedAt: serverTimestamp(),
          respondedBy: this.uid,
          respondedByName: this.teacherName,
          responseHistory: arrayUnion({
            status: forward ? 'Forwarded to administrator' : status,
            response: reason,
            at: Timestamp.now(),
            byName: this.teacherName
          }),
          ...(forward ? { forwardedToAdmin: true, forwardedAt: serverTimestamp(), forwardedBy: this.uid, forwardedByName: this.teacherName } : {}),
          ...(correct ? { auditId: auditRef.id } : {})
        });

        if (correct) {
          const student = this.students.get(report.uid);
          batch.set(doc(collection(this.firestore, 'attendanceAudit'), auditRef.id), {
            attendanceId: attendanceRef.id,
            reportId: report.id,
            studentUid: report.uid,
            studentName: student?.fullName ?? report.studentName,
            studentId: student?.studentId ?? report.studentId,
            subjectId: subject.id,
            subjectCode: subject.code,
            subjectName: subject.name,
            teacherUid: this.uid,
            classDate: report.classDate,
            originalStatus,
            correctedStatus: this.reviewCorrected,
            reason,
            requestedBy: report.uid,
            requestedByName: report.studentName,
            correctedBy: this.uid,
            correctedByName: this.teacherName,
            correctedByRole: 'teacher',
            approvedBy: this.uid,
            approvedByName: this.teacherName,
            requestStatus: 'Approved',
            createdAt: serverTimestamp()
          });
          batch.set(attendanceRef, {
            lastCorrectionId: auditRef.id,
            subjectId: subject.id,
            subjectCode: subject.code,
            subjectName: subject.name,
            teacherUid: this.uid,
            teacherName: this.teacherName,
            studentUid: report.uid,
            studentName: student?.fullName ?? report.studentName,
            studentId: student?.studentId ?? report.studentId,
            date: report.classDate,
            status: this.reviewCorrected,
            ...(this.needsReason(this.reviewCorrected as AttendanceStatus) ? {} : EMPTY_REASON),
            updatedAt: serverTimestamp(),
            updatedBy: this.uid
          }, { merge: true });
        }

        await batch.commit();

      });

      // Saved — now tell the student (separate write; the response is already stored).
      this.notifyStudentOfResponse(report, subject, status, reason, correct ? this.reviewCorrected : '', forward);
      if (forward) this.logForwardForAdmin(report);

      this.zone.run(() => {
        this.reviewSaving = false;
        this.reviewConfirming = false;
        this.reviewing = null;
        this.toast(
          correct
            ? `Correction saved: ${originalStatus || 'not recorded'} → ${this.reviewCorrected}. Recorded in the audit trail.`
            : forward
              ? 'Forwarded to the administrators. The student was told it is under review.'
              : `Report marked as ${status}. The student can now see your response.`,
          'success'
        );
      });

    } catch (error) {
      console.error('REVIEW ERROR:', error);
      this.zone.run(() => {
        this.reviewSaving = false;
        this.reviewConfirming = false;
        this.toast('Failed to save. The record may have changed or the request was already decided — reopen it and try again.', 'error');
      });
    }

  }

  // ================= ATTENDANCE ALERTS =================
  // Built from the same live attendance records as everything else on this page,
  // only for this teacher's subjects and enrolled students, using the school's
  // policy from settings/attendancePolicy.

  private subscribePolicy(): void {
    this.unsubPolicy?.();
    this.unsubPolicy = runInInjectionContext(this.injector, () =>
      onSnapshot(doc(this.firestore, 'settings', 'attendancePolicy'), (snap) => {
        this.policy = toPolicy(snap.exists() ? snap.data() : null);
        this.policyLoaded = true;
        this.recompute();
      }, (error) => {
        console.error('POLICY ERROR:', error);
        this.policyLoaded = true;
      })
    );
  }

  private subscribeConversions(uid: string): void {
    this.unsubConversions?.();
    this.unsubConversions = runInInjectionContext(this.injector, () =>
      onSnapshot(query(collection(this.firestore, 'attendanceConversions'), where('teacherUid', '==', uid)), (snap) => {
        this.conversions = snap.docs.map((d) => {
          const c: any = d.data();
          return {
            id: d.id,
            studentName: c.studentName || '',
            studentId: c.studentId || '',
            subjectCode: c.subjectCode || '',
            dates: (c.originalRecords || []).map((r: any) => r.date),
            convertedAt: c.convertedAt?.toDate?.() ?? null,
            approvedByName: c.approvedByName || ''
          };
        }).sort((a, b) => (b.convertedAt?.getTime() ?? 0) - (a.convertedAt?.getTime() ?? 0));
      }, (error) => console.error('CONVERSIONS ERROR:', error))
    );
  }

  get streakSize(): number {
    return this.policy.lateToAbsence ? this.policy.latesPerAbsence : 3;
  }

  private buildAttendanceAlerts(): void {

    const lates: LateAlert[] = [];
    const risks: RiskAlert[] = [];

    for (const subject of this.subjects) {
      for (const uid of subject.studentUids) {

        const student = this.students.get(uid);
        if (!student) continue;

        const mine = this.attendance.filter((a) => a.subjectId === subject.id && a.studentUid === uid && a.date <= this.todayKey);

        for (const run of lateStreaks(mine, this.streakSize)) {
          lates.push({ id: lateConversionId(subject.id, uid, run.map((r) => r.date)), student, subject, records: run });
        }

        const stats = computeStats(mine.map((a) => a.status));
        // Consecutive absences per subject, not the total (see absenceStreak).
        const streak = absenceStreak(mine, this.policy);
        if (streak.level !== 'none') {
          const drop = streak.level === 'drop';
          risks.push({
            student, subject,
            absences: streak.total,
            consecutive: drop ? Math.max(streak.consecutive, this.policy.absenceLimit) : streak.consecutive,
            streakStart: drop ? streak.dropStart : streak.streakStart,
            rate: stats.rate,
            remaining: drop ? 0 : Math.max(this.policy.absenceLimit - streak.consecutive, 0),
            level: drop ? 'high' : 'approaching'
          });
        }

      }
    }

    this.lateAlerts = lates.sort((a, b) => b.records[b.records.length - 1].date.localeCompare(a.records[a.records.length - 1].date));
    this.riskAlerts = risks.sort((a, b) => (a.level === b.level ? b.absences - a.absences : a.level === 'high' ? -1 : 1));

    this.syncAlertNotifications();

  }

  get alertCount(): number {
    return this.lateAlerts.length + this.riskAlerts.filter((r) => r.level === 'high').length;
  }

  // Writes one bell notification per alert with a fixed ID (late streak: per run
  // of records; risk: per student + subject + level), and only if it doesn't
  // exist yet — so nothing is duplicated and read notices stay read.
  private async syncAlertNotifications(): Promise<void> {

    if (!this.uid || !this.attendanceLoaded || !this.notificationsLoaded || !this.policyLoaded || this.loading) return;

    const existing = new Set(this.notifications.map((n) => n.id));
    const writes: { id: string; data: any }[] = [];

    for (const a of this.lateAlerts) {
      const id = `late_${a.id}`;
      if (existing.has(id) || this.alertNoticesSent.has(id)) continue;
      writes.push({ id, data: {
        type: 'lateStreak',
        title: `${a.records.length} consecutive lates · ${a.subject.code}`,
        message: `${a.student.fullName} (${a.student.studentId}) was late ${a.records.length} classes in a row in ${a.subject.code} — ${a.records.map((r) => this.formatDate(r.date)).join(', ')}.` +
          (this.policy.lateToAbsence ? ` You can convert them to 1 absence under the school policy.` : ''),
        studentUid: a.student.uid,
        subjectId: a.subject.id,
        subjectCode: a.subject.code,
        conversionId: a.id
      } });
    }

    // One notice per run of absences (fixed ID with the run's first date), so
    // processing the same records again never repeats it, and a new run after
    // the student attended again warns again.
    const studentNotices: { id: string; data: any }[] = [];
    const dropFlags: RiskAlert[] = [];
    for (const r of this.riskAlerts) {
      const id = `consec_${r.subject.id}_${r.student.uid}_${r.streakStart}_${r.level}`;
      if (existing.has(id) || this.alertNoticesSent.has(id)) continue;
      const drop = r.level === 'high';
      writes.push({ id, data: {
        type: 'absenceRisk',
        title: `${drop ? 'Automatic drop' : 'Absence warning'} · ${r.subject.code}`,
        message: drop
          ? `${r.student.fullName} (${r.student.studentId}) was absent ${this.policy.absenceLimit} classes in a row in ${r.subject.code} and is automatically marked Dropped. The administrator has been notified to remove the student. Total absences: ${r.absences}.`
          : `${r.student.fullName} (${r.student.studentId}) has ${r.consecutive} absences in a row in ${r.subject.code}. One more absence in a row will drop the student. Total absences: ${r.absences}.`,
        studentUid: r.student.uid,
        subjectId: r.subject.id,
        subjectCode: r.subject.code,
        level: r.level
      } });
      studentNotices.push({ id: `consecstu_${r.subject.id}_${r.student.uid}_${r.streakStart}_${r.level}`, data: {
        type: drop ? 'absenceDrop' : 'absenceWarning',
        targetUid: r.student.uid,
        targetRole: 'student',
        subjectId: r.subject.id,
        subjectCode: r.subject.code,
        subjectName: r.subject.name,
        title: drop ? `Dropped · ${r.subject.code}` : `Absence warning · ${r.subject.code}`,
        message: drop
          ? `You were absent ${this.policy.absenceLimit} classes in a row in ${r.subject.code} — ${r.subject.name}, so you are automatically marked Dropped. The administrator will finalize your removal from the subject. Please talk to your teacher.`
          : `You have ${r.consecutive} absences in a row in ${r.subject.code} — ${r.subject.name}. If you are absent in the next class, you will be dropped from the subject. Attending the next class resets the count.`,
        read: false,
        createdAt: serverTimestamp(),
        createdBy: this.uid
      } });
      if (drop) dropFlags.push(r);
    }

    if (!writes.length) return;

    writes.forEach((w) => this.alertNoticesSent.add(w.id));

    try {
      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        for (const w of writes) {
          batch.set(doc(this.firestore, 'notifications', w.id), {
            ...w.data,
            targetUid: this.uid,
            targetRole: 'teacher',
            read: false,
            createdAt: serverTimestamp(),
            createdBy: this.uid
          });
        }
        await batch.commit();
      });
    } catch (error) {
      writes.forEach((w) => this.alertNoticesSent.delete(w.id));
      console.error('ALERT NOTIFICATION ERROR:', error);
      return;
    }

    // Student notices and the administrator's drop flags, separately, so a
    // problem with one never blocks the teacher's own alerts.
    try {
      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        for (const n of studentNotices) batch.set(doc(this.firestore, 'notifications', n.id), n.data);
        await batch.commit();
      });
    } catch (error) {
      console.error('STUDENT ABSENCE NOTICE ERROR:', error);
    }

    for (const r of dropFlags) {
      try {
        // Fixed ID per run: the administrator's bell shows it once; the admin
        // removes the student by hand (Student Enrollment → Remove).
        await runInInjectionContext(this.injector, () =>
          setDoc(doc(this.firestore, 'adminActivity', `drop_${r.subject.id}_${r.student.uid}_${r.streakStart}`), {
            type: 'consecutiveDrop',
            message: `Automatic drop: ${r.student.fullName} (${r.student.studentId}) was absent ${this.policy.absenceLimit} classes in a row in ${r.subject.code}. Open to remove the student from the subject.`,
            subjectId: r.subject.id,
            subjectCode: r.subject.code,
            studentUid: r.student.uid,
            studentName: r.student.fullName,
            actorUid: this.uid,
            actorName: this.teacherName,
            readBy: [],
            createdAt: serverTimestamp()
          })
        );
      } catch (error) {
        // Already logged for this run, or not allowed: the teacher's notice stands.
        console.error('DROP FLAG ERROR:', error);
      }
    }

  }

  // ---------- conversion ----------

  openConvert(alert: LateAlert): void {
    if (!this.policy.lateToAbsence) {
      this.toast('The school policy does not allow converting lates to an absence. Ask the administrator.', 'error');
      return;
    }
    this.convertTarget = alert;
  }

  closeConvert(): void {
    if (!this.converting) this.convertTarget = null;
  }

  // Saves the audit record, marks the late records as used, turns the latest one
  // into Absent, and notifies the student — all in one batch. The fixed conversion
  // ID means the same lates can't be converted twice.
  async confirmConvert(): Promise<void> {

    const a = this.convertTarget;

    if (!a || this.converting || !this.policy.lateToAbsence) return;

    this.converting = true;

    const last = a.records[a.records.length - 1];
    const dates = a.records.map((r) => r.date);

    try {

      await runInInjectionContext(this.injector, async () => {

        if ((await getDoc(doc(this.firestore, 'attendanceConversions', a.id))).exists()) {
          throw new Error('already-converted');
        }

        const batch = writeBatch(this.firestore);

        batch.set(doc(this.firestore, 'attendanceConversions', a.id), {
          studentUid: a.student.uid,
          studentName: a.student.fullName,
          studentId: a.student.studentId,
          subjectId: a.subject.id,
          subjectCode: a.subject.code,
          subjectName: a.subject.name,
          teacherUid: this.uid,
          originalRecords: a.records.map((r) => ({
            id: r.id, date: r.date, status: r.status, arrivalTime: r.arrivalTime, scheduledStart: r.scheduledStart
          })),
          convertedRecordId: last.id,
          result: 'Absent',
          policy: { latesPerAbsence: this.policy.latesPerAbsence },
          convertedAt: serverTimestamp(),
          approvedBy: this.uid,
          approvedByName: this.teacherName
        });

        for (const r of a.records) {
          batch.update(doc(this.firestore, 'attendance', r.id), {
            lateConversionId: a.id,
            ...(r.id === last.id ? { status: 'Absent', updatedAt: serverTimestamp(), updatedBy: this.uid } : {})
          });
        }

        batch.set(doc(this.firestore, 'notifications', `conversion_${a.id}`), {
          type: 'lateConversion',
          targetUid: a.student.uid,
          targetRole: 'student',
          subjectId: a.subject.id,
          subjectCode: a.subject.code,
          subjectName: a.subject.name,
          title: `Late arrivals counted as 1 absence · ${a.subject.code}`,
          message: `Under the school's attendance policy, your ${a.records.length} consecutive late arrivals in ${a.subject.code} — ${a.subject.name} (${dates.map((d) => this.formatDate(d)).join(', ')}) were counted as 1 absence by ${this.teacherName}. Your ${this.formatDate(last.date)} record now shows Absent.`,
          read: false,
          createdAt: serverTimestamp(),
          createdBy: this.uid
        });

        await batch.commit();

      });

      this.zone.run(() => {
        this.converting = false;
        this.convertTarget = null;
        this.toast(`Converted to 1 absence for ${a.student.fullName} in ${a.subject.code}. The student was notified.`, 'success');
      });

    } catch (error: any) {
      console.error('CONVERSION ERROR:', error);
      this.zone.run(() => {
        this.converting = false;
        this.toast(error?.message === 'already-converted'
          ? 'These late records were already converted.'
          : 'Conversion failed. Nothing was changed — please try again.', 'error');
      });
    }

  }

  // Opens the student's complete history and analytics for one subject.
  viewStudentAttendance(studentUid: string, subjectId: string): void {
    this.showNotifications = false;
    this.anSubject = this.subjectById(subjectId) ? subjectId : 'All';
    this.anMonth = 'All';
    this.anFrom = '';
    this.anTo = '';
    this.go('analytics');
    this.buildAnalytics();
    const row = this.anRows.find((r) => r.student.uid === studentUid);
    if (row) this.openDetails(row);
  }

  formatDates(dates: string[]): string {
    return dates.map((d) => this.formatDate(d)).join(', ');
  }

  riskLabel(level: string): string {
    return level === 'high' ? 'Dropped (awaiting admin)' : 'Warning';
  }

  // ================= ANALYTICS =================
  // Everything here is derived from this.attendance — the same live Firestore
  // query (attendance where teacherUid == this teacher) the rest of the page
  // uses — so it updates whenever records change.

  buildAnalytics(): void {

    const subjects = this.subjects.filter((s) => this.anSubject === 'All' || s.id === this.anSubject);
    const subjectIds = new Set(subjects.map((s) => s.id));
    const enrolled = new Map(subjects.map((s) => [s.id, new Set(s.studentUids)]));

    // Month choices: every month with records, plus the current month.
    const months = new Set(this.attendance.map((a) => a.date.slice(0, 7)).filter(Boolean));
    months.add(this.todayKey.slice(0, 7));
    this.anMonths = [...months].sort().reverse().map((key) => ({
      key,
      label: parseDateKey(key + '-01').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    }));

    const records = this.attendance.filter((a) =>
      subjectIds.has(a.subjectId) &&
      enrolled.get(a.subjectId)?.has(a.studentUid) &&
      a.date <= this.todayKey &&
      (!this.anFrom || a.date >= this.anFrom) &&
      (!this.anTo || a.date <= this.anTo)
    );

    const studentUids = new Set(subjects.flatMap((s) => s.studentUids));
    this.anTotalStudents = studentUids.size;

    const all = computeStats(records.map((r) => r.status));
    this.anCounts = { Present: all.present, Late: all.late, Absent: all.absent, Excused: all.excused };
    this.anRate = all.rate;

    // ---- trend: per class date, or per month when the period is long ----
    const dates = Array.from(new Set(records.map((r) => r.date))).sort();
    this.anTrendByMonth = dates.length > 24;
    const groupKey = (date: string) => (this.anTrendByMonth ? date.slice(0, 7) : date);
    const groups = new Map<string, AttendanceStatus[]>();
    for (const r of records) {
      const k = groupKey(r.date);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r.status);
    }
    this.anTrend = [...groups.keys()].sort().map((k) => {
      const st = computeStats(groups.get(k)!);
      const d = parseDateKey(this.anTrendByMonth ? k + '-01' : k);
      return {
        label: this.anTrendByMonth ? d.toLocaleDateString('en-US', { month: 'short' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        sublabel: this.anTrendByMonth ? String(d.getFullYear()) : WEEKDAY_NAMES[d.getDay()],
        present: st.present, late: st.late, absent: st.absent, excused: st.excused,
        total: st.total, rate: st.rate
      };
    });

    // ---- per-student rows + patterns ----
    this.anRows = [...studentUids]
      .map((uid) => this.students.get(uid))
      .filter((st): st is Student => !!st)
      .map((student) => {

        const mine = records.filter((r) => r.studentUid === student.uid);
        const stats = computeStats(mine.map((r) => r.status));

        // Longest run of consecutive absences within any one subject.
        let maxRun = 0;
        const bySubject = new Map<string, AttendanceDoc[]>();
        for (const r of mine) {
          if (!bySubject.has(r.subjectId)) bySubject.set(r.subjectId, []);
          bySubject.get(r.subjectId)!.push(r);
        }
        let worstSubjectId = '';
        let worstScore = -1;
        bySubject.forEach((list, subjectId) => {
          let run = 0;
          for (const r of [...list].sort((a, b) => a.date.localeCompare(b.date))) {
            run = r.status === 'Absent' ? run + 1 : 0;
            maxRun = Math.max(maxRun, run);
          }
          const score = list.filter((r) => r.status === 'Absent' || r.status === 'Late').length;
          if (score > worstScore) { worstScore = score; worstSubjectId = subjectId; }
        });

        const flags: string[] = [];
        if (stats.absent >= REPEATED_ABSENCES) flags.push(`${stats.absent} absences`);
        if (maxRun >= CONSECUTIVE_ABSENCES) flags.push(`${maxRun} absences in a row`);
        if (stats.late >= REPEATED_LATES) flags.push(`${stats.late} times late`);

        return {
          student,
          stats,
          maxConsecutiveAbsences: maxRun,
          flags,
          worstSubjectId: worstSubjectId || subjects.find((s) => s.studentUids.includes(student.uid))?.id || ''
        };

      });

    this.anPatterns = this.anRows
      .filter((r) => r.flags.length)
      .sort((a, b) => b.flags.length - a.flags.length || (b.stats.absent + b.stats.late) - (a.stats.absent + a.stats.late));

    // Keep an open details view in step with live changes.
    if (this.detailRow) {
      const fresh = this.anRows.find((r) => r.student.uid === this.detailRow!.student.uid);
      if (fresh) this.openDetails(fresh);
    }

  }

  get anFilteredRows(): AnalyticsRow[] {
    const q = this.anSearch.trim().toLowerCase();
    const rows = this.anRows.filter((r) =>
      !q || r.student.fullName.toLowerCase().includes(q) || r.student.studentId.includes(q)
    );
    const by = this.anSort;
    return rows.sort((a, b) =>
      by === 'name' ? a.student.fullName.localeCompare(b.student.fullName)
      : by === 'absences' ? b.stats.absent - a.stats.absent || a.student.fullName.localeCompare(b.student.fullName)
      : by === 'lates' ? b.stats.late - a.stats.late || a.student.fullName.localeCompare(b.student.fullName)
      : this.rowRate(a) - this.rowRate(b) || a.student.fullName.localeCompare(b.student.fullName)
    );
  }

  // Students with no records in the period sort last rather than as 100%.
  rowRate(r: AnalyticsRow): number {
    return r.stats.total ? r.stats.rate : 101;
  }

  get anTrendMax(): number {
    return Math.max(1, ...this.anTrend.map((b) => b.total));
  }

  barHeight(count: number): number {
    return (count / this.anTrendMax) * this.chartHeight;
  }

  get anPeriodLabel(): string {
    if (this.anMonth !== 'All' && this.anMonth !== 'custom') {
      return this.anMonths.find((m) => m.key === this.anMonth)?.label ?? '';
    }
    if (this.anFrom || this.anTo) {
      return `${this.anFrom ? this.formatDate(this.anFrom) : 'Start'} – ${this.anTo ? this.formatDate(this.anTo) : 'Today'}`;
    }
    return 'Whole term';
  }

  onAnMonthChange(): void {
    if (this.anMonth === 'All') {
      this.anFrom = '';
      this.anTo = '';
    } else if (this.anMonth !== 'custom') {
      const start = parseDateKey(this.anMonth + '-01');
      const end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
      this.anFrom = dateKey(start);
      this.anTo = dateKey(end);
    }
    this.buildAnalytics();
  }

  onAnRangeChange(): void {
    this.anMonth = this.anFrom || this.anTo ? 'custom' : 'All';
    this.buildAnalytics();
  }

  get anRangeError(): string {
    return this.anFrom && this.anTo && this.anFrom > this.anTo ? 'The start date is after the end date.' : '';
  }

  resetAnFilters(): void {
    this.anSubject = 'All';
    this.anMonth = 'All';
    this.anFrom = '';
    this.anTo = '';
    this.anSearch = '';
    this.buildAnalytics();
  }

  // ---------- details ----------

  // Complete history for the student across this teacher's subjects (ignores
  // the period filter), plus a month-by-month breakdown.
  openDetails(row: AnalyticsRow): void {

    const mine = this.attendance
      .filter((a) => a.studentUid === row.student.uid && a.date <= this.todayKey &&
        (this.anSubject === 'All' || a.subjectId === this.anSubject) &&
        this.subjectById(a.subjectId)?.studentUids.includes(a.studentUid))
      .sort((a, b) => b.date.localeCompare(a.date) || a.subjectCode.localeCompare(b.subjectCode));

    this.detailHistory = mine.map((a) => ({
      date: a.date,
      subjectCode: a.subjectCode || this.subjectById(a.subjectId)?.code || '',
      status: a.status,
      detail: a.status === 'Late' && a.arrivalTime
        ? `Arrived ${formatTime(a.arrivalTime)}`
        : a.status === 'Excused' ? reasonText(a) : ''
    }));

    const byMonth = new Map<string, AttendanceStatus[]>();
    for (const a of mine) {
      const k = a.date.slice(0, 7);
      if (!byMonth.has(k)) byMonth.set(k, []);
      byMonth.get(k)!.push(a.status);
    }
    this.detailMonths = [...byMonth.keys()].sort().map((k) => ({
      label: parseDateKey(k + '-01').toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
      stats: computeStats(byMonth.get(k)!)
    }));

    this.detailRow = row;

  }

  closeDetails(): void {
    this.detailRow = null;
  }

  // ---------- notify ----------

  private reminderId(subjectId: string, studentUid: string): string {
    // One reminder per student, subject and day — re-sending updates it instead of duplicating.
    return `reminder_${subjectId}_${studentUid}_${this.todayKey}`;
  }

  reminded(row: AnalyticsRow): boolean {
    return this.remindedToday.has(this.reminderId(row.worstSubjectId, row.student.uid));
  }

  studentSubjects(row: AnalyticsRow): SubjectDoc[] {
    return this.subjects.filter((s) => s.studentUids.includes(row.student.uid));
  }

  openNotify(row: AnalyticsRow): void {
    this.notifyRow = row;
    this.notifySubjectId = row.worstSubjectId || this.studentSubjects(row)[0]?.id || '';
    this.notifyMessage = this.defaultReminder(row, this.notifySubjectId);
    this.notifySubmitted = false;
    this.notifySending = false;
  }

  onNotifySubjectChange(): void {
    if (this.notifyRow) this.notifyMessage = this.defaultReminder(this.notifyRow, this.notifySubjectId);
  }

  private defaultReminder(row: AnalyticsRow, subjectId: string): string {
    const subject = this.subjectById(subjectId);
    const list = this.attendance.filter((a) => a.studentUid === row.student.uid && a.subjectId === subjectId && a.date <= this.todayKey);
    const st = computeStats(list.map((a) => a.status));
    const parts: string[] = [];
    if (st.absent) parts.push(`${st.absent} absence${st.absent === 1 ? '' : 's'}`);
    if (st.late) parts.push(`${st.late} late arrival${st.late === 1 ? '' : 's'}`);
    const summary = parts.length ? `You currently have ${parts.join(' and ')} in ${subject?.code ?? 'this subject'}` : `This is a reminder about your attendance in ${subject?.code ?? 'this subject'}`;
    const limit = ` The absence limit is ${this.policy.absenceLimit}.`;
    return `${summary} (attendance rate ${st.total ? st.rate : 100}%).${limit} Please attend classes on time and talk to me if you need help. — ${this.teacherName}`;
  }

  closeNotify(): void {
    if (!this.notifySending) this.notifyRow = null;
  }

  get notifyError(): string {
    if (!this.notifySubjectId) return 'Choose a subject.';
    if (this.notifyMessage.trim().length < 10) return 'Write a short message (at least 10 characters).';
    if (this.notifyMessage.length > 500) return 'Keep the message under 500 characters.';
    return '';
  }

  // Uses the shared notifications collection (targetUid + read), the same way
  // admin assignment notices reach teachers; the student's bell shows it.
  async sendReminder(): Promise<void> {

    this.notifySubmitted = true;

    const row = this.notifyRow;
    const subject = this.subjectById(this.notifySubjectId);

    if (!row || !subject || this.notifySending || this.notifyError) return;

    if (!subject.studentUids.includes(row.student.uid)) {
      this.toast('This student is not enrolled in that subject.', 'error');
      return;
    }

    this.notifySending = true;

    const id = this.reminderId(subject.id, row.student.uid);

    try {

      await runInInjectionContext(this.injector, () =>
        setDoc(doc(this.firestore, 'notifications', id), {
          type: 'attendanceReminder',
          targetUid: row.student.uid,
          targetRole: 'student',
          subjectId: subject.id,
          subjectCode: subject.code,
          subjectName: subject.name,
          title: `Attendance reminder · ${subject.code}`,
          message: this.notifyMessage.trim(),
          read: false,
          createdAt: serverTimestamp(),
          createdBy: this.uid,
          teacherName: this.teacherName
        })
      );

      this.zone.run(() => {
        this.notifySending = false;
        this.remindedToday = new Set(this.remindedToday).add(id);
        if (row.worstSubjectId !== subject.id) {
          this.remindedToday.add(this.reminderId(row.worstSubjectId, row.student.uid));
        }
        this.notifyRow = null;
        this.toast(`Reminder sent to ${row.student.fullName}.`, 'success');
      });

    } catch (error) {
      console.error('SEND REMINDER ERROR:', error);
      this.zone.run(() => {
        this.notifySending = false;
        this.toast('Could not send the reminder. Please try again.', 'error');
      });
    }

  }

  // ================= NAVIGATION =================

  go(section: Section): void {
    if (this.section === 'attendance' && section !== 'attendance' && this.hasUnsavedChanges &&
        !confirm('You have unsaved attendance changes. Leave without saving?')) {
      return;
    }
    this.section = section;
    this.sidebarOpen = false;
    this.showProfileMenu = false;
  }

  async logout(): Promise<void> {
    try {
      await signOut(this.auth);
      this.zone.run(() => this.router.navigate(['/teacher-login']));
    } catch (error) {
      console.error('LOGOUT ERROR:', error);
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.proofView) this.closeProofView();
    else if (this.convertTarget) this.closeConvert();
    else if (this.notifyRow) this.closeNotify();
    else if (this.detailRow) this.closeDetails();
    else if (this.reasonRow) this.closeReasonForm();
    else if (this.reviewing) this.closeReview();
    else if (this.showNotifications) this.showNotifications = false;
    else {
      this.showProfileMenu = false;
      this.sidebarOpen = false;
    }
  }

  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.hasUnsavedChanges) event.preventDefault();
  }

  toast(message: string, type: 'success' | 'error'): void {
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (this.showToast = false), 3600);
  }

  formatDate(key: string): string {
    if (!key) return '';
    return parseDateKey(key).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }

}

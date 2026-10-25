import {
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

import { ChatDoc, ChatMessage } from '../../../shared/chat';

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
  toPolicy,
  checkLateness,
  LatenessCheck,
  timeRangeLabel as rangeLabel
} from '../../../shared/attendance';

type Section = 'overview' | 'attendance' | 'students' | 'reports' | 'analytics' | 'alerts' | 'chat';

// ---------- attendance alerts ----------
interface LateAlert {
  id: string;                 // attendanceConversions doc ID (deterministic)
  student: Student;
  subject: SubjectDoc;
  records: AttendanceDoc[];   // the consecutive Late records, oldest first
}

interface RiskAlert {
  student: Student;
  subject: SubjectDoc;
  absences: number;
  rate: number;
  remaining: number;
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

interface RosterRow {
  student: Student;
  saved: AttendanceStatus | null;
  status: AttendanceStatus | null;
  // Late (times) / Excused (reason) details as stored, and as currently edited.
  savedReason: AttendanceReason;
  reason: AttendanceReason;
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
const TEACHER_NOTIFICATION_TYPES = ['teacherAssignment', 'scheduleChange', 'studentReport', 'reportFollowUp', 'lateStreak', 'absenceRisk', 'chatEscalated', 'chatMessage', 'reportResolved', 'studentDropped'];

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

  section: Section = 'overview';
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

        rows.push({ student, subject, stats, level: alertLevel(stats.absent, this.policy.absenceLimit) });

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
          reason: edited ? edited.reason : { ...savedReason }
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

    this.closeReasonForm();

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

    // Last check before anything is written: no Late below the policy threshold.
    const badLate = rows.find((r) => r.status === 'Late' && !this.checkLate(savedDate, r.reason.scheduledStart, r.reason.arrivalTime).ok);
    if (badLate) {
      this.saving = false;
      this.toast(`${badLate.student.fullName} cannot be saved as Late — ${this.checkLate(savedDate, badLate.reason.scheduledStart, badLate.reason.arrivalTime).error}`, 'error');
      this.openReasonForm(badLate, 'Late');
      return;
    }

    try {

      await runInInjectionContext(this.injector, async () => {

        const batch = writeBatch(this.firestore);

        for (const r of rows) {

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

      this.zone.run(() => {
        this.saving = false;
        for (const r of rows) {
          r.saved = r.status;
          r.savedReason = { ...r.reason };
        }
        const extra = unmarked ? ` ${unmarked} student${unmarked > 1 ? 's' : ''} still unmarked.` : '';
        this.notifyStudentsOfAttendance(subject, savedDate, rows.map((r) => ({ uid: r.student.uid, status: r.status! })));
        this.justCompletedSession = !unmarked && !!this.currentSession;
        this.toast(this.justCompletedSession
          ? `Session complete — attendance saved for all ${this.roster.length} students in ${subject.code}.`
          : `Saved attendance for ${rows.length} student${rows.length > 1 ? 's' : ''} in ${subject.code}.${extra}`, 'success');
      });

    } catch (error) {
      console.error('SAVE ATTENDANCE ERROR:', error);
      this.zone.run(() => {
        this.saving = false;
        this.toast('Failed to save attendance. Please try again.', 'error');
      });
    }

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
    if (!chat || this.chatSending || chat.handledBy === 'admin') return;

    this.chatSending = true;

    try {
      await this.chatService.post(chat.id, this.uid, [{ sender: 'teacher', senderName: this.teacherName, text }], {
        unreadStudent: this.chatService.unreadIncrement()
      });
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

  openNotification(n: TeacherNotification): void {
    if ((n.type === 'chatEscalated' || n.type === 'chatMessage') && n.chatId) {
      this.showNotifications = false;
      this.go('chat');
      this.openChat(n.chatId);
      return;
    }
    if (n.type === 'absenceRisk') {
      this.viewStudentAttendance(n.studentUid, n.subjectId);
      return;
    }
    if (n.type === 'studentDropped') {
      // The student is no longer on the roster; show the subject's current students.
      this.showNotifications = false;
      this.go('students');
      this.studentSubjectFilter = this.subjectById(n.subjectId) ? n.subjectId : 'All';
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
        const level = riskLevel(stats.absent, this.policy);
        if (level !== 'none') {
          risks.push({
            student, subject,
            absences: stats.absent,
            rate: stats.rate,
            remaining: Math.max(this.policy.absenceLimit - stats.absent, 0),
            level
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

    for (const r of this.riskAlerts) {
      const id = `risk_${r.subject.id}_${r.student.uid}_${r.level}`;
      if (existing.has(id) || this.alertNoticesSent.has(id)) continue;
      writes.push({ id, data: {
        type: 'absenceRisk',
        title: `${r.level === 'high' ? 'High Risk' : 'Approaching Limit'} · ${r.subject.code}`,
        message: `${r.student.fullName} (${r.student.studentId}) has ${r.absences} absence${r.absences === 1 ? '' : 's'} in ${r.subject.code} — ${r.rate}% attendance, ${r.remaining} remaining of ${this.policy.absenceLimit} allowed.`,
        studentUid: r.student.uid,
        subjectId: r.subject.id,
        subjectCode: r.subject.code,
        level: r.level
      } });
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
    return level === 'high' ? 'High Risk' : 'Approaching Limit';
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
    if (this.convertTarget) this.closeConvert();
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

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

import { AuthService } from '../../../services/auth.service';

import { ChatService } from '../../../services/chat.service';

import { ChatWindow } from '../../chat/chat-window';

import {
  BOT_NAME,
  BotSubject,
  ChatDoc,
  chatHandler,
  ChatMessage,
  botGreeting,
  botRespond,
  canRequestTapIn,
  canSend,
  mentionsAdmin,
  pausedNote
} from '../../../shared/chat';

import {
  Auth,
  onAuthStateChanged,
  signOut
} from '@angular/fire/auth';

import {
  Firestore,
  collection,
  doc,
  addDoc,
  setDoc,
  onSnapshot,
  query,
  where,
  serverTimestamp,
  writeBatch,
  arrayUnion,
  increment,
  Timestamp
} from '@angular/fire/firestore';

import {
  AttendanceStatus,
  AttendanceStats,
  AlertLevel,
  REPORT_STATUSES,
  isOpenReport,
  computeStats as computeStatusStats,
  alertLevel,
  absenceStreak,
  streakAlertLevel,
  AbsenceStreak,
  dateKey,
  parseDateKey,
  startOfWeek,
  toAttendance,
  toSubject,
  reasonText,
  formatTime,
  AttendancePolicy,
  DEFAULT_POLICY,
  toPolicy
} from '../../../shared/attendance';



// A week-strip cell is either a recorded status, a day the subject doesn't
// meet, a past class the teacher hasn't recorded yet, or a future class.
type CellValue = AttendanceStatus | 'NoClass' | 'Unrecorded' | 'Upcoming';

// Built from the shared subjects/{id} record the teacher manages.
interface Subject {
  id: string;
  teacherUid: string;
  termStart: string;
  code: string;
  name: string;
  teacher: string;
  time: string;
  room: string;
  // 1 = Monday ... 5 = Friday
  days: number[];
  // Unexcused absences allowed for the whole term before the student can be dropped.
  maxAbsences: number;
  accent: string;
}

interface AttendanceRecord {
  key: string;
  date: Date;
  status: AttendanceStatus;
  // Set by the teacher for Late/Absent marks. Private teacher remarks are
  // stored elsewhere (attendanceNotes) and never reach the student.
  reason?: string;
  arrivalTime?: string;
  handbookRule?: string;
}

interface SchoolDay {
  key: string;
  date: Date;
  weekday: number;
}

interface SubjectCard {
  subject: Subject;
  week: CellValue[];
  stats: AttendanceStats;
  level: AlertLevel;
  // Absences in a row left before the automatic drop (Present/Late resets).
  absencesLeft: number;
  consecutive: number;
  reportCount: number;
}

interface AbsenceAlert {
  subject: Subject;
  absences: number;
  limit: number;
  level: Exclude<AlertLevel, 'ok'>;
  title: string;
  message: string;
  signature: string;
}

interface StudentTrendBar {
  label: string;
  sublabel: string;
  present: number;
  late: number;
  absent: number;
  excused: number;
  total: number;
  rate: number;
}

interface SubjectAnalytics {
  subject: Subject;
  // Selected period.
  stats: AttendanceStats;
  trend: StudentTrendBar[];
  trendMax: number;
  // Whole-term absence warning (same rule as the bell notifications).
  alert: AbsenceAlert | undefined;
}

interface AttendanceWarning {
  level: 'warning' | 'critical';
  title: string;
  message: string;
  subject: Subject;
}

interface MonthOption {
  key: string;
  label: string;
}

interface SubmittedReport {
  id: string;
  subjectCode: string;
  subjectName: string;
  classDate: string;
  problemType: string;
  status: string;
  teacherResponse: string;
  correctedStatus: string;
  respondedByName: string;
  // Full record for My Reports (same attendanceReports document).
  subjectId: string;
  teacherUid: string;
  teacher: string;
  recordedStatus: string;
  reason: string;
  attachmentName: string;
  attachmentType: string;
  attachmentData: string;
  createdAt: Date | null;
  respondedAt: Date | null;
  followUps: { at: Date | null; message: string }[];
  followUpCount: number;
  lastFollowUpAt: Date | null;
  responseHistory: { status: string; response: string; at: Date | null; byName: string }[];
}

interface FollowUpState {
  allowed: boolean;
  note: string;
}



// Shown until the student's users/{uid} record loads, and for profile
// fields that record doesn't have yet.
const DEFAULT_STUDENT = {
  fullName: 'Student',
  studentId: '',
  // users/{uid}.photoURL — an uploaded image (data:/http URL) or an emoji avatar,
  // set on the Profile page. Empty means show the initial.
  photoURL: '',
  program: 'BS Information Technology',
  yearSection: '2nd Year · Section B',
  semester: '1st Semester, A.Y. 2026–2027'
};

// Week strip history when no subject has a term start yet.
const FALLBACK_WEEKS = 8;

const PROBLEM_TYPES = [
  'Marked absent but I was present',
  'Marked late but I was on time',
  'Absence should be excused (medical / emergency)',
  'Attendance not recorded',
  'Marked present or excused incorrectly',
  'Other concern'
];

const MAX_ATTACHMENT_BYTES = 700 * 1024;

const SEEN_ALERTS_KEY = 'attendanceAlertsSeen';

// The absence limit and warning threshold come from the administrator's
// settings/attendancePolicy (default: 3 allowed, warning from 2).

function monthKey(date: Date): string {
  return dateKey(date).slice(0, 7);
}

function computeStats(records: AttendanceRecord[]): AttendanceStats {
  return computeStatusStats(records.map((r) => r.status));
}



@Component({
  standalone: true,
  imports: [CommonModule, FormsModule, ChatWindow],
  templateUrl: './resident-dashboard.html',
  styleUrls: ['./resident-dashboard.css']
})

export class ResidentDashboard
implements OnInit, OnDestroy {

  private injector =
    inject(EnvironmentInjector);

  private zone =
    inject(NgZone);

  private router =
    inject(Router);

  private auth =
    inject(Auth);

  private authService =
    inject(AuthService);

  private firestore =
    inject(Firestore);

  private unsubscribeAuth: (() => void) | null = null;

  private unsubscribeReports: (() => void) | null = null;

  private unsubscribeProfile: (() => void) | null = null;

  private unsubscribeSubjects: (() => void) | null = null;

  private unsubscribeAttendance: (() => void) | null = null;

  // This student's records from the shared attendance collection.
  private attendanceDocs: {
    subjectId: string;
    date: string;
    status: AttendanceStatus;
    reason: string;
    arrivalTime: string;
    handbookRule: string;
  }[] = [];

  private attendanceLoaded = false;

  loading = true;



  student = { ...DEFAULT_STUDENT };

  uid = '';

  subjects: Subject[] = [];

  // Every recorded class meeting this term, per subject code, oldest first.
  // All cards, summaries, alerts and the report form read from this.
  records: Record<string, AttendanceRecord[]> = {};

  termStats: AttendanceStats = computeStats([]);

  // Mondays of every week that has data, oldest first.
  weeks: Date[] = [];

  weekIndex = 0;

  days: SchoolDay[] = [];

  cards: SubjectCard[] = [];

  selectedSubjectCode = 'All';

  todayKey = dateKey(new Date());

  today = new Date();



  showProfileMenu = false;

  showNotifications = false;

  alerts: AbsenceAlert[] = [];

  policy: AttendancePolicy = { ...DEFAULT_POLICY };

  private unsubscribePolicy: (() => void) | null = null;

  get absenceLimit(): number {
    return this.policy.absenceLimit;
  }

  private lastAlertSignatures = new Set<string>();

  private alertsReady = false;

  reportNotices: SubmittedReport[] = [];

  // ---------- My Attendance Analytics ----------
  view: 'subjects' | 'analytics' | 'reports' | 'chat' = 'subjects';

  // ---------- Chat Support ----------
  private chatService = inject(ChatService);
  chats: ChatDoc[] = [];
  chatsLoaded = false;
  activeChatId = '';
  chatMessages: ChatMessage[] = [];
  chatSending = false;
  private unsubscribeChats: (() => void) | null = null;
  private unsubscribeChatMessages: (() => void) | null = null;
  private unsubscribeChatBot: (() => void) | null = null;
  // Administrator's switch (settings/chatSupport); off = an administrator replies.
  chatBotEnabled = true;
  // Teacher replies (notifications of type 'chatReply').
  chatNotices: { id: string; chatId: string; title: string; message: string; read: boolean; createdAt: Date | null }[] = [];
  // Administrator removed this student from a subject (confirmed drop).
  enrollmentNotices: { id: string; subjectCode: string; subjectName: string; title: string; message: string; read: boolean; createdAt: Date | null }[] = [];
  enrollmentDetail: ResidentDashboard['enrollmentNotices'][number] | null = null;

  // ---------- My Reports ----------
  reportsLoaded = false;
  rpSearch = '';
  rpFrom = '';
  rpTo = '';
  rpMonth = 'All';
  rpYear = 'All';
  rpStatus = 'All';
  rpDetail: SubmittedReport | null = null;
  rpFollowUpTarget: SubmittedReport | null = null;
  rpFollowUpSending = false;
  rpFollowUpMessage = '';

  // Teacher responses saved as notifications (type 'reportResponse').
  responseNotices: { id: string; reportId: string; title: string; message: string; status: string; read: boolean; createdAt: Date | null }[] = [];
  readonly rpMonthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  readonly rpStatuses: string[] = REPORT_STATUSES;
  anMonth = 'All';
  anMonths: MonthOption[] = [];
  anYear = 'All';
  anYears: string[] = [];
  // Subject ID, or 'All' for the overall analytics.
  anSubject = 'All';
  readonly anMiniHeight = 64;
  anStats: AttendanceStats = computeStatusStats([]);
  anTrend: StudentTrendBar[] = [];
  anTrendByMonth = true;
  anSubjects: SubjectAnalytics[] = [];
  anWarnings: AttendanceWarning[] = [];
  readonly anChartHeight = 160;

  // Attendance reminders teachers send from Analytics (shared notifications collection).
  reminders: { id: string; title: string; message: string; read: boolean; createdAt: Date | null }[] = [];

  private remindersLoaded = false;

  private unsubscribeReminders: (() => void) | null = null;

  // "Attendance recorded" notices a teacher's save creates (shared notifications collection).
  attendanceNotices: {
    id: string;
    subjectId: string;
    subjectCode: string;
    subjectName: string;
    date: string;
    status: AttendanceStatus;
    message: string;
    read: boolean;
    createdAt: Date | null;
  }[] = [];

  // Attendance details popup opened from a notice.
  detailNotice: ResidentDashboard['attendanceNotices'][number] | null = null;

  unseenAlertCount = 0;



  summarySubject: Subject | null = null;

  summaryMonths: MonthOption[] = [];

  summaryMonthKey = '';

  summaryRecords: AttendanceRecord[] = [];

  summaryStats: AttendanceStats = computeStats([]);



  reportSubject: Subject | null = null;

  reportDates: AttendanceRecord[] = [];

  reportDate = '';

  reportType = '';

  reportReason = '';

  reportFileName = '';

  reportFileType = '';

  reportFileSize = 0;

  reportFileData = '';

  reportFileLoading = false;

  reportSubmitting = false;

  reportTouched = false;

  readonly problemTypes = PROBLEM_TYPES;

  readonly reasonMin = 15;

  readonly reasonMax = 500;

  submittedReports: SubmittedReport[] = [];



  showToast = false;

  toastMessage = '';

  toastType: 'success' | 'error' = 'success';

  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  readonly legend: { status: AttendanceStatus; symbol: string }[] = [
    { status: 'Present', symbol: 'P' },
    { status: 'Late', symbol: 'L' },
    { status: 'Absent', symbol: 'A' },
    { status: 'Excused', symbol: 'E' }
  ];



  ngOnInit(): void {

    // Wait for Firebase to restore the session so a page reload
    // doesn't bounce a signed-in student back to the login page.
    this.unsubscribeAuth = runInInjectionContext(this.injector, () =>
      onAuthStateChanged(this.auth, (user) => {

        if (!user) {
          // Firebase can report a transient null right after sign-in (for
          // example while the login page switches persistence). Only send the
          // student to the login page once auth has settled with no user.
          this.authService.waitForUser().then((settled) => {
            if (!settled) {
              this.zone.run(() => this.router.navigate(['/login']));
            }
          });
          return;
        }

        if (user.displayName && this.student.fullName === DEFAULT_STUDENT.fullName) {
          this.student.fullName = user.displayName;
        }

        if (this.uid !== user.uid) {
          this.uid = user.uid;
          this.loadProfile();
          this.loadSubjects();
          this.loadAttendance();
          this.loadSubmittedReports();
          this.loadReminders();
          this.loadPolicy();
          this.loadChats();
        }

      })
    );

    // Set by the login page after a first-login password change.
    if (history.state?.passwordUpdated) {
      this.toast('Password updated. Welcome!', 'success');
    }

    this.rebuild();

  }



  // ================= SHARED DATA =================
  // Reads the same Firestore records the teacher writes: users/{uid},
  // subjects this student is enrolled in, and their attendance.

  loadProfile(): void {

    this.unsubscribeProfile?.();

    this.unsubscribeProfile = runInInjectionContext(this.injector, () =>
      onSnapshot(doc(this.firestore, 'users', this.uid), (snap) => {
        if (!snap.exists()) return;
        const data: any = snap.data();
        if (data.mustChangePassword === true) {
          // Temporary password not replaced yet: back to login to set one.
          signOut(this.auth).finally(() => this.zone.run(() => this.router.navigate(['/login'])));
          return;
        }
        this.student = {
          fullName: data.fullName || DEFAULT_STUDENT.fullName,
          studentId: data.studentId || data.username || '',
          photoURL: data.photoURL || '',
          program: data.program || DEFAULT_STUDENT.program,
          yearSection: data.yearSection || DEFAULT_STUDENT.yearSection,
          semester: data.semester || DEFAULT_STUDENT.semester
        };
      }, (error) => console.error('STUDENT PROFILE ERROR:', error))
    );

  }

  loadSubjects(): void {

    this.unsubscribeSubjects?.();

    this.unsubscribeSubjects = runInInjectionContext(this.injector, () =>
      onSnapshot(
        query(collection(this.firestore, 'subjects'), where('studentUids', 'array-contains', this.uid)),
        (snapshot) => {
          // Only subjects the administrator has published show up for students.
          this.subjects = snapshot.docs
            .map((d) => toSubject(d.id, d.data()))
            .filter((s) => s.status === 'published')
            .map((s) => {
              return {
                id: s.id,
                teacherUid: s.teacherUid,
                termStart: s.termStart,
                code: s.code,
                name: s.name,
                teacher: s.teacherName || 'Teacher to be assigned',
                time: s.time,
                room: s.room,
                days: s.days,
                maxAbsences: s.maxAbsences,
                accent: s.accent
              };
            })
            .sort((a, b) => a.code.localeCompare(b.code));
          this.loading = false;
          this.rebuild();
        },
        (error) => {
          console.error('SUBJECTS ERROR:', error);
          this.loading = false;
          this.toast('Could not load your subjects.', 'error');
        }
      )
    );

  }

  loadAttendance(): void {

    this.unsubscribeAttendance?.();

    this.unsubscribeAttendance = runInInjectionContext(this.injector, () =>
      onSnapshot(
        query(collection(this.firestore, 'attendance'), where('studentUid', '==', this.uid)),
        (snapshot) => {

          // After the first load, tell the student when a teacher records or changes attendance.
          if (this.attendanceLoaded) {
            const changes = snapshot.docChanges().filter((c) => c.type !== 'removed');
            if (changes.length === 1) {
              const a = toAttendance(changes[0].doc.id, changes[0].doc.data());
              const day = parseDateKey(a.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
              const why = reasonText(a);
              this.toast(`${a.subjectCode} · ${day}: marked ${a.status}${why ? ` (${why})` : ''}`, 'success');
            } else if (changes.length > 1) {
              this.toast(`${changes.length} attendance records were updated.`, 'success');
            }
          }

          this.attendanceDocs = snapshot.docs.map((d) => {
            const a = toAttendance(d.id, d.data());
            return {
              subjectId: a.subjectId,
              date: a.date,
              status: a.status,
              reason: a.lateConversionId && a.status === 'Absent'
                ? 'Counted as 1 absence (consecutive lates, school policy)'
                : reasonText(a),
              arrivalTime: a.arrivalTime,
              handbookRule: a.handbookRule
            };
          });

          this.attendanceLoaded = true;

          this.rebuild();

        },
        (error) => {
          console.error('ATTENDANCE ERROR:', error);
          this.toast('Could not load your attendance.', 'error');
        }
      )
    );

  }

  // Recomputes weeks, records, cards and alerts from the latest data while
  // keeping the student on the week they were looking at.
  rebuild(): void {

    const wasOnLatest = this.weekIndex >= this.weeks.length - 1;
    const viewedWeek = this.weeks[this.weekIndex]?.getTime();

    this.buildWeeks();

    this.buildRecords();

    const keep = this.weeks.findIndex((w) => w.getTime() === viewedWeek);
    this.weekIndex = wasOnLatest || keep < 0 ? this.weeks.length - 1 : keep;

    this.loadWeek();

    this.buildAlerts();

    this.buildAnalytics();

    if (this.summarySubject) this.selectSummaryMonth(this.summaryMonthKey);

  }



  // ================= MY ATTENDANCE ANALYTICS =================
  // Built from this.records — only this student's recorded classes up to today
  // (future and unrecorded sessions are never counted) — and rebuilt on every
  // live attendance update.

  buildAnalytics(): void {

    if (this.anSubject !== 'All' && !this.subjects.some((s) => s.id === this.anSubject)) this.anSubject = 'All';

    // Overall = every enrolled subject; or just the selected one.
    const scope = this.anSubject === 'All' ? this.subjects : this.subjects.filter((s) => s.id === this.anSubject);
    const all = scope.flatMap((s) => this.records[s.code] ?? []);

    this.anYears = Array.from(new Set(all.map((r) => String(r.date.getFullYear())))).sort().reverse();
    if (this.anYear !== 'All' && !this.anYears.includes(this.anYear)) this.anYear = 'All';

    this.anMonths = Array.from(new Set(all.map((r) => monthKey(r.date))))
      .filter((key) => this.anYear === 'All' || key.startsWith(this.anYear))
      .sort().reverse().map((key) => ({
        key,
        label: parseDateKey(key + '-01').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
      }));

    if (this.anMonth !== 'All' && !this.anMonths.some((m) => m.key === this.anMonth)) this.anMonth = 'All';

    const inPeriod = (r: AttendanceRecord) => this.anMonth !== 'All'
      ? monthKey(r.date) === this.anMonth
      : this.anYear === 'All' || String(r.date.getFullYear()) === this.anYear;
    const records = all.filter(inPeriod);

    this.anStats = computeStats(records);

    // Trend: by month for the whole term or a year, by class date within one month.
    this.anTrendByMonth = this.anMonth === 'All';
    this.anTrend = this.trendBars(records, this.anTrendByMonth);

    // Every enrolled subject gets its own card, computed independently.
    this.anSubjects = scope.map((subject) => {
      const list = (this.records[subject.code] ?? []).filter(inPeriod);
      const trend = this.trendBars(list, this.anTrendByMonth);
      return {
        subject,
        stats: computeStats(list),
        trend,
        trendMax: Math.max(1, ...trend.map((b) => b.total)),
        alert: this.alerts.find((a) => a.subject.id === subject.id)
      };
    });

    // Warnings, worded for the student. The absence limit uses the whole term
    // (that's what the limit applies to); patterns use the selected period.
    const warnings: AttendanceWarning[] = [];

    for (const alert of this.alerts.filter((a) => scope.includes(a.subject))) {
      warnings.push({
        level: alert.level === 'warning' ? 'warning' : 'critical',
        title: `${alert.subject.code}: ${alert.title.toLowerCase().replace(/^./, (c) => c.toUpperCase())}`,
        message: `You have ${alert.absences} of ${alert.limit} allowed absences. ${alert.message}`,
        subject: alert.subject
      });
    }

    for (const { subject } of this.anSubjects) {

      const list = (this.records[subject.code] ?? []).filter(inPeriod);

      let run = 0, maxRun = 0;
      for (const r of list) {
        run = r.status === 'Absent' ? run + 1 : 0;
        maxRun = Math.max(maxRun, run);
      }
      if (maxRun >= 2) {
        warnings.push({
          level: 'warning',
          title: `${subject.code}: missed classes in a row`,
          message: `You missed ${maxRun} ${subject.code} classes in a row. If something is making it hard to attend, it may help to talk to ${subject.teacher}.`,
          subject
        });
      }

      const lates = list.filter((r) => r.status === 'Late').length;
      if (lates >= 3) {
        warnings.push({
          level: 'warning',
          title: `${subject.code}: frequent late arrivals`,
          message: `You've arrived late ${lates} times. Coming on time helps you catch the start of each lesson and any announcements.`,
          subject
        });
      }

    }

    this.anWarnings = warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'critical' ? -1 : 1));

  }

  setView(view: 'subjects' | 'analytics' | 'reports' | 'chat'): void {
    this.view = view;
    this.closeMenus();
  }

  // Stacked bars per month (or per class date), same counting as the totals.
  private trendBars(records: AttendanceRecord[], byMonth: boolean): StudentTrendBar[] {
    const groups = new Map<string, AttendanceRecord[]>();
    for (const r of records) {
      const k = byMonth ? monthKey(r.date) : r.key;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r);
    }
    return [...groups.keys()].sort().map((k) => {
      const st = computeStats(groups.get(k)!);
      const d = parseDateKey(byMonth ? k + '-01' : k);
      return {
        label: byMonth
          ? d.toLocaleDateString('en-US', { month: 'short' })
          : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        sublabel: byMonth ? String(d.getFullYear()) : d.toLocaleDateString('en-US', { weekday: 'short' }),
        present: st.present, late: st.late, absent: st.absent, excused: st.excused,
        total: st.total, rate: st.rate
      };
    });
  }

  onAnMonthChange(): void {
    this.buildAnalytics();
  }

  onAnYearChange(): void {
    this.anMonth = 'All';
    this.buildAnalytics();
  }

  selectAnSubject(id: string): void {
    this.anSubject = id;
    this.buildAnalytics();
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  get anSelectedSubject(): Subject | undefined {
    return this.subjects.find((s) => s.id === this.anSubject);
  }

  get anPeriodLabel(): string {
    if (this.anMonth !== 'All') return 'in ' + (this.anMonths.find((m) => m.key === this.anMonth)?.label ?? '');
    return this.anYear === 'All' ? 'this term' : 'in ' + this.anYear;
  }

  anMiniBar(count: number, max: number): number {
    return (count / max) * this.anMiniHeight;
  }

  anShare(count: number, total: number): number {
    return total ? (count / total) * 100 : 0;
  }

  get anTrendMax(): number {
    return Math.max(1, ...this.anTrend.map((b) => b.total));
  }

  anBarHeight(count: number): number {
    return (count / this.anTrendMax) * this.anChartHeight;
  }

  // Opens the existing Monthly Summary (class-by-class history), on the
  // filtered month when one is selected.
  openHistory(subject?: Subject): void {
    const target = subject ?? this.anSelectedSubject ?? this.subjects[0];
    if (!target) return;
    this.openSummary(target);
    if (this.anMonth !== 'All' && this.summaryMonths.some((m) => m.key === this.anMonth)) {
      this.selectSummaryMonth(this.anMonth);
    }
  }



  // Every week from the earliest term start up to the current week.
  buildWeeks(): void {

    const currentMonday = startOfWeek(this.today);

    const starts = this.subjects.map((s) => s.termStart).filter(Boolean).sort();

    let first = new Date(currentMonday);

    if (starts.length) {
      first = startOfWeek(parseDateKey(starts[0]));
    } else {
      first.setDate(first.getDate() - (FALLBACK_WEEKS - 1) * 7);
    }

    this.weeks = [];

    for (const monday = new Date(first); monday <= currentMonday; monday.setDate(monday.getDate() + 7)) {
      this.weeks.push(new Date(monday));
    }

    if (!this.weeks.length) this.weeks.push(currentMonday);

  }



  // Only classes the teacher has actually recorded count toward the stats.
  buildRecords(): void {

    this.records = {};

    const all: AttendanceRecord[] = [];

    for (const subject of this.subjects) {

      const list = this.attendanceDocs
        .filter((a) => a.subjectId === subject.id && a.date && a.date <= this.todayKey)
        .map((a) => ({
          key: a.date,
          date: parseDateKey(a.date),
          status: a.status,
          reason: a.reason,
          arrivalTime: a.arrivalTime,
          handbookRule: a.handbookRule
        }))
        .sort((x, y) => x.key.localeCompare(y.key));

      this.records[subject.code] = list;

      all.push(...list);

    }

    this.termStats = computeStats(all);

  }



  loadWeek(): void {

    const monday = this.weeks[this.weekIndex];

    this.days = [1, 2, 3, 4, 5].map((weekday) => {
      const date = new Date(monday);
      date.setDate(monday.getDate() + weekday - 1);
      return { key: dateKey(date), date, weekday };
    });

    this.buildCards();

  }



  // Consecutive-absence state of one subject (shared rule in shared/attendance.ts).
  private streakFor(subject: Subject): AbsenceStreak {
    return absenceStreak((this.records[subject.code] ?? []).map((r) => ({ date: r.key, status: r.status })), this.policy);
  }

  buildCards(): void {

    this.cards = this.subjects
      .filter((s) => this.selectedSubjectCode === 'All' || s.code === this.selectedSubjectCode)
      .map((subject) => {

        const records = this.records[subject.code];

        const byKey = new Map(records.map((r) => [r.key, r.status]));

        const week = this.days.map((day): CellValue => {
          const recorded = byKey.get(day.key);
          if (recorded) return recorded;
          if (!subject.days.includes(day.weekday)) return 'NoClass';
          if (day.key > this.todayKey) return 'Upcoming';
          if (subject.termStart && day.key < subject.termStart) return 'NoClass';
          return 'Unrecorded';
        });

        const stats = computeStats(records);
        const streak = this.streakFor(subject);

        return {
          subject,
          week,
          stats,
          level: streakAlertLevel(streak),
          absencesLeft: streak.level === 'drop' ? 0 : Math.max(this.policy.absenceLimit - streak.consecutive, 0),
          consecutive: streak.level === 'drop' ? Math.max(streak.consecutive, this.policy.absenceLimit) : streak.consecutive,
          reportCount: this.submittedReports.filter((r) => r.subjectCode === subject.code && r.status === 'Pending').length
        };

      });

  }



  // ================= NOTIFICATIONS =================

  buildAlerts(): void {

    this.alerts = [];

    // Counted per subject from this student's own records, as absences IN A ROW
    // (by class meeting): Present or Late resets the count; Excused is neutral.
    // Warning at policy.warningAt in a row; automatic drop at policy.absenceLimit.
    for (const subject of this.subjects) {

      const streak = this.streakFor(subject);

      if (streak.level === 'none') continue;

      const limit = this.policy.absenceLimit;
      const drop = streak.level === 'drop';

      this.alerts.push({
        subject,
        absences: drop ? Math.max(streak.consecutive, limit) : streak.consecutive,
        limit,
        level: drop ? 'exceeded' : 'warning',
        title: drop ? 'Dropped — absent ' + limit + ' classes in a row' : `${streak.consecutive} absences in a row`,
        message: drop
          ? `You were absent ${limit} classes in a row in ${subject.code} — ${subject.name}, so you are automatically marked Dropped. The administrator will finalize your removal from the subject. Please talk to your teacher. Total absences: ${streak.total}.`
          : `You have ${streak.consecutive} absences in a row in ${subject.code} — ${subject.name}. If you are absent in the next class, you will be dropped. Attending the next class resets the count. Total absences: ${streak.total}.`,
        // One notice per run of absences: the same run never notifies twice,
        // and a new run after attending again warns again.
        signature: `absence:${subject.id}:${drop ? streak.dropStart : streak.streakStart}:${streak.level}`
      });

    }

    const order = { exceeded: 0, critical: 1, warning: 2 };

    this.alerts.sort((a, b) => order[a.level] - order[b.level] || b.absences / b.limit - a.absences / a.limit);

    // Teacher responses to this student's reports.
    const noticed = new Set(this.responseNotices.map((n) => n.reportId));
    this.reportNotices = this.submittedReports
      .filter((r) => r.status !== 'Pending' && !noticed.has(r.id))
      .sort((a, b) => b.classDate.localeCompare(a.classDate));

    const seen = this.readSeenAlerts();

    this.popUpNewAbsenceWarnings(seen);

    this.unseenAlertCount =
      this.alerts.filter((a) => !seen.includes(a.signature)).length +
      this.reportNotices.filter((r) => !seen.includes(this.reportSignature(r))).length +
      this.reminders.filter((r) => !r.read).length +
      this.attendanceNotices.filter((n) => !n.read).length +
      this.responseNotices.filter((n) => !n.read).length +
      this.chatNotices.filter((n) => !n.read).length +
      this.enrollmentNotices.filter((n) => !n.read).length;

  }

  reportSignature(report: SubmittedReport): string {
    return `report:${report.id}:${report.status}:${report.teacherResponse.length}`;
  }

  // While the dashboard is open, a newly reached warning level also pops up as a toast.
  private popUpNewAbsenceWarnings(seen: string[]): void {

    const current = new Set(this.alerts.map((a) => a.signature));

    if (this.alertsReady) {
      const fresh = this.alerts.find((a) => !this.lastAlertSignatures.has(a.signature) && !seen.includes(a.signature));
      if (fresh) {
        this.toast(`${fresh.subject.code}: ${fresh.title} (${fresh.absences}/${fresh.limit} absences)`, 'error');
      }
    }

    this.lastAlertSignatures = current;

    // Start comparing only once both subjects and attendance have loaded.
    if (this.attendanceLoaded && !this.loading) this.alertsReady = true;

  }

  private readSeenAlerts(): string[] {
    try {
      return JSON.parse(localStorage.getItem(SEEN_ALERTS_KEY) || '[]');
    } catch {
      return [];
    }
  }

  private markAlertsSeen(): void {
    try {
      localStorage.setItem(SEEN_ALERTS_KEY, JSON.stringify([
        ...this.alerts.map((a) => a.signature),
        ...this.reportNotices.map((r) => this.reportSignature(r))
      ]));
    } catch {
      // Storage unavailable (private mode); the badge just won't stay cleared.
    }
    this.unseenAlertCount = 0;
  }

  toggleNotifications(): void {

    this.showNotifications = !this.showNotifications;

    this.showProfileMenu = false;

    if (this.showNotifications) {
      this.markAlertsSeen();
      this.markRemindersRead();
    }

  }

  loadPolicy(): void {
    this.unsubscribePolicy?.();
    this.unsubscribePolicy = runInInjectionContext(this.injector, () =>
      onSnapshot(doc(this.firestore, 'settings', 'attendancePolicy'), (snap) => {
        this.policy = toPolicy(snap.exists() ? snap.data() : null);
        this.rebuild();
      }, (error) => console.error('POLICY ERROR:', error))
    );
  }

  loadReminders(): void {

    this.unsubscribeReminders?.();

    this.unsubscribeReminders = runInInjectionContext(this.injector, () =>
      onSnapshot(
        query(collection(this.firestore, 'notifications'), where('targetUid', '==', this.uid)),
        (snapshot) => {
          const fresh = this.remindersLoaded
            ? snapshot.docChanges().filter((c) => c.type !== 'removed' && !(c.doc.data() as any).read &&
                ['attendanceReminder', 'attendanceRecorded', 'lateConversion', 'reportResponse', 'chatReply', 'enrollmentDropped', 'absenceWarning', 'absenceDrop'].includes((c.doc.data() as any).type))
            : [];
          this.attendanceNotices = snapshot.docs
            .filter((d) => (d.data() as any).type === 'attendanceRecorded')
            .map((d) => {
              const n: any = d.data();
              return {
                id: d.id,
                subjectId: n.subjectId || '',
                subjectCode: n.subjectCode || '',
                subjectName: n.subjectName || '',
                date: n.date || '',
                status: n.status,
                message: n.message || '',
                read: !!n.read,
                createdAt: n.createdAt?.toDate?.() ?? null
              };
            })
            .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0) || b.date.localeCompare(a.date));
          this.chatNotices = snapshot.docs
            .filter((d) => (d.data() as any).type === 'chatReply')
            .map((d) => {
              const n: any = d.data();
              return { id: d.id, chatId: n.chatId || '', title: n.title || 'New chat message', message: n.message || '', read: !!n.read, createdAt: n.createdAt?.toDate?.() ?? null };
            })
            .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
          this.enrollmentNotices = snapshot.docs
            .filter((d) => (d.data() as any).type === 'enrollmentDropped')
            .map((d) => {
              const n: any = d.data();
              return { id: d.id, subjectCode: n.subjectCode || '', subjectName: n.subjectName || '', title: n.title || 'Enrollment update', message: n.message || '', read: !!n.read, createdAt: n.createdAt?.toDate?.() ?? null };
            })
            .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
          this.responseNotices = snapshot.docs
            .filter((d) => (d.data() as any).type === 'reportResponse')
            .map((d) => {
              const n: any = d.data();
              return { id: d.id, reportId: n.reportId || '', title: n.title || 'Report update', message: n.message || '', status: n.status || '', read: !!n.read, createdAt: n.createdAt?.toDate?.() ?? null };
            })
            .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
          this.remindersLoaded = true;
          this.reminders = snapshot.docs
            .filter((d) => ['attendanceReminder', 'lateConversion', 'absenceWarning', 'absenceDrop'].includes((d.data() as any).type))
            .map((d) => {
              const n: any = d.data();
              return { id: d.id, title: n.title || 'Attendance reminder', message: n.message || '', read: !!n.read, createdAt: n.createdAt?.toDate?.() ?? null };
            })
            .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
          if (fresh.length) this.toast((fresh[0].doc.data() as any).message || (fresh[0].doc.data() as any).title || 'New notification', 'success');
          this.buildAlerts();
        },
        (error) => console.error('REMINDERS ERROR:', error)
      )
    );

  }

  // ---------- attendance notice → details → report ----------

  openAttendanceNotice(notice: ResidentDashboard['attendanceNotices'][number]): void {
    this.showNotifications = false;
    this.detailNotice = notice;
  }

  closeAttendanceNotice(): void {
    this.detailNotice = null;
  }

  openEnrollmentNotice(n: ResidentDashboard['enrollmentNotices'][number]): void {
    this.showNotifications = false;
    this.enrollmentDetail = n;
  }

  get detailSubject(): Subject | undefined {
    return this.subjects.find((s) => s.id === this.detailNotice?.subjectId);
  }

  // The student's own current record for that class (it may have been corrected since the notice).
  get detailRecord(): AttendanceRecord | undefined {
    const subject = this.detailSubject;
    if (!subject || !this.detailNotice) return undefined;
    return this.records[subject.code]?.find((r) => r.key === this.detailNotice!.date);
  }

  // Opens the existing report form with the subject, class date and a matching
  // problem type already filled in.
  reportProblemFromNotice(): void {

    const notice = this.detailNotice;
    const subject = this.detailSubject;

    if (!notice || !subject) {
      this.toast('This subject is no longer available to report on.', 'error');
      return;
    }

    this.detailNotice = null;
    this.openReport(subject);

    if (this.reportDates.some((r) => r.key === notice.date)) {
      this.reportDate = notice.date;
    }

    const status = this.detailRecord?.status ?? notice.status;
    this.reportType = status === 'Absent' ? 'Marked absent but I was present'
      : status === 'Late' ? 'Marked late but I was on time'
      : 'Other concern';

  }

  // Opening the bell marks reminders read in Firestore, like teacher notifications.
  private async markRemindersRead(): Promise<void> {
    const unread = [...this.reminders, ...this.attendanceNotices, ...this.responseNotices, ...this.chatNotices, ...this.enrollmentNotices].filter((r) => !r.read);
    if (!unread.length) return;
    unread.forEach((r) => (r.read = true));
    try {
      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        unread.forEach((r) => batch.update(doc(this.firestore, 'notifications', r.id), { read: true, readAt: serverTimestamp() }));
        await batch.commit();
      });
    } catch (error) {
      console.error('MARK REMINDERS READ ERROR:', error);
    }
  }

  openAlertSubject(alert: AbsenceAlert): void {
    this.showNotifications = false;
    this.openSummary(alert.subject);
  }

  absencePercent(absences: number, limit: number): number {
    return Math.min(Math.round((absences / limit) * 100), 100);
  }



  // ================= MONTHLY SUMMARY =================

  openSummary(subject: Subject): void {

    const records = this.records[subject.code];

    const seen = new Set<string>();

    this.summaryMonths = [];

    for (const r of records) {
      const key = monthKey(r.date);
      if (!seen.has(key)) {
        seen.add(key);
        this.summaryMonths.push({
          key,
          label: r.date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
        });
      }
    }

    this.summarySubject = subject;

    this.selectSummaryMonth(this.summaryMonths[this.summaryMonths.length - 1]?.key ?? '');

  }

  selectSummaryMonth(key: string): void {

    if (!this.summarySubject) return;

    this.summaryMonthKey = key;

    this.summaryRecords = this.records[this.summarySubject.code]
      .filter((r) => monthKey(r.date) === key);

    this.summaryStats = computeStats(this.summaryRecords);

  }

  get summaryMonthLabel(): string {
    return this.summaryMonths.find((m) => m.key === this.summaryMonthKey)?.label ?? '';
  }

  closeSummary(): void {
    this.summarySubject = null;
  }

  // An open (Pending / Under Review) report for this class, if any — one at a time.
  openReportFor(subject: Subject, date: string): SubmittedReport | undefined {
    return this.submittedReports.find((r) =>
      isOpenReport(r.status) && r.classDate === date && (r.subjectId === subject.id || r.subjectCode === subject.code));
  }

  // "Report an Attendance Error" on one record of the attendance history.
  reportRecord(subject: Subject, record: AttendanceRecord): void {
    const open = this.openReportFor(subject, record.key);
    if (open) {
      this.closeSummary();
      this.openReportById(open.id);
      return;
    }
    this.closeSummary();
    this.openReport(subject);
    this.reportDate = record.key;
    this.reportType = record.status === 'Absent' ? 'Marked absent but I was present'
      : record.status === 'Late' ? 'Marked late but I was on time'
      : 'Marked present or excused incorrectly';
  }



  // ================= REPORT FORM =================

  openReport(subject: Subject): void {

    this.resetReportForm();

    this.reportSubject = subject;

    // Most recent class first; only past meetings can be reported.
    this.reportDates = [...this.records[subject.code]].reverse();

  }

  closeReport(): void {
    if (this.reportSubmitting) return;
    this.reportSubject = null;
    this.resetReportForm();
  }

  resetReportForm(): void {
    this.reportDate = '';
    this.reportType = '';
    this.reportReason = '';
    this.clearAttachment();
    this.reportSubmitting = false;
    this.reportTouched = false;
  }

  get selectedReportRecord(): AttendanceRecord | undefined {
    return this.reportDates.find((r) => r.key === this.reportDate);
  }

  get reasonLength(): number {
    return this.reportReason.trim().length;
  }

  get reportErrors(): { date?: string; type?: string; reason?: string } {

    const errors: { date?: string; type?: string; reason?: string } = {};

    if (!this.reportDate) errors.date = 'Choose the class date.';

    if (!this.reportType) errors.type = 'Choose the type of problem.';

    if (this.reasonLength < this.reasonMin) {
      errors.reason = `Explain the reason in at least ${this.reasonMin} characters.`;
    } else if (this.reasonLength > this.reasonMax) {
      errors.reason = `Keep the reason under ${this.reasonMax} characters.`;
    }

    return errors;

  }

  onAttachmentSelected(event: Event): void {

    const input = event.target as HTMLInputElement;

    const file = input.files?.[0];

    if (!file) return;

    if (file.size > MAX_ATTACHMENT_BYTES) {
      input.value = '';
      this.toast(`File is too large. Maximum size is ${Math.round(MAX_ATTACHMENT_BYTES / 1024)} KB.`, 'error');
      return;
    }

    if (!file.type.startsWith('image/') && file.type !== 'application/pdf') {
      input.value = '';
      this.toast('Only images or PDF files can be attached.', 'error');
      return;
    }

    this.reportFileLoading = true;
    this.reportFileName = file.name;
    this.reportFileType = file.type;
    this.reportFileSize = file.size;

    const reader = new FileReader();

    reader.onload = () => {
      this.reportFileData = reader.result as string;
      this.reportFileLoading = false;
    };

    reader.onerror = () => {
      this.clearAttachment();
      this.toast('Could not read the file. Please try again.', 'error');
    };

    reader.readAsDataURL(file);

    input.value = '';

  }

  clearAttachment(): void {
    this.reportFileName = '';
    this.reportFileType = '';
    this.reportFileSize = 0;
    this.reportFileData = '';
    this.reportFileLoading = false;
  }

  async submitReport(): Promise<void> {

    this.reportTouched = true;

    if (this.reportSubmitting || !this.reportSubject) return;

    if (Object.keys(this.reportErrors).length) return;

    if (this.reportFileLoading) {
      this.toast('Please wait, the attachment is still loading.', 'error');
      return;
    }

    const subject = this.reportSubject;

    const record = this.selectedReportRecord;

    // No duplicates: one open request per class.
    const existing = this.openReportFor(subject, this.reportDate);
    if (existing) {
      this.toast(`You already have an open report (${existing.status}) for this class. Check My Reports for updates.`, 'error');
      return;
    }

    this.reportSubmitting = true;

    try {

      const reportRef = await runInInjectionContext(this.injector, async () => {
        return addDoc(collection(this.firestore, 'attendanceReports'), {
          uid: this.uid,
          studentName: this.student.fullName,
          studentId: this.student.studentId,
          subjectId: subject.id,
          subjectCode: subject.code,
          subjectName: subject.name,
          teacher: subject.teacher,
          teacherUid: subject.teacherUid,
          classDate: this.reportDate,
          recordedStatus: record?.status ?? '',
          problemType: this.reportType,
          reason: this.reportReason.trim(),
          attachmentName: this.reportFileName,
          attachmentType: this.reportFileType,
          attachmentData: this.reportFileData,
          status: 'Pending',
          createdAt: serverTimestamp()
        });
      });

      this.notifyTeacherOfReport(reportRef.id, subject, this.reportDate, this.reportType);

      this.reportSubmitting = false;

      this.reportSubject = null;

      this.resetReportForm();

      this.toast(`Report for ${subject.code} submitted. Your instructor will review it.`, 'success');

    } catch (error) {

      console.error('ATTENDANCE REPORT ERROR:', error);

      this.reportSubmitting = false;

      this.toast('Failed to submit the report. Please try again.', 'error');

    }

  }

  // ================= CHAT SUPPORT =================
  // Conversations live in chats/{id} (this student's only). The automated
  // assistant answers from this student's recorded attendance and the admin's
  // policy; "talk to my teacher" forwards the same conversation to the subject's
  // assigned teacher. Chat never edits attendance.

  loadChats(): void {
    this.unsubscribeChatBot?.();
    this.unsubscribeChatBot = this.chatService.watchBotEnabled((enabled) => (this.chatBotEnabled = enabled));
    this.unsubscribeChats?.();
    this.unsubscribeChats = this.chatService.watchStudentChats(this.uid, (chats) => {
      this.chats = chats;
      this.chatsLoaded = true;
    }, () => {
      this.chatsLoaded = true;
      this.toast('Could not load your chats.', 'error');
    });
  }

  get activeChat(): ChatDoc | undefined {
    return this.chats.find((c) => c.id === this.activeChatId);
  }

  get chatUnread(): number {
    return this.chats.reduce((sum, c) => sum + c.unreadStudent, 0);
  }

  openChat(chatId: string): void {
    if (this.activeChatId !== chatId) {
      this.unsubscribeChatMessages?.();
      this.chatMessages = [];
      this.activeChatId = chatId;
      this.unsubscribeChatMessages = this.chatService.watchMessages(chatId, (messages) => {
        this.chatMessages = messages;
        // Reading the open conversation clears its unread count.
        const chat = this.activeChat;
        if (chat?.unreadStudent && this.view === 'chat') this.chatService.markRead(chat.id, 'unreadStudent').catch(() => {});
      });
    }
    const chat = this.activeChat;
    if (chat?.unreadStudent) this.chatService.markRead(chat.id, 'unreadStudent').catch(() => {});
  }

  openChatFromNotice(chatId: string): void {
    this.showNotifications = false;
    this.setView('chat');
    this.openChat(chatId);
  }

  private botSubjects(): BotSubject[] {
    return this.subjects.map((s) => ({ id: s.id, code: s.code, name: s.name, teacherUid: s.teacherUid, teacherName: s.teacherUid ? s.teacher : '' }));
  }

  chatHandlerOf(chat: ChatDoc) {
    return chatHandler(chat, this.chatBotEnabled);
  }

  async newChat(): Promise<void> {
    if (this.chatSending) return;
    this.chatSending = true;
    try {
      const greeting = this.chatBotEnabled ? botGreeting(this.firstName === 'Student' ? '' : this.firstName, this.botSubjects()) : null;
      const id = await this.chatService.createChat(
        { uid: this.uid, name: this.student.fullName, studentId: this.student.studentId },
        greeting, BOT_NAME
      );
      this.zone.run(() => {
        this.chatSending = false;
        this.openChat(id);
      });
    } catch (error) {
      console.error('NEW CHAT ERROR:', error);
      this.zone.run(() => {
        this.chatSending = false;
        this.toast('Could not start a chat. Please try again.', 'error');
      });
    }
  }

  async sendChat(text: string): Promise<void> {

    const chat = this.activeChat;
    if (!chat || this.chatSending) return;

    // Paused by a waiting Tap-In, or muted by the administrator.
    if (!canSend(chat, 'student')) {
      this.toast(pausedNote(chat, 'student') || 'Messaging is paused in this conversation right now.', 'error');
      return;
    }

    this.chatSending = true;

    const mine = { sender: 'student' as const, senderName: this.student.fullName, text };

    // "@Admin" alerts the administrators; the conversation carries on as normal.
    const mention = mentionsAdmin(text);
    const mentionUpdate = mention ? this.chatService.mentionUpdate() : {};

    try {

      const handler = chatHandler(chat, this.chatBotEnabled);

      if (handler === 'admin') {
        // An administrator answers (takeover, Tap-In intervention or assistant switched off).
        // During a Tap-In intervention the teacher is in the conversation too.
        await this.chatService.post(chat.id, this.uid, [mine], {
          ...mentionUpdate,
          unreadAdmin: this.chatService.unreadIncrement(),
          ...(chat.tapIn === 'active' && chat.teacherUid ? { unreadTeacher: this.chatService.unreadIncrement() } : {})
        });
        if (!chat.unreadAdmin) {
          this.chatService.logForAdmin(this.uid, this.student.fullName, chat.id,
            `Chat Support: ${this.student.fullName} (${this.student.studentId}) is waiting for an administrator reply.`);
        }
      } else if (handler === 'teacher') {
        // With a teacher: deliver the message and ping the teacher.
        await this.chatService.post(chat.id, this.uid, [mine], { ...mentionUpdate, unreadTeacher: this.chatService.unreadIncrement() });
        this.chatService.notify(`chat_${chat.id}_teacher`, {
          type: 'chatMessage', targetUid: chat.teacherUid, targetRole: 'teacher', chatId: chat.id, subjectId: chat.subjectId,
          title: `Chat Support · new message (${chat.subjectCode})`,
          message: `${this.student.fullName} (${this.student.studentId}): "${text.slice(0, 140)}"`,
          createdBy: this.uid
        });
      } else {
        // Automated assistant replies in the same write.
        const subjectRecords = chat.subjectCode ? (this.records[chat.subjectCode] ?? []) : [];
        const reply = botRespond(text, {
          chat,
          studentFirstName: this.firstName,
          subjects: this.botSubjects(),
          policy: this.policy,
          stats: chat.subjectId ? computeStats(subjectRecords) : null,
          consecutive: chat.subjectId ? absenceStreak(subjectRecords.map((r) => ({ date: r.key, status: r.status })), this.policy).consecutive : 0,
          recentLates: subjectRecords.filter((r) => r.status === 'Late').slice(-3)
            .map((r) => ({ date: r.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), arrivalTime: r.arrivalTime ?? '' }))
        });

        const update: Record<string, any> = { ...mentionUpdate };
        if (reply.subject) {
          Object.assign(update, { subjectId: reply.subject.id, subjectCode: reply.subject.code, subjectName: reply.subject.name });
        }
        if (reply.clearSubject) {
          Object.assign(update, { subjectId: '', subjectCode: '', subjectName: '' });
        }
        if (reply.escalate) {
          const subject = this.subjects.find((s) => s.id === chat.subjectId);
          Object.assign(update, {
            status: 'escalated',
            teacherUid: subject?.teacherUid ?? '',
            teacherName: subject?.teacher ?? '',
            escalatedAt: serverTimestamp(),
            unreadTeacher: this.chatService.unreadIncrement()
          });
        }

        await this.chatService.post(chat.id, this.uid, [mine, { sender: 'bot', senderName: BOT_NAME, text: reply.text, chips: reply.chips }], update);

        if (reply.escalate && update['teacherUid']) {
          this.chatService.notify(`chat_${chat.id}_teacher`, {
            type: 'chatEscalated', targetUid: update['teacherUid'], targetRole: 'teacher', chatId: chat.id, subjectId: chat.subjectId,
            title: `Chat Support · forwarded to you (${chat.subjectCode})`,
            message: `${this.student.fullName} (${this.student.studentId}) needs help with ${chat.subjectCode} — ${chat.subjectName}. Open Chat Support to reply.`,
            createdBy: this.uid
          });
          this.chatService.logForAdmin(this.uid, this.student.fullName, chat.id,
            `Chat Support escalated: ${this.student.fullName} (${this.student.studentId}) → ${update['teacherName']} for ${chat.subjectCode}.`);
        }
      }

      if (mention) {
        this.chatService.logForAdmin(this.uid, this.student.fullName, chat.id,
          `@Admin mentioned by ${this.student.fullName} (${this.student.studentId}) in Chat Support${chat.subjectCode ? ' (' + chat.subjectCode + ')' : ''}: "${text.slice(0, 140)}"`);
      }

      this.zone.run(() => (this.chatSending = false));

    } catch (error) {
      console.error('CHAT SEND ERROR:', error);
      this.zone.run(() => {
        this.chatSending = false;
        this.toast('Message not sent. Please try again.', 'error');
      });
    }

  }

  chatCanSend(chat: ChatDoc): boolean {
    return canSend(chat, 'student');
  }

  chatPausedNote(chat: ChatDoc): string {
    return pausedNote(chat, 'student');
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
      await this.chatService.requestTapIn(chat, 'student', this.uid, this.student.fullName, reason);
      this.chatService.notify(`chat_${chat.id}_teacher`, {
        type: 'chatMessage', targetUid: chat.teacherUid, targetRole: 'teacher', chatId: chat.id, subjectId: chat.subjectId,
        title: `Chat Support · Tap-In requested (${chat.subjectCode})`,
        message: `${this.student.fullName} asked an administrator to step in. Messaging is paused until an administrator joins.`,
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

  // ================= MY REPORTS =================
  // Lists this student's own attendanceReports (the live query above filters by
  // uid). Statuses are the existing ones: Pending, Approved, Rejected.

  reportTitle(r: SubmittedReport): string {
    const date = r.classDate ? parseDateKey(r.classDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'unknown date';
    return `${r.subjectCode || 'Subject'} attendance · ${date}`;
  }

  get rpYears(): string[] {
    return Array.from(new Set(this.submittedReports.map((r) => r.createdAt?.getFullYear()).filter(Boolean).map(String))).sort().reverse();
  }

  get rpRangeError(): string {
    return this.rpFrom && this.rpTo && this.rpFrom > this.rpTo ? 'Start date is after the end date.' : '';
  }

  get rpFiltersActive(): boolean {
    return !!(this.rpSearch || this.rpFrom || this.rpTo || this.rpMonth !== 'All' || this.rpYear !== 'All' || this.rpStatus !== 'All');
  }

  // Search + date range + month/year + status, all combined, newest first.
  get rpFiltered(): SubmittedReport[] {
    const q = this.rpSearch.trim().toLowerCase();
    return this.submittedReports
      .filter((r) => {
        const submitted = r.createdAt ? dateKey(r.createdAt) : '';
        if (q && ![this.reportTitle(r), r.problemType, r.subjectCode, r.subjectName, r.id].some((v) => v.toLowerCase().includes(q))) return false;
        if (this.rpFrom && (!submitted || submitted < this.rpFrom)) return false;
        if (this.rpTo && (!submitted || submitted > this.rpTo)) return false;
        if (this.rpMonth !== 'All' && (!r.createdAt || r.createdAt.getMonth() !== Number(this.rpMonth))) return false;
        if (this.rpYear !== 'All' && (!r.createdAt || String(r.createdAt.getFullYear()) !== this.rpYear)) return false;
        if (this.rpStatus !== 'All' && r.status !== this.rpStatus) return false;
        return true;
      })
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  }

  rpCount(status: string): number {
    return this.submittedReports.filter((r) => r.status === status).length;
  }

  clearReportFilters(): void {
    this.rpSearch = '';
    this.rpFrom = '';
    this.rpTo = '';
    this.rpMonth = 'All';
    this.rpYear = 'All';
    this.rpStatus = 'All';
  }

  openReportDetail(r: SubmittedReport): void {
    this.rpDetail = r;
  }

  // From a bell notice: open My Reports on that exact report.
  openReportById(reportId: string): void {
    this.showNotifications = false;
    this.setView('reports');
    const r = this.submittedReports.find((x) => x.id === reportId);
    if (r) this.rpDetail = r;
    else this.toast('That report could not be found.', 'error');
  }

  closeReportDetail(): void {
    this.rpDetail = null;
  }

  // Submission, follow-ups and teacher responses in time order.
  reportTimeline(r: SubmittedReport): { at: Date | null; label: string; detail: string; kind: string }[] {
    const items: { at: Date | null; label: string; detail: string; kind: string }[] = [
      { at: r.createdAt, label: 'Submitted', detail: r.problemType, kind: 'submitted' }
    ];
    r.followUps.forEach((f, i) => items.push({ at: f.at, label: `Follow-up #${i + 1} sent`, detail: f.message || 'Your teacher was reminded.', kind: 'followup' }));
    if (r.responseHistory.length) {
      r.responseHistory.forEach((h) => items.push({ at: h.at, label: `${h.status} by ${h.byName || 'teacher'}`, detail: h.response, kind: h.status.toLowerCase() }));
    } else if (r.respondedAt || r.status !== 'Pending') {
      items.push({ at: r.respondedAt, label: `${r.status}${r.respondedByName ? ' by ' + r.respondedByName : ''}`, detail: r.teacherResponse, kind: r.status.toLowerCase() });
    }
    return items.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  }

  // Follow-up rules: only Pending reports with an assigned teacher, once the report
  // is old enough, and then only after the cooldown since the last follow-up.
  // The teacher responsible for the report's subject right now (from the admin's
  // assignment on the subject), falling back to the one saved on the report.
  reportTeacher(r: SubmittedReport): { uid: string; name: string; subjectId: string } {
    const subject = this.subjects.find((s) => (r.subjectId && s.id === r.subjectId) || s.code === r.subjectCode);
    return {
      uid: subject?.teacherUid || r.teacherUid,
      name: (subject?.teacherUid ? subject.teacher : '') || r.teacher || 'your teacher',
      subjectId: subject?.id || r.subjectId
    };
  }

  // Shown on every unresolved (Pending) report, whatever its age.
  showFollowUp(r: SubmittedReport): boolean {
    return r.status === 'Pending';
  }

  followUpState(r: SubmittedReport): FollowUpState {

    if (r.status !== 'Pending') return { allowed: false, note: `This report is ${r.status.toLowerCase()} — no follow-up needed.` };
    if (!r.createdAt) return { allowed: false, note: 'Waiting for the submission to finish saving.' };

    const teacher = this.reportTeacher(r);
    if (!teacher.uid || !teacher.subjectId) return { allowed: false, note: 'No teacher is assigned to this subject yet.' };

    const day = 24 * 60 * 60 * 1000;
    const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

    // Only a short gap between two follow-ups on the same report (admin setting).
    if (r.lastFollowUpAt) {
      const nextAt = new Date(r.lastFollowUpAt.getTime() + this.policy.followUpCooldownDays * day);
      if (Date.now() < nextAt.getTime()) {
        return { allowed: false, note: `Followed up ${fmt(r.lastFollowUpAt)}. You can follow up again from ${fmt(nextAt)}.` };
      }
    }

    return { allowed: true, note: '' };

  }

  askFollowUp(r: SubmittedReport): void {
    if (!this.followUpState(r).allowed) return;
    this.rpFollowUpMessage = '';
    this.rpFollowUpTarget = r;
  }

  cancelFollowUp(): void {
    if (!this.rpFollowUpSending) this.rpFollowUpTarget = null;
  }

  // Records the follow-up on the report and notifies the assigned teacher in one batch.
  async sendFollowUp(): Promise<void> {

    const r = this.rpFollowUpTarget;

    if (!r || this.rpFollowUpSending || !this.followUpState(r).allowed) return;

    this.rpFollowUpSending = true;

    const now = new Date();
    const count = r.followUpCount + 1;
    const teacher = this.reportTeacher(r);
    const note = this.rpFollowUpMessage.trim().slice(0, 300);
    const fmt = (d: Date | null) => d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'unknown date';

    try {

      await runInInjectionContext(this.injector, async () => {
        const batch = writeBatch(this.firestore);
        batch.update(doc(this.firestore, 'attendanceReports', r.id), {
          followUps: arrayUnion({ at: Timestamp.fromDate(now), message: note }),
          followUpCount: increment(1),
          lastFollowUpAt: serverTimestamp()
        });
        // Fixed ID per follow-up number, so a double click can't notify twice.
        batch.set(doc(this.firestore, 'notifications', `followup_${r.id}_${count}`), {
          type: 'reportFollowUp',
          targetUid: teacher.uid,
          targetRole: 'teacher',
          reportId: r.id,
          subjectId: teacher.subjectId,
          subjectCode: r.subjectCode,
          studentUid: this.uid,
          title: `Follow-up #${count} · ${r.subjectCode} report`,
          message: `${this.student.fullName} (${this.student.studentId}) is following up on "${this.reportTitle(r)}" — ${r.subjectCode} ${r.subjectName} (report ${r.id}), submitted ${fmt(r.createdAt)}. Follow-up sent ${fmt(now)}.` +
            (note ? ` Message: "${note}"` : ''),
          followUpMessage: note,
          read: false,
          createdAt: serverTimestamp(),
          createdBy: this.uid
        });
        await batch.commit();
      });

      this.rpFollowUpSending = false;
      this.rpFollowUpTarget = null;
      this.toast(`Follow-up sent to ${teacher.name}.`, 'success');

    } catch (error) {
      console.error('FOLLOW-UP ERROR:', error);
      this.rpFollowUpSending = false;
      this.toast('Could not send the follow-up. Please try again.', 'error');
    }

  }

  // Tells the subject's assigned teacher through their notification bell.
  // The report itself is already saved, so a failure here doesn't affect it.
  private async notifyTeacherOfReport(reportId: string, subject: Subject, classDate: string, problemType: string): Promise<void> {

    if (!subject.teacherUid) return;

    try {
      await runInInjectionContext(this.injector, () =>
        setDoc(doc(this.firestore, 'notifications', `report_${reportId}`), {
          type: 'studentReport',
          targetUid: subject.teacherUid,
          targetRole: 'teacher',
          reportId,
          subjectId: subject.id,
          subjectCode: subject.code,
          subjectName: subject.name,
          classDate,
          studentUid: this.uid,
          title: `New report · ${subject.code}`,
          message: `${this.student.fullName} (${this.student.studentId}) reported a problem with ${subject.code} attendance on ${parseDateKey(classDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}: ${problemType}.`,
          read: false,
          createdAt: serverTimestamp(),
          createdBy: this.uid
        })
      );
    } catch (error) {
      console.error('REPORT NOTIFICATION ERROR:', error);
    }

  }

  loadSubmittedReports(): void {

    if (this.unsubscribeReports) {
      this.unsubscribeReports();
    }

    runInInjectionContext(this.injector, () => {

      const reportsQuery = query(
        collection(this.firestore, 'attendanceReports'),
        where('uid', '==', this.uid)
      );

      this.unsubscribeReports = onSnapshot(

        reportsQuery,

        (snapshot) => {
          this.submittedReports = snapshot.docs.map((d) => {
            const data: any = d.data();
            return {
              id: d.id,
              subjectCode: data.subjectCode ?? '',
              subjectName: data.subjectName ?? '',
              classDate: data.classDate ?? '',
              problemType: data.problemType ?? '',
              status: data.status ?? 'Pending',
              teacherResponse: data.teacherResponse ?? '',
              correctedStatus: data.correctedStatus ?? '',
              respondedByName: data.respondedByName ?? '',
              subjectId: data.subjectId ?? '',
              teacherUid: data.teacherUid ?? '',
              teacher: data.teacher ?? '',
              recordedStatus: data.recordedStatus ?? '',
              reason: data.reason ?? '',
              attachmentName: data.attachmentName ?? '',
              attachmentType: data.attachmentType ?? '',
              attachmentData: data.attachmentData ?? '',
              createdAt: data.createdAt?.toDate?.() ?? null,
              respondedAt: data.respondedAt?.toDate?.() ?? null,
              // Entries are { at, message } (older ones were bare timestamps).
              followUps: (Array.isArray(data.followUps) ? data.followUps : []).map((f: any) =>
                f?.toDate ? { at: f.toDate(), message: '' } : { at: f?.at?.toDate?.() ?? null, message: f?.message ?? '' }),
              followUpCount: Number(data.followUpCount) || 0,
              lastFollowUpAt: data.lastFollowUpAt?.toDate?.() ?? null,
              responseHistory: (Array.isArray(data.responseHistory) ? data.responseHistory : []).map((h: any) => ({
                status: h.status ?? '', response: h.response ?? '', at: h.at?.toDate?.() ?? null, byName: h.byName ?? ''
              }))
            };
          });
          this.reportsLoaded = true;
          if (this.rpDetail) this.rpDetail = this.submittedReports.find((r) => r.id === this.rpDetail!.id) ?? null;
          this.buildCards();
          this.buildAlerts();
        },

        (error) => {
          console.error('ATTENDANCE REPORTS ERROR:', error);
        }

      );

    });

  }



  // ================= HELPERS =================

  symbolFor(cell: CellValue): string {

    if (cell === 'NoClass') return '—';

    if (cell === 'Upcoming' || cell === 'Unrecorded') return '·';

    return cell.charAt(0);

  }

  // Tooltip for a week-strip day, including the teacher's reason for Late/Absent.
  cellTitle(subjectCode: string, dayKey: string, date: Date, cell: CellValue): string {
    const label = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    if (cell === 'NoClass') return `${label}: No class`;
    if (cell === 'Unrecorded') return `${label}: Not recorded yet`;
    if (cell === 'Upcoming') return `${label}: Upcoming`;
    const r = this.records[subjectCode]?.find((x) => x.key === dayKey);
    const extra = [r?.reason, r?.arrivalTime ? `arrived ${formatTime(r.arrivalTime)}` : ''].filter(Boolean).join(' · ');
    return `${label}: ${cell}${extra ? ' — ' + extra : ''}`;
  }

  formatTime(t: string): string {
    return formatTime(t);
  }

  ringStyle(rate: number, color: string): string {
    return `conic-gradient(${color} ${rate * 3.6}deg, var(--ring-track) 0deg)`;
  }

  rateColor(rate: number): string {
    if (rate >= 90) return 'var(--good)';
    if (rate >= 80) return 'var(--warn)';
    return 'var(--bad)';
  }

  formatBytes(bytes: number): string {
    return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
  }

  get weekLabel(): string {

    const first = this.days[0]?.date;
    const last = this.days[this.days.length - 1]?.date;

    if (!first || !last) return '';

    const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

    return `${first.toLocaleDateString('en-US', opts)} – ${last.toLocaleDateString('en-US', opts)}, ${last.getFullYear()}`;

  }

  get isCurrentWeek(): boolean {
    return this.weekIndex === this.weeks.length - 1;
  }

  get firstName(): string {
    return this.student.fullName.split(' ')[0];
  }

  get overallRate(): number {
    return this.termStats.rate;
  }

  get atRiskCount(): number {
    return this.alerts.filter((a) => a.level !== 'warning').length;
  }



  prevWeek(): void {
    if (this.weekIndex > 0) {
      this.weekIndex--;
      this.loadWeek();
    }
  }

  nextWeek(): void {
    if (this.weekIndex < this.weeks.length - 1) {
      this.weekIndex++;
      this.loadWeek();
    }
  }

  goCurrentWeek(): void {
    this.weekIndex = this.weeks.length - 1;
    this.loadWeek();
  }

  selectSubject(code: string): void {
    this.selectedSubjectCode = code;
    this.buildCards();
  }



  toggleProfileMenu(): void {
    this.showProfileMenu = !this.showProfileMenu;
    this.showNotifications = false;
  }

  closeMenus(): void {
    this.showProfileMenu = false;
    this.showNotifications = false;
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.rpFollowUpTarget) this.cancelFollowUp();
    else if (this.rpDetail) this.closeReportDetail();
    else if (this.reportSubject) this.closeReport();
    else if (this.detailNotice) this.closeAttendanceNotice();
    else if (this.summarySubject) this.closeSummary();
    else this.closeMenus();
  }

  get photoIsImage(): boolean {
    const p = this.student.photoURL;
    return p.startsWith('data:image') || p.startsWith('http');
  }

  goProfile(): void {
    this.router.navigate(['/profile']);
  }

  async logout(): Promise<void> {

    try {

      await signOut(this.auth);

      this.router.navigate(['/login']);

    } catch (error) {

      console.error('LOGOUT ERROR:', error);

    }

  }

  toast(message: string, type: 'success' | 'error'): void {

    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;

    if (this.toastTimer) clearTimeout(this.toastTimer);

    this.toastTimer = setTimeout(() => {
      this.showToast = false;
    }, 3200);

  }



  ngOnDestroy(): void {

    if (this.unsubscribeAuth) {
      this.unsubscribeAuth();
    }

    if (this.unsubscribeReports) {
      this.unsubscribeReports();
    }

    this.unsubscribeProfile?.();
    this.unsubscribeSubjects?.();
    this.unsubscribeAttendance?.();
    this.unsubscribeReminders?.();
    this.unsubscribePolicy?.();
    this.unsubscribeChats?.();
    this.unsubscribeChatMessages?.();
    this.unsubscribeChatBot?.();

    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
    }

  }

}

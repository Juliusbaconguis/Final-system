// Shared attendance model used by both the student and teacher dashboards.
//
// Firestore layout (one project, shared by everyone):
//
//   users/{uid}                 existing student records (role 'resident', accountType 'student')
//   teachers/{uid}              teacher profiles (scripts/seed-teachers.mjs)
//   subjects/{subjectId}        a class managed by the administrator: code, name, year level,
//                               semester, status (draft/published/archived), assigned teacherUid
//                               and enrolled studentUids. Doc ID = code without spaces, uppercased.
//                               schedules: weekly class slots [{id, day, start, end, room}], set by
//                               the admin. days/time/room are kept in sync from them for older screens.
//   notifications/{id}          teacher assignment notices (type 'teacherAssignment', targetUid)
//   adminActivity/{id}          log of administrator actions shown on the admin dashboard
//   settings/attendancePolicy   the school's attendance policy, set by the administrator
//   attendanceConversions/{id}  audit trail of "consecutive lates → 1 absence" conversions
//   attendance/{subjectId}_{date}_{studentUid}
//                               one record per student per class meeting; the fixed ID means
//                               saving the same student/date again updates instead of duplicating
//   attendanceReports/{id}      student concerns about a record; teachers respond in place

export type AttendanceStatus = 'Present' | 'Late' | 'Absent' | 'Excused';

export const ATTENDANCE_STATUSES: AttendanceStatus[] = ['Present', 'Late', 'Absent', 'Excused'];

export type SubjectStatus = 'draft' | 'published' | 'archived';

// One weekly class meeting. day: 1 = Monday ... 6 = Saturday; times are 24-hour "HH:mm".
export interface ScheduleSlot {
  id: string;
  day: number;
  start: string;
  end: string;
  room: string;
}

export const YEAR_LEVELS = ['1st Year', '2nd Year', '3rd Year', '4th Year'];

export const SEMESTERS = ['1st Semester', '2nd Semester', 'Summer'];

export interface SubjectDoc {
  id: string;
  code: string;
  name: string;
  yearLevel: string;
  semester: string;
  // Students only see published subjects; archived subjects are hidden from everyone but the admin.
  status: SubjectStatus;
  room: string;
  time: string;
  // 1 = Monday ... 5 = Friday
  days: number[];
  // Unexcused absences allowed for the whole term before the student can be dropped.
  maxAbsences: number;
  accent: string;
  teacherUid: string;
  teacherName: string;
  studentUids: string[];
  // yyyy-mm-dd, first day of classes
  termStart: string;
  // Weekly schedule. Empty for subjects created before schedules existed.
  schedules: ScheduleSlot[];
}

// Reasons offered when a student is marked Excused.
export const REASON_OPTIONS = [
  'Illness',
  'Family Emergency',
  'Transportation Problem',
  'Personal Reasons',
  'Other'
];

// Details stored on the attendance record and shown to the student:
// Late → scheduledStart + arrivalTime; Excused → reasonCategory (+ reasonOther).
// Times are 24-hour "HH:mm".
export interface AttendanceReason {
  reasonCategory: string;
  reasonOther: string;
  arrivalTime: string;
  scheduledStart: string;
  // No longer set from the attendance form; kept so older records still read cleanly.
  handbookRule: string;
}

export const EMPTY_REASON: AttendanceReason = {
  reasonCategory: '',
  reasonOther: '',
  arrivalTime: '',
  scheduledStart: '',
  handbookRule: ''
};

export function reasonText(r: Partial<AttendanceReason>): string {
  if (!r.reasonCategory) return '';
  return r.reasonCategory === 'Other' ? (r.reasonOther?.trim() || 'Other') : r.reasonCategory;
}

// "08:05" → "8:05 AM"
export function formatTime(hhmm: string): string {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return hhmm;
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// Start of a schedule label like "8:00 – 9:30 AM" or "1:00 – 2:30 PM" → "08:00" / "13:00".
// The AM/PM of the end time applies to the start when the start has none.
export function scheduledStartFrom(time: string): string {
  const match = time.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!match) return '';
  let hour = Number(match[1]);
  const minute = match[2];
  const meridiem = (match[3] || time.match(/(AM|PM)/i)?.[1] || '').toUpperCase();
  if (meridiem === 'PM' && hour < 12) hour += 12;
  if (meridiem === 'AM' && hour === 12) hour = 0;
  // "11:30 – 1:00 PM": a start later than the end is still morning.
  const end = time.match(/[–-]\s*(\d{1,2}):/);
  if (!match[3] && meridiem === 'PM' && end && Number(match[1]) > Number(end[1]) && Number(match[1]) < 12) hour -= 12;
  return `${String(hour).padStart(2, '0')}:${minute}`;
}

export interface AttendanceDoc extends AttendanceReason {
  id: string;
  // Set on the records involved in a late → absence conversion (attendanceConversions/{id}).
  lateConversionId: string;
  // Name of the supporting photo kept in attendanceProofs/{id} ('' when none).
  proofFileName: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  teacherUid: string;
  studentUid: string;
  studentName: string;
  studentId: string;
  date: string;
  status: AttendanceStatus;
}

export interface AttendanceStats {
  total: number;
  present: number;
  late: number;
  absent: number;
  excused: number;
  rate: number;
}

export function attendanceDocId(subjectId: string, date: string, studentUid: string): string {
  return `${subjectId}_${date}_${studentUid}`;
}

export function toSubject(id: string, data: any): SubjectDoc {
  return {
    id,
    code: data.code ?? id,
    name: data.name ?? '',
    yearLevel: data.yearLevel ?? '',
    semester: data.semester ?? '',
    // Subjects created before the admin dashboard existed have no status and were already visible.
    status: data.status === 'draft' || data.status === 'archived' ? data.status : 'published',
    room: data.room ?? '',
    time: data.time ?? '',
    days: Array.isArray(data.days) ? data.days : [],
    maxAbsences: Number(data.maxAbsences) || 0,
    accent: data.accent ?? '#2563eb',
    teacherUid: data.teacherUid ?? '',
    teacherName: data.teacherName ?? '',
    studentUids: Array.isArray(data.studentUids) ? data.studentUids : [],
    termStart: data.termStart ?? '',
    schedules: Array.isArray(data.schedules)
      ? data.schedules
          .filter((x: any) => x && typeof x.day === 'number' && x.start && x.end)
          .map((x: any) => ({ id: String(x.id ?? ''), day: x.day, start: x.start, end: x.end, room: x.room ?? '' }))
          .sort(compareSlots)
      : []
  };
}

export function toAttendance(id: string, data: any): AttendanceDoc {
  return {
    id,
    subjectId: data.subjectId ?? '',
    subjectCode: data.subjectCode ?? '',
    subjectName: data.subjectName ?? '',
    teacherUid: data.teacherUid ?? '',
    studentUid: data.studentUid ?? '',
    studentName: data.studentName ?? '',
    studentId: data.studentId ?? '',
    date: data.date ?? '',
    status: data.status,
    reasonCategory: data.reasonCategory ?? '',
    reasonOther: data.reasonOther ?? '',
    arrivalTime: data.arrivalTime ?? '',
    scheduledStart: data.scheduledStart ?? '',
    handbookRule: data.handbookRule ?? '',
    lateConversionId: data.lateConversionId ?? '',
    proofFileName: data.proofFileName ?? ''
  };
}

export function dateKey(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function startOfWeek(date: Date): Date {
  const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (result.getDay() + 6) % 7;
  result.setDate(result.getDate() - offset);
  return result;
}

// Every date the subject meets from its term start up to and including `untilKey`.
export function meetingDates(subject: SubjectDoc, untilKey: string): string[] {

  if (!subject.termStart || !subject.days.length) return [];

  const dates: string[] = [];
  const cursor = parseDateKey(subject.termStart);
  const end = parseDateKey(untilKey);

  while (cursor <= end) {
    const weekday = cursor.getDay();
    if (subject.days.includes(weekday)) dates.push(dateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }

  return dates;

}

// Late still counts as attended; excused absences are left out of the total.
export function computeStats(statuses: AttendanceStatus[]): AttendanceStats {

  const stats = { total: statuses.length, present: 0, late: 0, absent: 0, excused: 0, rate: 100 };

  for (const s of statuses) {
    if (s === 'Present') stats.present++;
    else if (s === 'Late') stats.late++;
    else if (s === 'Absent') stats.absent++;
    else if (s === 'Excused') stats.excused++;
  }

  const counted = stats.total - stats.excused;

  stats.rate = counted > 0
    ? Math.round(((stats.present + stats.late) / counted) * 100)
    : 100;

  return stats;

}

export type AlertLevel = 'ok' | 'warning' | 'critical' | 'exceeded';

export function alertLevel(absences: number, limit: number): AlertLevel {
  if (!limit) return 'ok';
  if (absences > limit) return 'exceeded';
  if (absences >= limit - 1) return 'critical';
  if (absences >= Math.ceil(limit / 2)) return 'warning';
  return 'ok';
}

export const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function scheduleLabel(days: number[]): string {
  return days.map((d) => WEEKDAY_NAMES[d]).join(' · ');
}

// Subject document ID for a code: "IT 311" → "IT311", "ES211a" → "ES211A".
export function subjectIdFor(code: string): string {
  return code.replace(/\s+/g, '').toUpperCase();
}

// 20% of the meetings in an 18-week term (3/week → 10, 2/week → 7, 1/week → 3).
export function defaultMaxAbsences(days: number[]): number {
  return Math.max(Math.floor(days.length * 18 * 0.2), 1);
}


// ================= SCHEDULES =================

export function compareSlots(a: { day: number; start: string }, b: { day: number; start: string }): number {
  return a.day - b.day || a.start.localeCompare(b.start);
}

export function toMinutes(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

// Touching slots (one ends 10:00, the next starts 10:00) don't overlap.
export function slotsOverlap(a: { day: number; start: string; end: string }, b: { day: number; start: string; end: string }): boolean {
  return a.day === b.day && toMinutes(a.start) < toMinutes(b.end) && toMinutes(b.start) < toMinutes(a.end);
}

// "07:00","10:00" → "7:00 – 10:00 AM";  "11:00","13:00" → "11:00 AM – 1:00 PM"
export function timeRangeLabel(start: string, end: string): string {
  const s = formatTime(start), e = formatTime(end);
  const sm = s.slice(-2), em = e.slice(-2);
  return sm === em ? `${s.slice(0, -3)} – ${e}` : `${s} – ${e}`;
}

export function slotLabel(slot: ScheduleSlot): string {
  return `${WEEKDAY_NAMES[slot.day]} ${timeRangeLabel(slot.start, slot.end)}${slot.room ? ' · ' + slot.room : ''}`;
}

// The fields older screens read (days/time/room), derived from the schedule.
export function legacyScheduleFields(slots: ScheduleSlot[]): { days: number[]; time: string; room: string } {
  const sorted = [...slots].sort(compareSlots);
  return {
    days: Array.from(new Set(sorted.map((x) => x.day))).sort(),
    time: sorted[0] ? timeRangeLabel(sorted[0].start, sorted[0].end) : '',
    room: Array.from(new Set(sorted.map((x) => x.room).filter(Boolean))).join(', ')
  };
}

// Schedule slots for a subject, falling back to its legacy days/time/room
// so subjects without an admin schedule still produce sessions.
export function effectiveSlots(subject: SubjectDoc): ScheduleSlot[] {
  if (subject.schedules.length) return subject.schedules;
  const start = scheduledStartFrom(subject.time);
  const endMatch = subject.time.match(/[–-]\s*(\d{1,2}:\d{2}\s*(AM|PM)?)/i);
  const end = endMatch ? scheduledStartFrom(endMatch[1] + (endMatch[2] ? '' : ' ' + (subject.time.match(/(AM|PM)/i)?.[1] ?? ''))) : '';
  if (!start) return [];
  return subject.days.map((day, i) => ({ id: `legacy-${i}`, day, start, end: end && end > start ? end : start, room: subject.room }));
}

// One attendance session = one subject on one date (attendance is recorded per
// subject per date). Several slots on the same day merge into a single session.
export interface ClassSession {
  key: string;
  subjectId: string;
  date: string;
  start: string;
  end: string;
  room: string;
}

export function sessionsBetween(subject: SubjectDoc, fromKey: string, toKey: string): ClassSession[] {

  const slots = effectiveSlots(subject);
  if (!slots.length) return [];

  const begin = subject.termStart && subject.termStart > fromKey ? subject.termStart : fromKey;
  const sessions: ClassSession[] = [];
  const cursor = parseDateKey(begin);
  const end = parseDateKey(toKey);

  while (cursor <= end) {
    const todays = slots.filter((x) => x.day === cursor.getDay());
    if (todays.length) {
      const date = dateKey(cursor);
      sessions.push({
        key: `${subject.id}_${date}`,
        subjectId: subject.id,
        date,
        start: todays.map((x) => x.start).sort()[0],
        end: todays.map((x) => x.end).sort().slice(-1)[0],
        room: Array.from(new Set(todays.map((x) => x.room).filter(Boolean))).join(', ')
      });
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  return sessions;

}

export function compareSessions(a: ClassSession, b: ClassSession): number {
  return a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.subjectId.localeCompare(b.subjectId);
}


// ================= ATTENDANCE POLICY =================
// One document, settings/attendancePolicy, edited by the administrator. Every
// dashboard reads the same values so warnings and conversions always agree.

export interface AttendancePolicy {
  // Absences allowed per subject before the student may be dropped.
  absenceLimit: number;
  // Absences at which the "approaching limit" warning starts.
  warningAt: number;
  // Only when true may a teacher convert consecutive lates into one absence.
  lateToAbsence: boolean;
  latesPerAbsence: number;
  // Minimum lateness, as % of the scheduled class duration, for a Late mark.
  // Student handbook: 25%. The admin can change it; 0 turns the check off.
  lateThresholdPercent: number;
  // Report follow-ups are allowed any time while a report is Pending; this is
  // only the gap required between two follow-ups on the same report.
  followUpAfterDays: number;
  followUpCooldownDays: number;
}

export const DEFAULT_POLICY: AttendancePolicy = {
  absenceLimit: 3,
  warningAt: 2,
  lateToAbsence: false,
  latesPerAbsence: 3,
  lateThresholdPercent: 25,
  followUpAfterDays: 0,
  followUpCooldownDays: 1
};

export function toPolicy(data: any): AttendancePolicy {
  const limit = Number(data?.absenceLimit) > 0 ? Number(data.absenceLimit) : DEFAULT_POLICY.absenceLimit;
  const warn = Number(data?.warningAt) > 0 ? Math.min(Number(data.warningAt), limit) : Math.max(limit - 1, 1);
  return {
    absenceLimit: limit,
    warningAt: warn,
    lateToAbsence: data?.lateToAbsence === true,
    latesPerAbsence: Number(data?.latesPerAbsence) >= 2 ? Number(data.latesPerAbsence) : DEFAULT_POLICY.latesPerAbsence,
    // Not saved yet → the handbook's 25%. An explicit 0 means the admin turned it off.
    lateThresholdPercent: data?.lateThresholdPercent === undefined || data?.lateThresholdPercent === null
      ? DEFAULT_POLICY.lateThresholdPercent
      : Number(data.lateThresholdPercent) >= 0 && Number(data.lateThresholdPercent) <= 100
        ? Number(data.lateThresholdPercent) : DEFAULT_POLICY.lateThresholdPercent,
    followUpAfterDays: Number(data?.followUpAfterDays) >= 1 ? Number(data.followUpAfterDays) : DEFAULT_POLICY.followUpAfterDays,
    followUpCooldownDays: Number(data?.followUpCooldownDays) >= 1 ? Number(data.followUpCooldownDays) : DEFAULT_POLICY.followUpCooldownDays
  };
}

export interface LatenessCheck {
  ok: boolean;
  error: string;
  minutesLate: number | null;
  durationMinutes: number | null;
  percent: number | null;
  // Exact required lateness, e.g. 22.5 for 25% of a 90-minute class.
  thresholdExact: number | null;
  // First whole minute that meets it (23 in that example).
  thresholdMinutes: number | null;
  belowThreshold: boolean;
}

// Checks a Late mark against the scheduled class: arrival must be after the start
// and before the end, and — when the policy sets a threshold — late by at least
// that share of the class duration.
export function checkLateness(start: string, end: string, arrival: string, thresholdPercent: number): LatenessCheck {

  const valid = (t: string) => /^\d{2}:\d{2}$/.test(t);
  const result: LatenessCheck = { ok: false, error: '', minutesLate: null, durationMinutes: null, percent: null, thresholdExact: null, thresholdMinutes: null, belowThreshold: false };

  if (!valid(start)) return { ...result, error: 'No valid scheduled start time.' };
  if (!valid(arrival)) return { ...result, error: 'Enter a valid arrival time.' };

  const minutesLate = toMinutes(arrival) - toMinutes(start);
  result.minutesLate = minutesLate;

  if (minutesLate <= 0) return { ...result, error: 'Arrival is not after the scheduled start, so it cannot be marked Late.' };

  const duration = valid(end) ? toMinutes(end) - toMinutes(start) : 0;

  if (duration > 0) {
    result.durationMinutes = duration;
    result.percent = Math.round((minutesLate / duration) * 1000) / 10;
    if (minutesLate >= duration) return { ...result, error: 'Arrival is after the class ended. Mark the student Absent instead.' };
  }

  if (thresholdPercent > 0) {
    if (!duration) return { ...result, error: 'This class has no scheduled end time, so the lateness threshold cannot be checked. Ask the administrator to set the schedule.' };
    // Compared exactly: 25% of 90 min = 22.5, so 22 min is below and 23 min meets it.
    result.thresholdExact = Math.round((thresholdPercent / 100) * duration * 100) / 100;
    result.thresholdMinutes = Math.ceil(result.thresholdExact);
    if (minutesLate * 100 < thresholdPercent * duration) {
      return {
        ...result,
        belowThreshold: true,
        error: `The student's lateness has not reached the required ${thresholdPercent}% of the scheduled class duration. The student cannot be recorded as Late under this rule.`
      };
    }
  }

  return { ...result, ok: true };

}

// ================= CONSECUTIVE ABSENCES =================
// The drop rule counts absences in a row per subject, by class meeting (one
// attendance record = one meeting, so days without class never count):
//   Absent         → the run grows by 1
//   Present / Late → the run goes back to 0 (the student attended)
//   Excused        → neutral: the run neither grows nor resets
// policy.warningAt in a row (default 2) → warning; policy.absenceLimit in a
// row (default 3) → automatic drop. The drop stays on the student until the
// administrator removes them from the subject; attending later doesn't undo it.
// Total absences are only counted for display and never reset.

export type StreakLevel = 'none' | 'warning' | 'drop';

export interface AbsenceStreak {
  total: number;          // all Absent records (never resets)
  consecutive: number;    // current run of absences
  streakStart: string;    // first date of the current run ('' when 0)
  level: StreakLevel;
  dropStart: string;      // first date of the run that reached the drop limit
  dropDate: string;       // date the drop limit was reached
  recovered: boolean;     // was warned, then attended again (run back to 0)
}

export function absenceStreak(
  records: { date: string; status: AttendanceStatus }[],
  policy: Pick<AttendancePolicy, 'absenceLimit' | 'warningAt'>
): AbsenceStreak {

  const sorted = [...records].filter((r) => r.date).sort((a, b) => a.date.localeCompare(b.date));
  const dropAt = Math.max(policy.absenceLimit, 1);
  const warnAt = Math.min(Math.max(policy.warningAt, 1), dropAt);

  let total = 0, run = 0, start = '', dropStart = '', dropDate = '', warned = false;

  for (const r of sorted) {
    if (r.status === 'Absent') {
      total++;
      if (run === 0) start = r.date;
      run++;
      if (run >= warnAt) warned = true;
      if (run >= dropAt && !dropDate) {
        dropStart = start;
        dropDate = r.date;
      }
    } else if (r.status === 'Present' || r.status === 'Late') {
      run = 0;
      start = '';
    }
  }

  const level: StreakLevel = dropDate ? 'drop' : run >= warnAt ? 'warning' : 'none';

  return { total, consecutive: run, streakStart: start, level, dropStart, dropDate, recovered: warned && run === 0 && !dropDate };

}

// Badge level for the existing ok/warning/critical/exceeded labels.
export function streakAlertLevel(s: AbsenceStreak): AlertLevel {
  return s.level === 'drop' ? 'exceeded' : s.level === 'warning' ? 'critical' : 'ok';
}

export type RiskLevel = 'none' | 'approaching' | 'high';

// "High Risk" once the limit is reached; "Approaching Limit" from the warning threshold.
export function riskLevel(absences: number, policy: AttendancePolicy): RiskLevel {
  if (absences >= policy.absenceLimit) return 'high';
  if (absences >= policy.warningAt) return 'approaching';
  return 'none';
}

// Runs of `size` consecutive Late records (by class date) within one student's
// records for one subject. Records already used in a conversion are skipped, and
// runs don't overlap, so the same lates can never be converted twice.
export function lateStreaks<T extends { date: string; status: AttendanceStatus; lateConversionId?: string }>(records: T[], size: number): T[][] {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const streaks: T[][] = [];
  let run: T[] = [];
  for (const r of sorted) {
    if (r.status === 'Late' && !r.lateConversionId) {
      run.push(r);
      if (run.length === size) {
        streaks.push(run);
        run = [];
      }
    } else {
      run = [];
    }
  }
  return streaks;
}

export function lateConversionId(subjectId: string, studentUid: string, dates: string[]): string {
  return `${subjectId}_${studentUid}_${dates.join('_')}`;
}


// ================= ATTENDANCE CORRECTIONS =================
// Students only report (attendanceReports). A teacher of the subject, or an
// administrator, decides; a teacher may forward a request to the administrators.
// Every correction writes one attendanceAudit entry in the same batch as the
// attendance update — entries are never edited or deleted.

export type ReportStatus = 'Pending' | 'Under Review' | 'Approved' | 'Rejected';

export const REPORT_STATUSES: ReportStatus[] = ['Pending', 'Under Review', 'Approved', 'Rejected'];

// Pending / Under Review requests are still open; decisions are final.
export function isOpenReport(status: string): boolean {
  return status === 'Pending' || status === 'Under Review';
}

export interface AttendanceAuditEntry {
  id: string;
  attendanceId: string;
  reportId: string;
  studentUid: string;
  studentName: string;
  studentId: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  teacherUid: string;
  classDate: string;
  originalStatus: string;
  correctedStatus: string;
  reason: string;
  requestedBy: string;
  requestedByName: string;
  correctedBy: string;
  correctedByName: string;
  correctedByRole: 'teacher' | 'admin';
  approvedBy: string;
  approvedByName: string;
  requestStatus: string;
  createdAt: Date | null;
}

export function toAuditEntry(id: string, d: any): AttendanceAuditEntry {
  return {
    id,
    attendanceId: d.attendanceId ?? '',
    reportId: d.reportId ?? '',
    studentUid: d.studentUid ?? '',
    studentName: d.studentName ?? '',
    studentId: d.studentId ?? '',
    subjectId: d.subjectId ?? '',
    subjectCode: d.subjectCode ?? '',
    subjectName: d.subjectName ?? '',
    teacherUid: d.teacherUid ?? '',
    classDate: d.classDate ?? '',
    originalStatus: d.originalStatus ?? '',
    correctedStatus: d.correctedStatus ?? '',
    reason: d.reason ?? '',
    requestedBy: d.requestedBy ?? '',
    requestedByName: d.requestedByName ?? '',
    correctedBy: d.correctedBy ?? '',
    correctedByName: d.correctedByName ?? '',
    correctedByRole: d.correctedByRole === 'admin' ? 'admin' : 'teacher',
    approvedBy: d.approvedBy ?? '',
    approvedByName: d.approvedByName ?? '',
    requestStatus: d.requestStatus ?? 'Approved',
    createdAt: d.createdAt?.toDate?.() ?? null
  };
}

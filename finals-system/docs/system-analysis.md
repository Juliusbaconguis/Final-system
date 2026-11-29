# USTP Attendance System — Current-State Analysis & Consecutive-Absence Plan

Inspected: `main` @ `5c96420` (in sync with `github.com/Juliusbaconguis/Final-system`). No code has been changed.

---

## 1. Technology & project layout

| Item | Value |
|---|---|
| Framework | Angular 21 (standalone components, lazy routes, zone.js), TypeScript 5.9 |
| Firebase SDK | `firebase` 12 + `@angular/fire` 20 |
| Tests | Vitest (`ng test`); only default `*.spec.ts` stubs exist |
| package name | `waste-reporting` (left over from the original Waste Reporting app; several names come from it: `resident-dashboard`, `collector-login`, role `resident`) |

```
src/app/
  app.config.ts          Firebase app/Auth/Firestore providers
  app.routes.ts          all routes (lazy)
  guards/admin.guard.ts  admin-only route guard
  services/auth.service.ts   login/password logic for students, teachers, admin
  services/chat.service.ts   Chat Support Firestore access
  shared/attendance.ts   SHARED attendance model + business rules (used by all dashboards)
  shared/chat.ts         chat bot logic (quotes the absence policy)
  shared/pdf.ts          tiny PDF writer for monthly reports
  features/
    auth/role-select         landing page (pick Student / Teacher / Admin)
    auth/login               student login (Student ID or username), first-login password change
    auth/collector-login     TEACHER login (class TeacherLogin; routes /teacher-login and /collector-login)
    auth/admin-login         admin login
    auth/reset-password      Firebase password-reset action page
    user/dashboard           STUDENT dashboard (class ResidentDashboard) ~2.1k lines
    user/profile             student profile
    teacher/dashboard        TEACHER dashboard ~3.4k lines
    admin/admin-console      ADMIN dashboard ~2.7k lines
    chat/chat-window         shared chat UI
scripts/                 Node seed scripts (admin, teachers, students, subjects) + email-sync
firestore.rules          security rules (must be pasted/merged in the Firebase console, see header)
docs/flowcharts/         student/teacher/admin flowcharts (untracked)
```

Routes: `/` role select · `/login` · `/teacher-login` (+ legacy `/collector-login`) · `/admin-login` · `/reset-password` · `/resident-dashboard` · `/profile` · `/teacher-dashboard` · `/admin-dashboard` (only route with a guard, `adminGuard`). Student/teacher dashboards check auth themselves in `ngOnInit` (`onAuthStateChanged`).

---

## 2. Firebase integration

- **Project:** `waste-reporting-user` (`.firebaserc`, `src/environments/environment.ts`). The web config (apiKey, appId, etc.) is the public client config — not a secret. No service-account keys are in the repo. The seed scripts reuse this same client config (they parse `environment.ts`).
- **Init:** `app.config.ts` → `provideFirebaseApp(initializeApp(environment.firebase))`, `provideAuth(getAuth())`, `provideFirestore(getFirestore())`. No Cloud Functions, no Storage, no emulator config.
- **All reads/writes are client-side**, via `onSnapshot` live listeners (real-time sync between dashboards) and `writeBatch` / `setDoc` with **fixed document IDs** to prevent duplicates. Every dashboard derives its numbers itself from the same raw documents.
- **Admin creates logins** through a *secondary* Firebase app instance (so the admin's own session isn't replaced).

### Authentication
Email/password only. Users sign in by an identifier that is first resolved to an email in Firestore:
- **Student:** Student ID (or older username) → `users` where `role=='resident'` → `signInWithEmailAndPassword`. `mustChangePassword` forces a change on first login.
- **Teacher:** username/email → `teachers/{uid}`; `active==false` blocks.
- **Admin:** `users/{uid}.role == 'admin'` (checked by `AuthService.isAdmin` and `adminGuard`).

### Firestore collections

| Collection | Doc ID | Purpose / key fields | Writer |
|---|---|---|---|
| `users/{uid}` | Auth UID | students (`role:'resident'`, `accountType:'student'`, `studentId`, `fullName`, `email`, `yearLevel`…) and the admin (`role:'admin'`) | admin, self (limited) |
| `teachers/{uid}` | Auth UID | `fullName`, `username`, `email`, `role:'teacher'`, `active` | admin |
| `admins/{uid}` | Auth UID | admin profile (seed script) | seed |
| `subjects/{id}` | code without spaces, upper (`IT311`) | `code,name,yearLevel,semester,status(draft/published/archived)`, `teacherUid,teacherName`, **`studentUids[]` (enrollment)**, **`schedules[{id,day,start,end,room}]`**, legacy `days[],time,room`, `termStart`, `maxAbsences` | admin only |
| `attendance/{subjectId}_{date}_{studentUid}` | fixed | one record per student per class meeting: `status` (Present/Late/Absent/Excused), reason fields, `arrivalTime/scheduledStart/scheduledEnd`, `lateConversionId`, `lastCorrectionId`, denormalized subject/teacher/student names | subject's teacher; admin only via audited correction |
| `attendanceReports/{id}` | auto | student's correction request; teacher/admin respond | student, teacher, admin |
| `attendanceAudit/{id}` | auto | append-only log of every status correction | teacher/admin |
| `attendanceConversions/{id}` | `{subject}_{student}_{dates}` | audit of "N consecutive lates → 1 absence" | teacher |
| `enrollmentDrops/{id}` | auto | permanent record of each drop (reason, note, who, when) | admin |
| `notifications/{id}` | mostly fixed IDs | bell notices for teachers/students; `type`, `targetUid`, `targetRole`, `read` | per type, see rules |
| `adminActivity/{id}` | auto | admin bell/activity log; `readBy[]` | admin (+ teacher for `monthlyReport`/`correction`, anyone in chat for `chat`) |
| `monthlyReports/{teacherUid}_…` | fixed | teacher's exported monthly summary + PDF | teacher |
| `settings/attendancePolicy` | fixed | `absenceLimit`(3), `warningAt`(2), `lateToAbsence`, `latesPerAbsence`, `lateThresholdPercent`(25), follow-up settings | admin |
| `settings/chatSupport` | fixed | `botEnabled` | admin |
| `chats/{id}` + `/messages` | auto | Chat Support conversations | student/teacher/admin |

**Relationships:** Student ↔ subject via `subjects.studentUids`; teacher ↔ subject via `subjects.teacherUid`. A student is "connected" to a teacher only through shared subjects. Attendance records carry `subjectId`, `teacherUid`, `studentUid` so each side can query its own.

### Security rules (`firestore.rules`)
Role helpers `isAdmin()` / `isTeacher()` read `users`/`teachers`. Highlights: only the subject's assigned teacher can write attendance, only for enrolled students, not for archived subjects, with the doc-ID format and the Late-threshold enforced server-side; admin attendance writes must reference an audit entry in the same batch; nothing in attendance/audit/drops can be deleted. Notification types are whitelisted per writer role.
**Caveat:** I can't see what is actually deployed. The file's header says it must be merged manually in the console and warns that a leftover `allow read, write: if true` catch-all would neutralize it. If you want me to confirm, paste the rules currently shown in **Firebase Console → Firestore → Rules** (no secrets involved).

---

## 3. Features by dashboard

### Student (`ResidentDashboard`)
Weekly attendance grid per subject (Present/Late/Absent/Excused/Unrecorded/Upcoming/NoClass), term & per-subject stats and attendance rate, monthly analytics, absence alerts, notifications bell (attendance recorded, reminders, late conversions, report responses, chat replies, enrollment drops), attendance correction reports with follow-ups, Chat Support bot (can escalate to the subject teacher), profile/photo/password.

### Teacher (`TeacherDashboard`)
Sections: **dashboard** (today's classes, per-subject roster incl. dropped students), **overview** (recording completion, missing classes), **attendance** (session picker from schedules, roster marking with Late arrival-time check and Excused reasons, batch save), **students** (per-subject summaries with alert level), **alerts** (late streaks + absence risk), **analytics** (trends, per-student patterns incl. "N absences in a row", reminders to students), **reports** (review student correction requests, correct, forward to admin), monthly report PDF export, chat, notifications bell, direct record edits (audited).

### Admin (`AdminConsole`)
Sections: dashboard, subjects (CRUD, publish/archive, `maxAbsences`), assignments (teacher ↔ subject), schedules (slots with conflict checks), enrollment (enroll eligible by year level; **Drop** a student with reason → `enrollmentDrops` + notices to teacher & student), students (add with duplicate checks), teachers (add/edit/deactivate), **attendance policy**, notifications/activity log, audit (correction requests and audit trail, admin decisions), teacher monthly reports, chat (take over/release, bot switch).
**Important:** the admin console does **not** currently subscribe to the `attendance` collection at all, so there is no existing admin view of absences or at-risk students.

---

## 4. Existing attendance & absence logic (exact locations)

| Concern | Where | How it works today |
|---|---|---|
| Record creation/update | `teacher-dashboard.ts` `saveAttendance()` (~L2196) | `batch.set(attendance/{subject}_{date}_{uid}, …, {merge:true})`. Re-saving overwrites the same doc (no history lost elsewhere; corrections go through `attendanceAudit`). Then `notifyStudentsOfAttendance()` writes `notifications/attendance_{attendanceId}` (type `attendanceRecorded`). |
| Scheduled meetings | `shared/attendance.ts` `effectiveSlots()`, `sessionsBetween()`, `meetingDates()` | Meetings = dates from `termStart` whose weekday matches the subject's schedule slots (legacy `days` fallback). Several slots on one day = one session. |
| Totals | `computeStats()` (shared) | counts per status; rate = (Present+Late)/(total−Excused). Total absences = count of `Absent` records. Never reset. |
| Risk level (teacher) | `riskLevel(absences, policy)` → used in `buildAttendanceAlerts()` (~L2755) | **TOTAL** absences: ≥ `warningAt` (2) → "Approaching Limit", ≥ `absenceLimit` (3) → "High Risk". |
| Teacher notices | `syncAlertNotifications()` (~L2801) | writes to the teacher themself `notifications/risk_{subject}_{uid}_{level}` (type `absenceRisk`) and `late_{…}` (type `lateStreak`), only if the ID doesn't exist → never duplicated. |
| Alert level (badges) | `alertLevel(absent, limit)` in `buildStudentSummaries()` and student `buildCards()` | total-based ok/warning/critical/exceeded. |
| Student warnings | `resident-dashboard.ts` `buildAlerts()` (~L975) | computed **client-side** from the student's own records using **total** absences vs `warningAt`/`absenceLimit`; "seen" state in `localStorage` by signature `absence:{subject}:{one-left|limit}`; pop-up for new ones. **No Firestore notification is written to the student.** |
| Consecutive absences | teacher `buildAnalytics()` (~L3048) | already computes `maxConsecutiveAbsences` (longest run, display/flag only, constant `CONSECUTIVE_ABSENCES = 2`). Not current streak, not used for warnings. |
| Consecutive lates | `lateStreaks()` + conversion flow | separate feature; converted record becomes `Absent`. |
| "Drop limit" | — | There is **no automatic drop**. Reaching the limit only shows "High Risk"/"Absence limit reached" text ("you may be at risk of … being dropped"). Actual dropping is manual: Admin → Enrollment → Drop (reasons: officially dropped / withdrew / transferred / other). |
| Admin | — | no absence monitoring; only the policy settings. |

So today the system uses **one counter (total absences)** for both warnings and the limit — exactly the conflation you want removed.

---

## 5. Proposed implementation (minimal, additive)

### 5.1 Core rule — one shared function (`src/app/shared/attendance.ts`, add only)
```ts
export interface AbsenceStreak {
  total: number;            // all Absent records — never resets
  current: number;          // trailing consecutive Absent meetings
  streakStart: string;      // date of first absence in the current streak ('' if 0)
  lastStatus: AttendanceStatus | '';
  resetAfterStreak: boolean;// last meeting attended after a streak of ≥ warning threshold
  level: 'none' | 'warning' | 'drop';
}
export function absenceStreak(records, warnAt = 2, dropAt = 3): AbsenceStreak
```
- Input: one student's records **for one subject** (Rule 6 — called per subject, never mixed).
- Sorted by class date; each attendance record = one held meeting (Rule 5 — records only exist for meeting dates, so non-class calendar days never count).
- `Absent` → streak +1. `Present` / `Late` → streak = 0 (Rule 2). `total` keeps counting (Rule 3).
- Nothing is written to or deleted from `attendance` (Rule 7) — the streak is *derived*, so it is always correct even after a teacher correction.

Your example (Jul 4 A, 6 A, 8 P, 10 A, 12 A, 14 A) → streaks 1, 2 (warn), 0, 1, 2 (warn), 3 (drop); total 5.

### 5.2 No-duplicate notifications
Notification IDs are tied to the streak, not to a count:
`consec_{subjectId}_{studentUid}_{streakStartDate}_{warning|drop}`
- Re-processing the same records → same ID → skipped (same pattern as the existing `risk_…` notices).
- After a Present reset, a new streak has a new start date → a new warning is allowed (your "send another warning" on Jul 12).

### 5.3 Teacher dashboard (`teacher-dashboard.ts` / `.html`)
- `buildAttendanceAlerts()`: also compute `absenceStreak` per student × subject; build a list of consecutive alerts (warning = 2, drop = 3).
- `syncAlertNotifications()`: write the `consec_…` notices (to the teacher, and to the student — see rules below).
- Alerts section: add a "Consecutive absences" card in the existing alert-card style, columns: Student · Subject · **Total absences** · **Current consecutive** · Status (Warning / Drop limit / Returned — reset). "Returned" = students whose last meeting was Present/Late after a streak ≥ 2.
- Students/dashboard rows: add the "current consecutive" figure next to the existing totals (no layout change beyond one column/badge).
- Notification click → reuse existing `viewStudentAttendance()` handling (same as `absenceRisk`).

### 5.4 Student dashboard (`resident-dashboard.ts` / `.html`)
- `buildAlerts()`: add consecutive alerts per subject from the student's own records (warning at 2, drop-limit at 3), signature `consec:{subject}:{streakStart}:{level}` so a new streak warns again and the existing pop-up/seen logic just works. When the streak resets, the alert disappears; history and totals stay visible.
- Show the Firestore `consecutiveAbsence` notices in the bell (add the type to the existing notice lists).

### 5.5 Admin dashboard (`admin-console.ts` / `.html`)
- Add a read-only listener on `attendance` (rules already allow admins to read everything) and compute the same `absenceStreak`.
- Show a "Consecutive absence monitoring" panel (approaching = 2, reached = 3) in the existing dashboard/enrollment style, with a button that opens the **existing Drop dialog** for that student/subject. The drop itself stays manual — I won't auto-remove students unless you ask (see question 1).

### 5.6 Security rules (`firestore.rules`) — needed for student notices
Teachers may only write whitelisted notification types to students. Add `'consecutiveAbsence'` to the teacher→student list (line ~232) and to the teacher-self list (line ~238). **This requires re-publishing the rules in the Firebase console.** No other rule changes; admin needs none (it computes its view from attendance it can already read).

### 5.7 Policy thresholds
Store optional `consecutiveWarningAt` (default 2) and `consecutiveDropAt` (default 3) in the existing `settings/attendancePolicy` doc, read via `toPolicy()` with defaults → **no migration**; existing docs keep working. (Optional admin form fields.)

### 5.8 Database / migration
No new collections, no changes to existing documents, no backfill. Streaks are computed from existing `attendance` records, so historical data works immediately.

### Files to change and why
| File | Why |
|---|---|
| `src/app/shared/attendance.ts` | add `absenceStreak()` + 2 optional policy fields (shared by all 3 dashboards) |
| `features/teacher/dashboard/teacher-dashboard.ts` + `.html` (+ small `.css` if needed) | compute/show streaks, write `consec_…` notices |
| `features/user/dashboard/resident-dashboard.ts` + `.html` | consecutive alerts + bell type |
| `features/admin/admin-console/admin-console.ts` + `.html` | monitoring panel + link to existing Drop dialog |
| `firestore.rules` | allow notification type `consecutiveAbsence` |
| new `src/app/shared/attendance.spec.ts` | unit tests for the scenarios below |

### Test plan
Unit tests on `absenceStreak()` + notification-ID function: (1) A,P → no warning; (2) A,A → warning; (3) A,A,P → current 0, total 2, reset flag; (4) A,A,A → drop; (5) IT311 vs IT312 independent; (6) return after warning clears streak, next A,A warns again with a new ID; (7) input records unchanged; (8) same records twice → identical IDs (no duplicates). Then `ng build` and a run-through in the browser preview with a test subject.

---

## 6. Decisions needed before coding
1. **Drop at 3 consecutive:** keep the existing manual drop (flag + notify teacher/student/admin, admin confirms with the existing Drop dialog) — *recommended* — or remove the student from the subject automatically?
2. **Existing total-based warnings** (Approaching Limit at 2 total, High Risk at 3 total): keep alongside the new consecutive warnings, or replace them? Your Rule 1 ("no warning after only one absence… only after two consecutive") suggests replacing; but totals-based limits are also part of the current policy.
3. **Late / Excused:** I plan Late = attended (resets streak, as the system already counts Late as attended); Excused = **neutral** (neither breaks nor extends the streak). OK?
4. **Unrecorded meetings** (teacher didn't take attendance that day): skipped (not counted as absent, does not break the streak) — matches how the rest of the system treats them. OK?

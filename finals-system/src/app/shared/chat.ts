// Chat Support: one conversation per chats/{chatId} with its messages in
// chats/{chatId}/messages. The student talks to an automated assistant first;
// when needed the conversation is forwarded to the subject's assigned teacher,
// who replies in the same thread. An administrator can switch the assistant
// off (manual mode: the administrator answers) or take over any single
// conversation. Chat never changes attendance records.
//
// Admin escalation (added on top of the flow above, which stays as it was):
//  * @Admin mention — a student or teacher writes "@Admin"; the administrators
//    are alerted and may reply, but the conversation keeps going normally.
//  * Tap-In — the student or teacher asks an administrator to step in. While
//    the request waits (tapIn 'requested') the student, the teacher and the
//    assistant can't send. When an administrator accepts (tapIn 'active',
//    handledBy 'admin') they can mute/unmute the student and the teacher one
//    by one, and ending the intervention restores direct messaging.

import {
  AttendancePolicy,
  AttendanceStats,
  formatTime
} from './attendance';

export type ChatSender = 'student' | 'bot' | 'teacher' | 'admin';

export type ChatStatus = 'bot' | 'escalated';

export interface ChatDoc {
  id: string;
  studentUid: string;
  studentName: string;
  studentId: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  teacherUid: string;
  teacherName: string;
  status: ChatStatus;
  lastMessage: string;
  lastSender: ChatSender | '';
  lastMessageAt: Date | null;
  createdAt: Date | null;
  escalatedAt: Date | null;
  unreadStudent: number;
  unreadTeacher: number;
  // 'admin' while an administrator has taken over this conversation.
  handledBy: 'admin' | '';
  adminUid: string;
  adminName: string;
  unreadAdmin: number;
  // Tap-In: '' (none), 'requested' (waiting for an administrator), 'active' (accepted).
  tapIn: TapInState;
  tapInBy: 'student' | 'teacher' | '';
  tapInByName: string;
  tapInAt: Date | null;
  // Only apply while an administrator handles the chat (handledBy 'admin').
  // A plain "Take over" keeps its original behaviour: teacher muted, student not.
  mutedStudent: boolean;
  mutedTeacher: boolean;
  // Last time a student or teacher wrote @Admin.
  adminMentionedAt: Date | null;
}

export type TapInState = '' | 'requested' | 'active';

export interface ChatMessage {
  id: string;
  sender: ChatSender;
  senderName: string;
  text: string;
  // Quick replies offered with a bot message.
  chips: string[];
  createdAt: Date | null;
}

export function toChat(id: string, d: any): ChatDoc {
  return {
    id,
    studentUid: d.studentUid ?? '',
    studentName: d.studentName ?? '',
    studentId: d.studentId ?? '',
    subjectId: d.subjectId ?? '',
    subjectCode: d.subjectCode ?? '',
    subjectName: d.subjectName ?? '',
    teacherUid: d.teacherUid ?? '',
    teacherName: d.teacherName ?? '',
    status: d.status === 'escalated' ? 'escalated' : 'bot',
    lastMessage: d.lastMessage ?? '',
    lastSender: d.lastSender ?? '',
    lastMessageAt: d.lastMessageAt?.toDate?.() ?? null,
    createdAt: d.createdAt?.toDate?.() ?? null,
    escalatedAt: d.escalatedAt?.toDate?.() ?? null,
    unreadStudent: Number(d.unreadStudent) || 0,
    unreadTeacher: Number(d.unreadTeacher) || 0,
    handledBy: d.handledBy === 'admin' ? 'admin' : '',
    adminUid: d.adminUid ?? '',
    adminName: d.adminName ?? '',
    unreadAdmin: Number(d.unreadAdmin) || 0,
    tapIn: d.tapIn === 'requested' || d.tapIn === 'active' ? d.tapIn : '',
    tapInBy: d.tapInBy === 'student' || d.tapInBy === 'teacher' ? d.tapInBy : '',
    tapInByName: d.tapInByName ?? '',
    tapInAt: d.tapInAt?.toDate?.() ?? null,
    mutedStudent: d.mutedStudent === true,
    mutedTeacher: d.mutedTeacher !== false,
    adminMentionedAt: d.adminMentionedAt?.toDate?.() ?? null
  };
}

export function toChatMessage(id: string, d: any): ChatMessage {
  return {
    id,
    sender: d.sender === 'teacher' ? 'teacher' : d.sender === 'bot' ? 'bot' : d.sender === 'admin' ? 'admin' : 'student',
    senderName: d.senderName ?? '',
    text: d.text ?? '',
    chips: Array.isArray(d.chips) ? d.chips : [],
    createdAt: d.createdAt?.toDate?.() ?? null
  };
}

// ================= WHO REPLIES =================
// settings/chatSupport.botEnabled (default on) is the administrator's switch.

export type ChatHandler = 'bot' | 'teacher' | 'admin';

export function botEnabledFrom(d: any): boolean {
  return d?.botEnabled !== false;
}

// A takeover wins; a forwarded chat stays with its teacher; otherwise the
// assistant answers, or the administrator when the assistant is off.
export function chatHandler(chat: ChatDoc, botEnabled: boolean): ChatHandler {
  // A waiting Tap-In belongs to the administrators (the assistant stays silent).
  if (chat.handledBy === 'admin' || chat.tapIn === 'requested') return 'admin';
  if (chat.status === 'escalated') return 'teacher';
  return botEnabled ? 'bot' : 'admin';
}

// ================= ADMIN ESCALATION =================

// "@Admin" (any case) anywhere in a message.
export function mentionsAdmin(text: string): boolean {
  return /(^|\s)@admin\b/i.test(text);
}

// May this participant send a message right now? (firestore.rules enforces the same.)
export function canSend(chat: ChatDoc, role: 'student' | 'teacher' | 'admin'): boolean {
  if (role === 'admin') return chat.tapIn !== 'requested';
  if (chat.tapIn === 'requested') return false;
  if (chat.handledBy === 'admin') return role === 'student' ? !chat.mutedStudent : !chat.mutedTeacher;
  return true;
}

// Why the input is closed, for the student/teacher chat window.
export function pausedNote(chat: ChatDoc, role: 'student' | 'teacher'): string {
  if (chat.tapIn === 'requested') {
    return `${chat.tapInByName || 'A participant'} requested an administrator (Tap-In). Messaging is paused until an administrator joins.`;
  }
  if (chat.handledBy === 'admin') {
    return `${chat.adminName || 'An administrator'} has ${chat.tapIn === 'active' ? 'muted you in this intervention' : 'taken over this conversation'}. You can read it; ` +
      `you can reply again when ${chat.tapIn === 'active' ? 'you are unmuted or the intervention ends' : 'it is returned to you'}.`;
  }
  return '';
}

// Tap-In is for a student–teacher conversation that needs an administrator.
export function canRequestTapIn(chat: ChatDoc): boolean {
  return chat.status === 'escalated' && !!chat.teacherUid && !chat.tapIn && chat.handledBy !== 'admin';
}

// ================= AUTOMATED ASSISTANT =================
// Rule-based: it only states facts it can read (the student's own recorded
// attendance and the admin's attendance policy) and says so when it can't help.

export const BOT_NAME = 'Attendance Assistant (automated)';

export const CHIP_MY_ATTENDANCE = 'My attendance in this subject';
export const CHIP_LIMIT = 'Absence limit';
export const CHIP_LATE = 'Late rule';
export const CHIP_EXCUSED = 'Excused absences';
export const CHIP_TEACHER = 'Talk to my teacher';
export const CHIP_CHANGE_SUBJECT = 'Change subject';
export const CHIP_NO_SUBJECT = 'Not about a specific subject';

export const TOPIC_CHIPS = [CHIP_MY_ATTENDANCE, CHIP_LIMIT, CHIP_LATE, CHIP_EXCUSED, CHIP_TEACHER];

export interface BotSubject {
  id: string;
  code: string;
  name: string;
  teacherUid: string;
  teacherName: string;
}

export interface BotContext {
  chat: ChatDoc;
  studentFirstName: string;
  subjects: BotSubject[];
  policy: AttendancePolicy;
  // Recorded attendance for the chat's subject (null when no subject chosen).
  stats: AttendanceStats | null;
  recentLates: { date: string; arrivalTime: string }[];
  // Current absences in a row in the chat's subject (the drop rule).
  consecutive?: number;
}

export interface BotReply {
  text: string;
  chips: string[];
  // Subject the student picked in this message.
  subject?: BotSubject;
  // Clear the chat's subject.
  clearSubject?: boolean;
  escalate?: boolean;
}

export function botGreeting(firstName: string, subjects: BotSubject[]): BotReply {
  const name = firstName ? `Hi ${firstName}! ` : 'Hi! ';
  return {
    text: `${name}I'm the automated Attendance Assistant — a bot, not a person. I can explain the attendance policy, show your recorded attendance, or forward this chat to your teacher. Which subject is your question about?`,
    chips: [...subjects.map((s) => s.code), CHIP_NO_SUBJECT]
  };
}

function findSubject(text: string, subjects: BotSubject[]): BotSubject | undefined {
  const t = text.toLowerCase().replace(/\s+/g, '');
  return subjects.find((s) => t.includes(s.code.toLowerCase().replace(/\s+/g, '')))
    ?? subjects.find((s) => s.name && text.toLowerCase().includes(s.name.toLowerCase()));
}

const has = (t: string, words: string[]) => words.some((w) => t.includes(w));

export function botRespond(text: string, ctx: BotContext): BotReply {

  const t = text.trim().toLowerCase();
  const chat = ctx.chat;

  // ---- choosing / changing the subject ----
  if (t === CHIP_CHANGE_SUBJECT.toLowerCase()) {
    return { text: 'Sure — which subject?', chips: [...ctx.subjects.map((s) => s.code), CHIP_NO_SUBJECT], clearSubject: true };
  }

  const picked = findSubject(text, ctx.subjects);
  if (picked && picked.id !== chat.subjectId) {
    return {
      text: `Got it — ${picked.code} ${picked.name}${picked.teacherName ? ` (teacher: ${picked.teacherName})` : ''}. What would you like to know?`,
      chips: TOPIC_CHIPS,
      subject: picked
    };
  }

  if (!chat.subjectId && t === CHIP_NO_SUBJECT.toLowerCase()) {
    return {
      text: 'No problem. I can explain the attendance policy. For anything about a specific class or record, pick the subject so I can connect you to the right teacher.',
      chips: [CHIP_LIMIT, CHIP_LATE, CHIP_EXCUSED, ...ctx.subjects.map((s) => s.code)]
    };
  }

  const policy = ctx.policy;
  const subjectLabel = chat.subjectCode ? `${chat.subjectCode}` : 'your subjects';

  // ---- policy answers (from settings/attendancePolicy) ----
  if (t === CHIP_LIMIT.toLowerCase() || has(t, ['limit', 'drop', 'dropped', 'allowed', 'fail', 'policy'])) {
    return {
      text: `School policy: you are warned after ${policy.warningAt} absences in a row in a subject, and automatically dropped after ${policy.absenceLimit} absences in a row. ` +
        `Attending a class (Present or Late) resets the count to zero; Excused absences don't count. The administrator finalizes the removal of a dropped student.`,
      chips: chat.subjectId ? [CHIP_MY_ATTENDANCE, CHIP_TEACHER] : [...ctx.subjects.map((s) => s.code)]
    };
  }

  if (t === CHIP_LATE.toLowerCase() || has(t, ['late', 'tardy', 'tardiness'])) {
    const threshold = policy.lateThresholdPercent
      ? `You're recorded Late only if you arrive at least ${policy.lateThresholdPercent}% of the scheduled class time after it starts.`
      : 'Any arrival after the scheduled start can be recorded as Late.';
    const conversion = policy.lateToAbsence
      ? ` Also, ${policy.latesPerAbsence} consecutive lates in the same subject may be counted as 1 absence (your teacher confirms each one).`
      : '';
    const recent = ctx.recentLates.length
      ? ` Your recorded lates in ${subjectLabel}: ${ctx.recentLates.map((l) => `${l.date}${l.arrivalTime ? ' (' + formatTime(l.arrivalTime) + ')' : ''}`).join(', ')}.`
      : '';
    return { text: threshold + conversion + recent, chips: chat.subjectId ? [CHIP_MY_ATTENDANCE, CHIP_TEACHER] : TOPIC_CHIPS.slice(1) };
  }

  if (t === CHIP_EXCUSED.toLowerCase() || has(t, ['excuse', 'excused', 'sick', 'medical', 'emergency', 'certificate'])) {
    return {
      text: 'Excused absences are recorded by your teacher and are not counted toward the absence limit. ' +
        'If you missed class for a valid reason, your teacher decides whether to mark it Excused — usually with supporting documents. Would you like me to forward this chat to your teacher?',
      chips: chat.subjectId ? [CHIP_TEACHER, CHIP_MY_ATTENDANCE] : ctx.subjects.map((s) => s.code)
    };
  }

  // ---- the student's own recorded attendance ----
  if (t === CHIP_MY_ATTENDANCE.toLowerCase() || has(t, ['my attendance', 'summary', 'absent', 'absences', 'record', 'present', 'how am i'])) {
    if (!chat.subjectId || !ctx.stats) {
      return { text: 'Which subject should I check?', chips: ctx.subjects.map((s) => s.code) };
    }
    const s = ctx.stats;
    if (!s.total) {
      return { text: `Your teacher hasn't recorded any attendance for you in ${chat.subjectCode} yet.`, chips: [CHIP_LIMIT, CHIP_TEACHER] };
    }
    const inRow = ctx.consecutive ?? 0;
    const remaining = Math.max(policy.absenceLimit - inRow, 0);
    return {
      text: `Recorded so far in ${chat.subjectCode}: ${s.present} present, ${s.late} late, ${s.absent} absent, ${s.excused} excused ` +
        `(${s.rate}% attendance). You have ${inRow} absence${inRow === 1 ? '' : 's'} in a row now` +
        (remaining ? ` — ${remaining} more in a row and you will be dropped. ` : ` and have reached the drop limit. `) +
        `If a record looks wrong, use Submit Report on the subject card, or I can forward this chat to your teacher.`,
      chips: [CHIP_TEACHER, CHIP_LIMIT]
    };
  }

  // ---- hand over to a person ----
  if (t === CHIP_TEACHER.toLowerCase() || has(t, ['teacher', 'professor', 'prof', 'human', 'person', 'talk to', 'speak', 'help me'])) {
    if (!chat.subjectId) {
      return { text: 'Which subject is this about? I\'ll forward the chat to that subject\'s teacher.', chips: ctx.subjects.map((s) => s.code) };
    }
    const subject = ctx.subjects.find((s) => s.id === chat.subjectId);
    if (!subject?.teacherUid) {
      return { text: `No teacher is assigned to ${chat.subjectCode} yet, so I can't forward this chat. Please contact the school office.`, chips: [CHIP_CHANGE_SUBJECT] };
    }
    return {
      text: `I've forwarded this conversation to ${subject.teacherName}. They'll reply here in this chat — you'll get a notification. You can keep adding details below.`,
      chips: [],
      escalate: true
    };
  }

  if (has(t, ['thank', 'thanks', 'ok', 'okay'])) {
    return { text: 'You\'re welcome! Anything else?', chips: chat.subjectId ? TOPIC_CHIPS : ctx.subjects.map((s) => s.code) };
  }

  // ---- don't guess ----
  return {
    text: `I'm an automated assistant and I'm not sure how to answer that. I can explain the absence limit, the Late rule or excused absences, show your recorded attendance${chat.subjectId ? '' : ' (after you pick a subject)'}, or forward this chat to your teacher.`,
    chips: chat.subjectId ? TOPIC_CHIPS : [...ctx.subjects.map((s) => s.code), CHIP_LIMIT]
  };

}

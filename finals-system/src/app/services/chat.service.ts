import { Injectable, inject, EnvironmentInjector, runInInjectionContext } from '@angular/core';

import {
  Firestore,
  collection,
  doc,
  onSnapshot,
  query,
  where,
  orderBy,
  writeBatch,
  updateDoc,
  setDoc,
  serverTimestamp,
  increment
} from '@angular/fire/firestore';

import { ChatDoc, ChatMessage, ChatSender, botEnabledFrom, toChat, toChatMessage } from '../shared/chat';

// Shared Firestore access for Chat Support (student, teacher and admin dashboards).
@Injectable({ providedIn: 'root' })
export class ChatService {

  private injector = inject(EnvironmentInjector);
  private firestore = inject(Firestore);

  private run<T>(fn: () => T): T {
    return runInInjectionContext(this.injector, fn);
  }

  // ---------- live lists ----------

  private watch(q: any, cb: (chats: ChatDoc[]) => void, onError?: (e: any) => void): () => void {
    return this.run(() => onSnapshot(q, (snap: any) => {
      cb(snap.docs
        .map((d: any) => toChat(d.id, d.data()))
        .sort((a: ChatDoc, b: ChatDoc) => (b.lastMessageAt?.getTime() ?? Date.now()) - (a.lastMessageAt?.getTime() ?? Date.now())));
    }, (e: any) => { console.error('CHATS ERROR:', e); onError?.(e); })) as () => void;
  }

  watchStudentChats(uid: string, cb: (chats: ChatDoc[]) => void, onError?: (e: any) => void) {
    return this.watch(this.run(() => query(collection(this.firestore, 'chats'), where('studentUid', '==', uid))), cb, onError);
  }

  watchTeacherChats(uid: string, cb: (chats: ChatDoc[]) => void, onError?: (e: any) => void) {
    return this.watch(this.run(() => query(collection(this.firestore, 'chats'), where('teacherUid', '==', uid))), cb, onError);
  }

  watchAllChats(cb: (chats: ChatDoc[]) => void, onError?: (e: any) => void) {
    return this.watch(this.run(() => collection(this.firestore, 'chats')), cb, onError);
  }

  watchMessages(chatId: string, cb: (messages: ChatMessage[]) => void): () => void {
    return this.run(() => onSnapshot(
      query(collection(this.firestore, 'chats', chatId, 'messages'), orderBy('createdAt', 'asc')),
      (snap) => cb(snap.docs.map((d) => toChatMessage(d.id, d.data()))),
      (e) => console.error('CHAT MESSAGES ERROR:', e)
    ));
  }

  // settings/chatSupport: is the automated assistant on?
  watchBotEnabled(cb: (enabled: boolean) => void): () => void {
    return this.run(() => onSnapshot(
      doc(this.firestore, 'settings', 'chatSupport'),
      (snap) => cb(botEnabledFrom(snap.exists() ? snap.data() : null)),
      (e) => console.error('CHAT SETTINGS ERROR:', e)
    ));
  }

  setBotEnabled(enabled: boolean, adminUid: string): Promise<void> {
    return this.run(() => setDoc(doc(this.firestore, 'settings', 'chatSupport'),
      { botEnabled: enabled, updatedBy: adminUid, updatedAt: serverTimestamp() }, { merge: true }));
  }

  // ---------- writes ----------

  // New conversation for the signed-in student, opened with the assistant's greeting
  // (no greeting while the assistant is switched off).
  async createChat(student: { uid: string; name: string; studentId: string }, greeting: { text: string; chips: string[] } | null, botName: string): Promise<string> {
    return this.run(async () => {
      const chatRef = doc(collection(this.firestore, 'chats'));
      const batch = writeBatch(this.firestore);
      batch.set(chatRef, {
        studentUid: student.uid,
        studentName: student.name,
        studentId: student.studentId,
        subjectId: '',
        subjectCode: '',
        subjectName: '',
        teacherUid: '',
        teacherName: '',
        status: 'bot',
        lastMessage: greeting?.text ?? '',
        lastSender: greeting ? 'bot' : '',
        lastMessageAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        unreadStudent: 0,
        unreadTeacher: 0,
        unreadAdmin: 0
      });
      if (greeting) {
        batch.set(doc(collection(this.firestore, 'chats', chatRef.id, 'messages')), {
          sender: 'bot', senderUid: student.uid, senderName: botName,
          text: greeting.text, chips: greeting.chips, createdAt: serverTimestamp()
        });
      }
      await batch.commit();
      return chatRef.id;
    });
  }

  // Adds one or more messages and updates the conversation summary atomically.
  async post(
    chatId: string,
    senderUid: string,
    messages: { sender: ChatSender; senderName: string; text: string; chips?: string[] }[],
    chatUpdate: Record<string, any> = {}
  ): Promise<void> {
    return this.run(async () => {
      const batch = writeBatch(this.firestore);
      for (const m of messages) {
        batch.set(doc(collection(this.firestore, 'chats', chatId, 'messages')), {
          sender: m.sender,
          senderUid,
          senderName: m.senderName,
          text: m.text,
          chips: m.chips ?? [],
          createdAt: serverTimestamp()
        });
      }
      const last = messages[messages.length - 1];
      batch.update(doc(this.firestore, 'chats', chatId), {
        ...chatUpdate,
        lastMessage: last.text.slice(0, 200),
        lastSender: last.sender,
        lastMessageAt: serverTimestamp()
      });
      await batch.commit();
    });
  }

  // Tap-In: the student or teacher asks an administrator to step in. Posts the
  // request into the thread and pauses messaging (see canSend in shared/chat.ts).
  async requestTapIn(chat: ChatDoc, by: 'student' | 'teacher', uid: string, name: string, reason: string): Promise<void> {
    const text = `🚨 Tap-In requested — ${name} asked an administrator to step in.` + (reason.trim() ? `\nReason: ${reason.trim()}` : '');
    await this.post(chat.id, uid, [{ sender: by, senderName: name, text }], {
      tapIn: 'requested',
      tapInBy: by,
      tapInByName: name,
      tapInAt: serverTimestamp(),
      unreadAdmin: increment(1),
      ...(by === 'student' ? { unreadTeacher: increment(1) } : { unreadStudent: increment(1) })
    });
    await this.logForAdmin(uid, name, chat.id,
      `Tap-In requested by ${name} (${by}) — ${chat.studentName} (${chat.studentId}) with ${chat.teacherName || 'teacher'}, ${chat.subjectCode}. Messaging is paused until an administrator accepts.`);
  }

  // Extra chat-summary fields for a student/teacher message that writes @Admin.
  mentionUpdate(): Record<string, any> {
    return { adminMentionedAt: serverTimestamp(), unreadAdmin: increment(1) };
  }

  unreadIncrement(by = 1) {
    return increment(by);
  }

  markRead(chatId: string, field: 'unreadStudent' | 'unreadTeacher' | 'unreadAdmin'): Promise<void> {
    return this.run(() => updateDoc(doc(this.firestore, 'chats', chatId), { [field]: 0 }));
  }

  // One bell notification per chat per recipient (fixed ID): new activity marks it
  // unread again instead of stacking duplicates. Failures never block the message.
  async notify(id: string, data: Record<string, any>): Promise<void> {
    try {
      await this.run(async () => {
        const batch = writeBatch(this.firestore);
        batch.set(doc(this.firestore, 'notifications', id), { ...data, read: false, createdAt: serverTimestamp() });
        await batch.commit();
      });
    } catch (e) {
      console.error('CHAT NOTIFICATION ERROR:', e);
    }
  }

  // Keeps the administrator informed through the admin activity bell.
  async logForAdmin(actorUid: string, actorName: string, chatId: string, message: string): Promise<void> {
    try {
      await this.run(async () => {
        const batch = writeBatch(this.firestore);
        batch.set(doc(collection(this.firestore, 'adminActivity')), {
          type: 'chat', message, chatId, actorUid, actorName, readBy: [], createdAt: serverTimestamp()
        });
        await batch.commit();
      });
    } catch (e) {
      console.error('CHAT ADMIN LOG ERROR:', e);
    }
  }

}

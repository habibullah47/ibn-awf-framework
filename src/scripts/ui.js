export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const lessons = JSON.parse($('#lesson-manifest').textContent);
export const lessonById = new Map(lessons.map(lesson => [lesson.id, lesson]));
export const base = document.body.dataset.base;
export const colors = { yellow: 'হলুদ', green: 'সবুজ', blue: 'নীল', pink: 'গোলাপি' };
export const number = new Intl.NumberFormat('bn-BD');
const shortDate = new Intl.DateTimeFormat('bn-BD', { dateStyle: 'medium', timeZone: 'Asia/Dhaka' });
let toastTimer;

export function announce(message) {
  const toast = $('[data-status]');
  clearTimeout(toastTimer);
  toast.textContent = message;
  toastTimer = setTimeout(() => { toast.textContent = ''; }, 4800);
}

export function errorMessage(error) {
  if (error?.name === 'CloudStudyInputError') return error.message;
  return error?.name === 'ConflictError'
    ? 'অন্য ট্যাবে তথ্যটি বদলেছে। তোমার লেখা কপি করে পাতা আবার খোলো।'
    : 'সংরক্ষণ করা যায়নি। আবার চেষ্টা করো।';
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function button(text, handler, variant = 'neutral') {
  const node = el('button', `button ${variant}`, text);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

export function anchor(text, href, className = 'text-link') {
  const node = el('a', className, text);
  node.href = href;
  return node;
}

export function readComplete(progress, lesson) {
  return Boolean(progress?.readAt && progress.readVersion === lesson.contentRevision);
}

export function contextLabel(record) {
  const lesson = lessonById.get(record.lessonId);
  const section = lesson?.sections.find(section => section.id === record.sectionId);
  return [lesson?.title ?? 'পাঠটি পাওয়া যায়নি', section?.title].filter(Boolean).join(' · ');
}

export function recordLink(record) {
  const lesson = lessonById.get(record.lessonId);
  if (!lesson) return null;
  const target = record.highlightId ? `saved-${record.highlightId}`
    : record.sectionId || 'lesson-start';
  return `${lesson.href}#${encodeURIComponent(target)}`;
}

export function formatDate(value) {
  return shortDate.format(new Date(value));
}

export function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = anchor('', url);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

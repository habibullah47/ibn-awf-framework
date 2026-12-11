import { createBackup, getStudyState, parseBackup, restoreBackup, saveStudyPreferences, subscribeStudyChanges } from './storage.js';
import { setupReader } from './reader.js';
import { setupNotes, setupSaved } from './records.js';
import { setupAccount } from './account-ui.js';
import { setupDashboard, setupVolumePicker } from './dashboard.js';
import { setupAssessment, setupReview } from './assessment.js';
import { defaultStudyTimezone, studyTimezone } from '../lib/study-scoring.mjs';
import { $, $$, announce, download, el, errorMessage, lessons, number, readComplete } from './ui.js';

function preference(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(`ibn-awf:${key}`);
    if (value === 'system') localStorage.removeItem(`ibn-awf:${key}`);
    else localStorage.setItem(`ibn-awf:${key}`, value);
  } catch { return null; }
}

const sidebarToggle = $('[data-sidebar-toggle]');

function showSidebar(expanded) {
  if (expanded) delete document.documentElement.dataset.sidebar;
  else document.documentElement.dataset.sidebar = 'collapsed';

  const label = expanded ? 'সাইডবার গুটিয়ে নাও' : 'সাইডবার খোলো';
  sidebarToggle.setAttribute('aria-expanded', String(expanded));
  sidebarToggle.setAttribute('aria-label', label);
  sidebarToggle.title = label;
}

showSidebar(document.documentElement.dataset.sidebar !== 'collapsed');
sidebarToggle.hidden = false;
sidebarToggle.addEventListener('click', () => {
  const expanded = sidebarToggle.getAttribute('aria-expanded') === 'false';
  showSidebar(expanded);
  preference('sidebar', expanded ? 'expanded' : 'collapsed');
});
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    const saved = preference('sidebar');
    if (saved) showSidebar(saved === 'expanded');
  }
});

function setTheme(value) {
  if (value === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
  preference('theme', value);
}

const theme = $('[data-theme-toggle]');
const themeSelect = $('[data-theme-select]');
theme.hidden = false;
theme.addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme === 'dark'
    || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  const next = dark ? 'light' : 'dark';
  setTheme(next);
  if (themeSelect) themeSelect.value = next;
});
if (themeSelect) {
  themeSelect.disabled = false;
  themeSelect.value = preference('theme') ?? 'system';
  themeSelect.addEventListener('change', () => setTheme(themeSelect.value));
}
const size = $('[data-reader-size]');
const readerSize = preference('reader-size') ?? 'regular';
document.documentElement.dataset.readerSize = readerSize;
if (size) {
  size.disabled = false;
  size.value = readerSize;
  size.addEventListener('change', () => {
    document.documentElement.dataset.readerSize = size.value;
    preference('reader-size', size.value);
  });
}

const date = $('[data-date]');
function renderDate(timeZone) {
  if (date) {
    date.textContent = new Intl.DateTimeFormat('bn-BD', {
      weekday: 'long', day: 'numeric', month: 'long', timeZone,
    }).format(new Date());
    date.hidden = false;
  }
}
renderDate(defaultStudyTimezone);

const library = $('[data-library-search]');
if (library) {
  library.hidden = false;
  $('input', library).addEventListener('input', event => {
    const query = event.target.value.normalize('NFC').toLocaleLowerCase().trim();
    const cards = $$('[data-library-card]');
    for (const card of cards) card.hidden = !card.dataset.search.normalize('NFC').toLocaleLowerCase().includes(query);
    $('[data-library-empty]').hidden = cards.some(card => !card.hidden);
  });
}

const page = document.body.dataset.page;
const storageError = $('[data-storage-error]');
let state;
let renderPage;
let sequence = 0;

function renderLibrary(snapshot) {
  const progress = new Map(snapshot.lessonProgress.map(item => [item.lessonId, item]));
  for (const indicator of $$('[data-reading-status]')) {
    const item = progress.get(indicator.dataset.readingStatus);
    const lesson = lessons.find(lesson => lesson.id === indicator.dataset.readingStatus);
    indicator.textContent = readComplete(item, lesson) ? 'পড়া শেষ' : item ? 'পড়া চলছে' : '';
  }
}

function setupSettings() {
  const file = $('[data-backup-file]');
  const message = $('[data-backup-error]');
  const dialog = $('#restore-dialog');
  const confirm = $('[data-restore-confirm]');
  const restoreError = $('[data-restore-error]');
  const timezoneForm = $('[data-study-timezone-form]');
  const timezone = $('input', timezoneForm);
  const timezoneError = $('[data-study-timezone-error]');
  const saveTimezone = $('button', timezoneForm);
  let backup;
  timezone.value = defaultStudyTimezone;
  timezoneForm.addEventListener('submit', async event => {
    event.preventDefault();
    timezoneError.hidden = true;
    saveTimezone.disabled = true;
    const next = timezone.value.trim();
    try {
      new Intl.DateTimeFormat('en', { timeZone: next });
      await saveStudyPreferences({ timezone: next });
      timezone.value = next;
      await refresh();
      announce('রিভিউর সময় অঞ্চল সেভ হয়েছে।');
    } catch (error) {
      timezoneError.textContent = error instanceof RangeError || error instanceof TypeError
        ? 'Asia/Dhaka-এর মতো পরিচিত একটি সময় অঞ্চলের নাম দাও।'
        : errorMessage(error);
      timezoneError.hidden = false;
    } finally { saveTimezone.disabled = false; }
  });
  $('[data-close-dialog]', dialog).addEventListener('click', () => dialog.close());
  for (const exporter of $$('[data-backup-download]')) {
    exporter.addEventListener('click', async () => {
      try {
        const data = await createBackup();
        download(`ibn-awf-backup-${data.exportedAt.slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
        announce('ব্যাকআপ ডাউনলোড হয়েছে।');
      } catch (error) { announce(errorMessage(error)); }
    });
  }
  file.addEventListener('change', async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    message.hidden = true;
    restoreError.hidden = true;
    try {
      if (selected.size > 10 * 1024 * 1024) throw new TypeError('ব্যাকআপ ফাইল ১০ MiB-এর চেয়ে বড়।');
      backup = parseBackup(await selected.text());
      const table = el('table', 'restore-table');
      const rows = [
        ['তথ্য', 'বর্তমান', 'ব্যাকআপে'], ['হাইলাইট', 'highlights'], ['বুকমার্ক', 'bookmarks'],
        ['নোট', 'notes'], ['পাঠের অগ্রগতি', 'lessonProgress'],
        ['স্টাডি সেটিংস', 'studySettings'], ['অধ্যায় যাচাই', 'assessmentAttempts'],
        ['রিকল কার্ড', 'reviewCards'], ['রিকল ইতিহাস', 'reviewEvents'],
      ];
      rows.forEach(([label, key, incoming], index) => {
        const row = el('tr');
        const tag = index ? 'td' : 'th';
        row.append(el(tag, '', label),
          el(tag, '', index ? number.format(state[key].length) : key),
          el(tag, '', index ? number.format(backup.stores[key].length) : incoming));
        table.append(row);
      });
      $('[data-restore-counts]').replaceChildren(table);
      dialog.showModal();
    } catch (error) {
      message.textContent = error instanceof SyntaxError ? 'ব্যাকআপটি সঠিক JSON ফাইল নয়।' : error.message;
      message.hidden = false;
    }
  });
  confirm.addEventListener('click', async () => {
    confirm.disabled = true;
    try {
      await restoreBackup(backup);
      await refresh();
      dialog.close();
      announce('ব্যাকআপ পুনরুদ্ধার হয়েছে।');
    } catch (error) {
      restoreError.textContent = errorMessage(error);
      restoreError.hidden = false;
    } finally { confirm.disabled = false; }
  });
  return snapshot => {
    if (document.activeElement !== timezone) timezone.value = studyTimezone(snapshot);
  };
}

const renderVolumePicker = setupVolumePicker(refresh);

async function refresh() {
  const revision = ++sequence;
  try {
    const snapshot = await getStudyState();
    if (revision !== sequence) return;
    state = snapshot;
    storageError.hidden = true;
    for (const control of $$('[data-personal]')) control.hidden = false;
    renderDate(studyTimezone(snapshot));
    renderVolumePicker?.(snapshot);
    renderPage?.(snapshot);
  } catch (error) {
    if (revision !== sequence) return;
    storageError.textContent = document.documentElement.dataset.studyAccount === 'signed-in'
      ? 'ক্লাউডের নোট ও হাইলাইট খোলা যায়নি। ইন্টারনেট সংযোগ দেখে পাতা আবার খোলো।'
      : 'এই ব্রাউজারে স্টাডি ডেটা খোলা যায়নি। স্টোরেজ চালু করে পাতা আবার খোলো।';
    storageError.hidden = false;
    console.error(error);
  }
}

setupAccount();
if (page === 'reader') renderPage = setupReader(refresh);
if (page === 'saved') renderPage = setupSaved(refresh);
if (page === 'notes') renderPage = setupNotes(refresh);
if (page === 'home' || page === 'today') renderPage = setupDashboard(refresh);
if (page === 'assessment') renderPage = setupAssessment(refresh);
if (page === 'review') renderPage = setupReview(refresh);
if (page === 'library') renderPage = renderLibrary;
if (page === 'settings') renderPage = setupSettings();
if (renderPage) {
  void refresh();
  subscribeStudyChanges(refresh);
  window.addEventListener('pageshow', event => { if (event.persisted) void refresh(); });
}

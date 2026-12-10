import { deleteBookmark, deleteHighlight, deleteNote, saveHighlight } from './storage.js';
import { resolveHighlight } from './annotations.js';
import { publicAnnotationsEnabled, publishPublicAnnotation } from './public-annotations.js';
import { noteEditor } from './notes.js';
import {
  $, anchor, announce, button, colors, contextLabel, download, el, errorMessage,
  formatDate, lessonById, recordLink,
} from './ui.js';

const normalize = text => text.normalize('NFC').toLocaleLowerCase().trim();

function empty(list, heading, detail) {
  const panel = el('div', 'empty-panel');
  panel.append(el('h2', '', heading), el('p', '', detail));
  list.append(panel);
}

export function setupSaved(refresh) {
  const list = $('[data-saved-list]');
  const search = $('[data-saved-search]');
  const type = $('[data-saved-type]');
  const sort = $('[data-saved-sort]');
  const lessonDocuments = new Map();
  let state;
  let renderVersion = 0;

  async function getArticle(lesson) {
    if (!lessonDocuments.has(lesson.id)) {
      const request = fetch(lesson.href, { credentials: 'same-origin' }).then(async response => {
        if (!response.ok) throw new Error('Lesson unavailable');
        const html = new DOMParser().parseFromString(await response.text(), 'text/html');
        return $('[data-reader-body]', html);
      }).catch(() => {
        lessonDocuments.delete(lesson.id);
        return null;
      });
      lessonDocuments.set(lesson.id, request);
    }
    return lessonDocuments.get(lesson.id);
  }

  async function change(work, message) {
    try {
      await work();
      await refresh();
      announce(message);
    } catch (error) { announce(errorMessage(error)); }
  }

  function render() {
    if (!state) return;
    const version = ++renderVersion;
    const query = normalize(search.value);
    const records = [
      ...state.highlights.map(item => ({ item, kind: 'highlight' })),
      ...state.bookmarks.map(item => ({ item, kind: 'bookmark' })),
    ];
    const filtered = records.filter(({ item, kind }) => (type.value === 'all' || type.value === kind)
      && normalize(`${contextLabel(item)} ${lessonById.get(item.lessonId)?.title ?? ''} ${item.excerpt ?? ''}`).includes(query));
    filtered.sort((a, b) => (sort.value === 'new' ? -1 : 1) * a.item.createdAt.localeCompare(b.item.createdAt));
    list.replaceChildren();
    if (!filtered.length) {
      if (records.length) empty(list, 'কিছু মেলেনি', 'অন্য শব্দ বা ফিল্টার দিয়ে আবার খোঁজো।');
      else empty(list, 'এখনো কিছু সেভ করা হয়নি', 'পাঠে হাইলাইট বা বুকমার্ক করলে এখানে দেখা যাবে।');
    }
    for (const { item, kind } of filtered) {
      const lesson = lessonById.get(item.lessonId);
      const isHighlight = kind === 'highlight';
      const lookup = isHighlight ? { ...item, highlightId: item.id, sectionId: item.segments[0]?.sectionId } : item;
      const actions = el('div', 'record-actions');
      const card = el('article', 'record-card');
      const header = el('div', 'record-heading');
      const left = el('div', 'record-labels');
      const chip = el('span', 'record-type', isHighlight ? colors[item.color] : item.target === 'section' ? 'সেকশন বুকমার্ক' : 'পাঠের বুকমার্ক');
      if (isHighlight) chip.dataset.color = item.color;
      left.append(chip, el('span', 'muted', formatDate(item.createdAt)));
      header.append(left);
      const link = recordLink(lookup);
      if (link) actions.append(anchor('পাঠে ফিরে যাও', link, 'button primary'));
      if (isHighlight) {
        const colorLabel = el('label', 'select-field');
        const colorSelect = el('select');
        colorSelect.setAttribute('aria-label', 'হাইলাইটের রং বদলাও');
        for (const [value, label] of Object.entries(colors)) {
          const option = el('option', '', label);
          option.value = value;
          option.selected = value === item.color;
          colorSelect.append(option);
        }
        colorSelect.addEventListener('change', () => {
          const color = colorSelect.value;
          colorSelect.disabled = true;
          void change(() => saveHighlight({ ...item, color }, item.revision), 'হাইলাইটের রং বদলেছে।').finally(() => {
            colorSelect.disabled = false;
            colorSelect.value = item.color;
          });
        });
        colorLabel.append(colorSelect);
        actions.append(colorLabel);
        if (publicAnnotationsEnabled && lesson) {
          const publish = button('সবার জন্য প্রকাশ', async () => {
            if (!window.confirm('বইয়ের যেকোনো পাঠক এই হাইলাইটটি দেখতে পারবে। প্রকাশ করবে?')) return;
            publish.disabled = true;
            try {
              await publishPublicAnnotation('highlight', item);
              announce('হাইলাইট সবার জন্য প্রকাশিত হয়েছে।');
            } catch (error) { announce(error.message); }
            finally { publish.disabled = false; }
          });
          actions.append(publish);
        }
        if (link) actions.append(anchor('নোট যোগ', `${link.split('#')[0]}?note=${encodeURIComponent(item.id)}#${link.split('#')[1]}`, 'button neutral'));
      }
      actions.append(button('সরাও', () => {
        if (!window.confirm(isHighlight ? 'হাইলাইট ও তার বুকমার্কটি সরাবে?' : 'বুকমার্কটি সরাবে?')) return;
        void change(() => isHighlight ? deleteHighlight(item.id, item.revision) : deleteBookmark(item.id),
          isHighlight ? 'হাইলাইট সরানো হয়েছে।' : 'বুকমার্ক সরানো হয়েছে।');
      }, 'quiet'));
      card.append(header, el('h2', '', contextLabel(lookup)));
      if (isHighlight) card.append(el('blockquote', 'record-quote', item.excerpt));
      if (!lesson) card.append(el('p', 'muted', 'পাঠটি বর্তমানে পাঠাগারে নেই।'));
      card.append(actions);
      list.append(card);
      if (isHighlight && lesson && item.contentRevision !== lesson.contentRevision) {
        void getArticle(lesson).then(article => {
          if (!article || version !== renderVersion) return;
          const { status } = resolveHighlight(article, item, lesson.contentRevision);
          if (status === 'matched') return;
          const message = el('p', 'record-warning', status === 'partial' ? 'অবস্থানের কিছু অংশ মিলেছে।' : 'অবস্থান মেলেনি।');
          card.insertBefore(message, actions);
          actions.append(anchor('নতুন অবস্থানে যুক্ত করো', `${lesson.href}?reattach=${encodeURIComponent(item.id)}#lesson-start`, 'button neutral'));
        });
      }
    }
  }

  search.addEventListener('input', render);
  type.addEventListener('change', render);
  sort.addEventListener('change', render);
  return next => { state = next; render(); };
}

export function setupNotes(refresh) {
  const list = $('[data-notes-list]');
  const search = $('[data-notes-search]');
  const exporter = $('[data-notes-export]');
  const editor = noteEditor(refresh);
  let state;

  function render() {
    if (!state) return;
    const query = normalize(search.value);
    const records = [...state.notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const filtered = records.filter(item => normalize(`${contextLabel(item)} ${item.title} ${item.bodyMarkdown}`).includes(query));
    exporter.disabled = !records.length;
    list.replaceChildren();
    if (!filtered.length) {
      if (records.length) empty(list, 'কোনো নোট মেলেনি', 'অন্য শব্দ দিয়ে আবার খোঁজো।');
      else empty(list, 'এখনো কোনো নোট নেই', 'যেকোনো পাঠ থেকে নোট যোগ করো।');
    }
    for (const note of filtered) {
      const card = el('article', 'record-card');
      const header = el('div', 'record-heading');
      header.append(el('span', 'muted', contextLabel(note)), el('span', 'muted', formatDate(note.updatedAt)));
      const actions = el('div', 'record-actions');
      const url = recordLink(note);
      if (url) actions.append(anchor('পাঠে যাও', url, 'button neutral'));
      actions.append(button('সম্পাদনা করো', () => editor.open(note)), button('সরাও', async () => {
        if (!window.confirm('নোটটি সরাবে?')) return;
        try {
          await deleteNote(note.id, note.revision);
          await refresh();
          announce('নোট সরানো হয়েছে।');
        } catch (error) { announce(errorMessage(error)); }
      }, 'quiet'));
      card.append(header, el('h2', '', note.title || 'শিরোনামহীন নোট'), el('p', 'note-preview', note.bodyMarkdown), actions);
      list.append(card);
    }
  }
  search.addEventListener('input', render);
  exporter.addEventListener('click', () => {
    const markdown = state.notes.map(note => `## ${(note.title || 'শিরোনামহীন নোট').replaceAll('\n', ' ')}\n\n${contextLabel(note)}\n\n${note.bodyMarkdown}\n`).join('\n');
    download('ibn-awf-notes.md', markdown, 'text/markdown;charset=utf-8');
    announce('নোট ডাউনলোড হয়েছে।');
  });
  return next => { state = next; render(); };
}

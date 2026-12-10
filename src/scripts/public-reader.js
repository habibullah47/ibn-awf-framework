import { resolveHighlight } from './annotations.js';
import {
  loadOlderPublicAnnotations,
  observePublicAnnotations,
  observePublicAuthor,
  publicAnnotationsEnabled,
  removePublicAnnotation,
} from './public-annotations.js';
import { $, $$, announce, button, colors, el, formatDate } from './ui.js';

export function setupPublicReader({ lesson, article, reader, onHighlights }) {
  const panel = $('[data-public-annotations]', reader);
  if (!panel || !publicAnnotationsEnabled) return;

  const heading = $('h2', panel);
  const list = $('[data-public-list]', panel);
  const status = $('[data-public-status]', panel);
  const more = $('[data-public-more]', panel);
  const retry = $('[data-public-retry]', panel);
  const sectionTitles = new Map(lesson.sections.map(section => [section.id, section.title]));
  const removing = new Set();
  let uid;
  let recent = [];
  let older = [];
  let cursor;
  let paginationVersion = 0;
  let loadingOlder = false;
  let unsubscribe;

  function scrollToSource(record) {
    const section = sectionTitles.has(record.sectionId) ? document.getElementById(record.sectionId) : null;
    let target = section ?? $('#lesson-start', reader);
    let position;
    if (record.kind === 'highlight') {
      const match = resolveHighlight(article, record, lesson.contentRevision);
      const range = match.ranges[0];
      if (range) {
        target = range.startContainer.parentElement?.closest('[data-block-id]') ?? target;
        position = range.getClientRects()[0]?.top;
      } else {
        announce('হাইলাইটের অবস্থান মেলেনি। পাঠের অংশটি দেখানো হচ্ছে।');
      }
    }
    if (position == null) target.scrollIntoView();
    else window.scrollTo(0, Math.max(0, window.scrollY + position - Math.min(195, window.innerHeight * 0.3)));
    if (!target.hasAttribute('tabindex')) {
      target.tabIndex = -1;
      target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
    }
    target.focus({ preventScroll: true });
  }

  async function remove(record, control) {
    if (!window.confirm('এই লেখাটি সবার জন্য প্রকাশিত তালিকা থেকে সরাবে?')) return;
    removing.add(record.id);
    control.disabled = true;
    try {
      await removePublicAnnotation(lesson.id, record.id);
      recent = recent.filter(item => item.id !== record.id);
      older = older.filter(item => item.id !== record.id);
      updateList();
      announce('প্রকাশনা সরানো হয়েছে।');
    } catch {
      announce('প্রকাশনা সরানো যায়নি। আবার চেষ্টা করো।');
    } finally {
      removing.delete(record.id);
      const card = [...list.children].find(item => item.dataset.publicRecord === record.id);
      const currentControl = card && $('[data-public-action="remove"]', card);
      if (currentControl) currentControl.disabled = false;
    }
  }

  function renderCard(record) {
    const card = el('article', 'record-card public-record');
    card.dataset.publicRecord = record.id;
    const label = el('span', 'record-type', record.kind === 'highlight'
      ? `${colors[record.color]} হাইলাইট` : 'নোট');
    if (record.kind === 'highlight') label.dataset.color = record.color;
    const header = el('div', 'record-heading public-record-heading');
    const context = sectionTitles.get(record.sectionId) ?? 'পুরো পাঠ';
    const time = el('time', 'muted', formatDate(record.createdAt));
    time.dateTime = record.createdAt;
    header.append(label, el('span', 'muted', context), time);
    card.append(header);

    if (record.kind === 'highlight') {
      card.append(el('blockquote', 'record-quote', record.excerpt));
    } else {
      if (record.title) card.append(el('h3', '', record.title));
      card.append(el('p', 'note-preview', record.bodyMarkdown));
    }

    const actions = el('div', 'record-actions');
    const jump = button('পাঠের অংশে যাও', () => scrollToSource(record));
    jump.dataset.publicAction = 'jump';
    actions.append(jump);
    if (uid && uid === record.ownerUid) {
      const removeButton = button('প্রকাশনা সরাও', () => { void remove(record, removeButton); }, 'quiet');
      removeButton.dataset.publicAction = 'remove';
      removeButton.disabled = removing.has(record.id);
      actions.append(removeButton);
    }
    card.append(actions);
    return card;
  }

  function renderRecords() {
    const focused = document.activeElement;
    const focusId = list.contains(focused) ? focused.closest('[data-public-record]')?.dataset.publicRecord : null;
    const records = [...recent, ...older];
    list.replaceChildren(...records.map(renderCard));
    if (focusId) {
      const card = [...list.children].find(item => item.dataset.publicRecord === focusId);
      const control = card && $$('[data-public-action]', card).find(item => item.dataset.publicAction === focused.dataset.publicAction);
      (control ?? heading).focus({ preventScroll: true });
    }
    return records;
  }

  function updateList() {
    const records = renderRecords();
    status.textContent = records.length ? '' : 'এই পাঠে এখনো কেউ হাইলাইট বা নোট প্রকাশ করেনি।';
    more.hidden = !cursor;
    more.disabled = loadingOlder;
    retry.hidden = true;
    onHighlights(records.filter(record => record.kind === 'highlight'));
  }

  function subscribe() {
    unsubscribe?.();
    status.textContent = 'প্রকাশিত লেখা লোড হচ্ছে…';
    retry.hidden = true;
    unsubscribe = observePublicAnnotations(lesson.id, page => {
      const boundaryChanged = recent.at(-1)?.id !== page.items.at(-1)?.id;
      if (boundaryChanged || !older.length) cursor = page.next;
      if (boundaryChanged) {
        older = [];
        paginationVersion += 1;
      }
      recent = page.items;
      updateList();
    }, () => {
      status.textContent = 'প্রকাশিত লেখা লোড করা যায়নি।';
      retry.hidden = false;
    });
  }

  more.addEventListener('click', async () => {
    if (!cursor || loadingOlder) return;
    const version = paginationVersion;
    loadingOlder = true;
    more.disabled = true;
    status.textContent = 'আরও লেখা লোড হচ্ছে…';
    try {
      const page = await loadOlderPublicAnnotations(lesson.id, cursor);
      if (version !== paginationVersion) return;
      const seen = new Set([...recent, ...older].map(record => record.id));
      older.push(...page.items.filter(record => !seen.has(record.id)));
      cursor = page.next;
      updateList();
    } catch {
      status.textContent = 'আগের প্রকাশনা লোড হয়নি। আবার চেষ্টা করো।';
    } finally {
      loadingOlder = false;
      more.disabled = false;
    }
  });

  retry.addEventListener('click', subscribe);
  observePublicAuthor(owner => {
    if (owner === uid) return;
    uid = owner;
    if (recent.length || older.length) renderRecords();
  });
  panel.hidden = false;
  subscribe();
}

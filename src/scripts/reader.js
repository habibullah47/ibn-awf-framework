import { captureSelection, paintHighlights, resolveHighlight } from './annotations.js';
import { saveHighlight, toggleBookmark, updateProgress } from './storage.js';
import { noteEditor } from './notes.js';
import { publicAnnotationsEnabled, publishPublicAnnotation } from './public-annotations.js';
import { setupPublicReader } from './public-reader.js';
import { $, $$, announce, anchor, button, el, errorMessage, lessonById, readComplete } from './ui.js';

export function setupReader(refresh) {
  const reader = $('[data-reader]');
  const article = $('[data-reader-body]', reader);
  const sections = $$('[data-section-id]', article);
  const lesson = lessonById.get(reader.dataset.reader);
  const markRead = $('[data-mark-read]', reader);
  const lessonBookmark = $('[data-reader-bookmark]', reader);
  const palette = $('#highlight-dialog', reader);
  const closePalette = $('[data-close-dialog]', palette);
  const shareHighlight = $('[data-publish-highlight]', palette);
  const selectionTools = $('[data-selection-tools]', reader);
  const note = noteEditor(refresh);
  const query = new URL(window.location.href).searchParams;
  let reattachId = query.get('reattach');
  const highlightNoteId = query.get('note');
  const sectionButtons = new Map();
  let state;
  let selection;
  let activeSection;
  let paletteSelection;
  let highlightSignature;
  let resolutions;
  let publicHighlights = [];
  let tracking = false;
  let sectionTimer;
  let pointerSelecting = false;

  function bookmarkId(sectionId) {
    return sectionId ? `section:${lesson.id}:${sectionId}` : `lesson:${lesson.id}`;
  }

  async function bookmark(sectionId) {
    try {
      const added = await toggleBookmark({
        id: bookmarkId(sectionId),
        lessonId: lesson.id,
        target: sectionId ? 'section' : 'lesson',
        sectionId,
        createdAt: new Date().toISOString(),
      });
      await refresh();
      announce(added ? 'বুকমার্ক যোগ হয়েছে।' : 'বুকমার্ক সরানো হয়েছে।');
    } catch (error) { announce(errorMessage(error)); }
  }

  function matchingHighlight(selected) {
    const key = segments => JSON.stringify(segments.map(({ blockId, start, end, exact }) => [blockId, start, end, exact]));
    const selectedKey = key(selected.segments);
    return state.highlights.find(item => item.lessonId === lesson.id && key(item.segments) === selectedKey);
  }

  function addNote(sectionId, selected) {
    if (selected && !sectionId) {
      const match = matchingHighlight(selected);
      const existing = match && state.notes.find(item => item.highlightId === match.id);
      note.open(existing ?? {
        lessonId: lesson.id,
        sectionId: selected.segments[0].sectionId,
        highlightId: match?.id,
        bodyMarkdown: match ? '' : `> ${selected.excerpt.replaceAll('\n', '\n> ')}\n\n`,
      }, selected.excerpt.slice(0, 140));
    } else {
      const existing = state.notes.find(item => item.lessonId === lesson.id && item.sectionId === sectionId && !item.highlightId);
      note.open(existing ?? { lessonId: lesson.id, sectionId });
    }
  }

  for (const section of sections) {
    const heading = $('h2', section);
    if (!heading) continue;
    const sectionId = section.dataset.sectionId;
    const actions = el('div', 'section-actions');
    actions.hidden = true;
    actions.dataset.personal = '';
    actions.dataset.studyUi = '';
    const save = button('সেকশন বুকমার্ক', () => { void bookmark(sectionId); });
    save.setAttribute('aria-label', `${heading.textContent} — সেকশন বুকমার্ক`);
    const add = button('সেকশন নোট', () => addNote(sectionId));
    add.setAttribute('aria-label', `${heading.textContent} — সেকশন নোট`);
    actions.append(save, add);
    for (const recall of $$('[data-recall-section]', reader)) {
      if (recall.dataset.recallSection === sectionId) actions.append(recall.content.cloneNode(true));
    }
    heading.after(actions);
    sectionButtons.set(sectionId, save);
  }

  function showPalette() {
    const selected = captureSelection(article) ?? selection;
    if (!selected) {
      announce('আগে পাঠের কিছু লেখা নির্বাচন করো।');
      return;
    }
    const previous = reattachId
      ? state.highlights.find(item => item.id === reattachId && item.lessonId === lesson.id)
      : matchingHighlight(selected);
    paletteSelection = { selected, previous };
    $('[data-palette-quote]', palette).textContent = selected.excerpt;
    $('[data-palette-error]', palette).hidden = true;
    shareHighlight.checked = false;
    for (const choice of $$('[data-palette-color]', palette)) {
      choice.setAttribute('aria-pressed', String(choice.dataset.paletteColor === previous?.color));
    }
    selectionTools.hidden = true;
    palette.showModal();
  }

  async function commitHighlight(color) {
    const { selected, previous } = paletteSelection;
    const controls = $$('[data-palette-color]', palette);
    for (const choice of controls) choice.disabled = true;
    shareHighlight.disabled = true;
    closePalette.disabled = true;
    $('[data-palette-error]', palette).hidden = true;
    try {
      const saved = await saveHighlight({
        ...previous,
        ...selected,
        id: previous?.id ?? crypto.randomUUID(),
        lessonId: lesson.id,
        contentRevision: lesson.contentRevision,
        color,
      }, previous?.revision ?? null);
      paletteSelection.previous = saved;
      if (publicAnnotationsEnabled && shareHighlight.checked) {
        await refresh();
        try {
          await publishPublicAnnotation('highlight', saved);
        } catch (error) {
          const status = $('[data-palette-error]', palette);
          status.textContent = `হাইলাইট ব্যক্তিগতভাবে সেভ হয়েছে। ${error.message}`;
          status.hidden = false;
          return;
        }
      }
      selection = undefined;
      window.getSelection()?.removeAllRanges();
      palette.close();
      if (reattachId) {
        const url = new URL(window.location.href);
        url.searchParams.delete('reattach');
        reattachId = null;
        history.replaceState(null, '', url);
        $('[data-reattach-notice]', reader)?.remove();
      }
      await refresh();
      announce(shareHighlight.checked ? 'হাইলাইট সবার জন্য প্রকাশিত হয়েছে।'
        : previous ? 'হাইলাইট আপডেট হয়েছে।' : 'হাইলাইট ও বুকমার্ক সংরক্ষিত হয়েছে।');
    } catch (error) {
      const status = $('[data-palette-error]', palette);
      status.textContent = errorMessage(error);
      status.hidden = false;
    }
    finally {
      shareHighlight.disabled = false;
      closePalette.disabled = false;
      for (const choice of controls) choice.disabled = false;
    }
  }

  function updateSelection() {
    const native = window.getSelection();
    const selected = captureSelection(article, native);
    if (selected) selection = selected;
    else if (native && !native.isCollapsed) selection = undefined;
    if (!selected || pointerSelecting || palette.open || !state || window.matchMedia('(pointer: coarse)').matches) {
      selectionTools.hidden = true;
      return;
    }
    const rect = native.getRangeAt(0).getBoundingClientRect();
    if (rect.bottom < 70 || rect.top > innerHeight) {
      selectionTools.hidden = true;
      return;
    }
    selectionTools.hidden = false;
    const width = selectionTools.offsetWidth;
    selectionTools.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`;
    selectionTools.style.top = `${Math.max(8, rect.top > 120 ? rect.top - 54 : rect.bottom + 8)}px`;
  }

  article.addEventListener('pointerdown', () => {
    pointerSelecting = true;
    selection = undefined;
    selectionTools.hidden = true;
  });
  document.addEventListener('pointerup', () => {
    if (!pointerSelecting) return;
    pointerSelecting = false;
    requestAnimationFrame(updateSelection);
  });
  document.addEventListener('pointercancel', () => { pointerSelecting = false; });
  document.addEventListener('selectionchange', updateSelection);
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('[data-reader-body], [data-open-palette], [data-reader-note], #highlight-dialog')) {
      selection = undefined;
      selectionTools.hidden = true;
    }
    if (event.target.closest('[data-open-palette], [data-reader-note]') && event.pointerType === 'mouse') {
      event.preventDefault();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'h' && state && !palette.open && !$('#note-dialog').open) {
      event.preventDefault();
      showPalette();
    }
  });
  for (const open of $$('[data-open-palette]', reader)) open.addEventListener('click', showPalette);
  for (const add of $$('[data-reader-note]', reader)) add.addEventListener('click', () => {
    const selected = captureSelection(article) ?? selection;
    selection = undefined;
    selectionTools.hidden = true;
    addNote(undefined, selected);
  });
  for (const choice of $$('[data-palette-color]', palette)) {
    choice.addEventListener('click', () => { void commitHighlight(choice.dataset.paletteColor); });
  }
  closePalette.addEventListener('click', () => palette.close());
  palette.addEventListener('cancel', event => {
    if (closePalette.disabled) event.preventDefault();
  });
  lessonBookmark.addEventListener('click', () => { void bookmark(); });
  markRead.addEventListener('click', async () => {
    markRead.disabled = true;
    const done = readComplete(state.lessonProgress.find(item => item.lessonId === lesson.id), lesson);
    try {
      await updateProgress(lesson.id, done
        ? { readAt: null, readVersion: null }
        : { readAt: new Date().toISOString(), readVersion: lesson.contentRevision });
      await refresh();
      announce(done ? 'পড়া শেষের চিহ্ন সরানো হয়েছে।' : 'পাঠটি পড়া শেষ হিসেবে চিহ্নিত হয়েছে।');
    } catch (error) { announce(errorMessage(error)); }
    finally { markRead.disabled = false; }
  });

  function selectSection(sectionId) {
    activeSection = sectionId;
    for (const link of $$('[data-toc-link]', reader)) {
      if (link.dataset.tocLink === sectionId) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  }

  function storeSection(sectionId) {
    if (!sectionId || activeSection === sectionId) return;
    selectSection(sectionId);
    window.clearTimeout(sectionTimer);
    const lastVisitedAt = new Date().toISOString();
    sectionTimer = setTimeout(() => {
      updateProgress(lesson.id, { lastSectionId: sectionId, lastVisitedAt })
        .catch(error => announce(errorMessage(error)));
    }, 100);
  }

  function trackScroll() {
    selectionTools.hidden = true;
    if (!tracking || !sections.length) return;
    const current = sections.findLast(section => section.getBoundingClientRect().top <= Math.min(235, innerHeight * 0.37));
    storeSection((current ?? sections[0]).dataset.sectionId);
  }

  function scrollToRange(range) {
    const y = range.getClientRects()[0]?.top;
    if (y != null) window.scrollTo(0, Math.max(0, window.scrollY + y - Math.min(195, innerHeight * 0.3)));
  }

  function followLocation(allowResume) {
    let hash;
    try { hash = decodeURIComponent(location.hash.slice(1)); } catch { hash = ''; }
    const progress = state.lessonProgress.find(item => item.lessonId === lesson.id);
    let targetSection;
    if (hash.startsWith('saved-')) {
      const highlight = state.highlights.find(item => item.id === hash.slice(6) && item.lessonId === lesson.id);
      const match = highlight && (resolutions.get(highlight.id) ?? resolveHighlight(article, highlight, lesson.contentRevision));
      if (match?.ranges.length) {
        scrollToRange(match.ranges[0]);
        const firstNode = match.ranges[0].startContainer;
        targetSection = firstNode.parentElement?.closest('[data-section-id]')?.dataset.sectionId;
        if (match.status === 'partial') announce('হাইলাইটের কিছু অংশ পাওয়া গেছে।');
      } else announce('হাইলাইটের অবস্থান মেলেনি। সেভ করা অংশ থেকে আবার যুক্ত করা যায়।');
    } else if (hash) {
      const heading = document.getElementById(hash);
      heading?.scrollIntoView();
      targetSection = heading?.closest('[data-section-id]')?.dataset.sectionId;
    } else if (allowResume && progress?.lastSectionId) {
      targetSection = progress.lastSectionId;
      document.getElementById(targetSection)?.scrollIntoView();
    }
    return targetSection ?? sections[0]?.dataset.sectionId;
  }

  function render(nextState) {
    const fresh = !state;
    state = nextState;
    const progress = state.lessonProgress.find(item => item.lessonId === lesson.id);
    const done = readComplete(progress, lesson);
    markRead.setAttribute('aria-pressed', String(done));
    $('[data-read-label]', markRead).textContent = done ? 'পড়া শেষ হয়েছে' : 'পড়া শেষ';
    $('[data-reader-progress]', reader).textContent = done ? 'এই পাঠটি তোমার অগ্রগতিতে যোগ হয়েছে।' : 'পাঠ শেষ হলে চিহ্নিত করো।';
    const marked = new Set(state.bookmarks.filter(item => item.lessonId === lesson.id).map(item => item.sectionId));
    lessonBookmark.setAttribute('aria-pressed', String(marked.has(undefined)));
    $('[data-bookmark-label]', lessonBookmark).textContent = marked.has(undefined) ? 'বুকমার্ক করা' : 'বুকমার্ক';
    for (const [id, node] of sectionButtons) {
      node.setAttribute('aria-pressed', String(marked.has(id)));
      node.textContent = marked.has(id) ? 'বুকমার্ক করা' : 'সেকশন বুকমার্ক';
    }
    const highlights = state.highlights.filter(item => item.lessonId === lesson.id);
    paintVisibleHighlights(highlights);
    if (!fresh) return;
    if (reattachId && highlights.some(item => item.id === reattachId)) {
      const message = el('p', 'notice', 'নতুন অংশ নির্বাচন করে হাইলাইটের রং বেছে নাও। ');
      message.dataset.reattachNotice = '';
      message.append(anchor('বাতিল', lesson.href));
      $('.reader-header', reader).before(message);
    }
    requestAnimationFrame(() => {
      if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
      const lastSectionId = followLocation(true);
      selectSection(lastSectionId);
      updateProgress(lesson.id, { lastSectionId }).catch(error => announce(errorMessage(error)));
      requestAnimationFrame(() => { tracking = true; });
      const forNote = highlights.find(item => item.id === highlightNoteId);
      if (forNote) {
        const url = new URL(window.location.href);
        url.searchParams.delete('note');
        history.replaceState(null, '', url);
        const existing = state.notes.find(item => item.highlightId === forNote.id);
        note.open(existing ?? {
          lessonId: lesson.id, sectionId: forNote.segments[0].sectionId, highlightId: forNote.id,
        }, forNote.excerpt.slice(0, 140));
      }
    });
  }
  window.addEventListener('scroll', trackScroll, { passive: true });
  window.addEventListener('hashchange', () => {
    if (state) storeSection(followLocation(false));
  });

  function paintVisibleHighlights(local) {
    const localIds = new Set(local.map(item => item.id));
    const visible = [...publicHighlights.filter(item => !localIds.has(item.sourceId)), ...local];
    const signature = visible.map(item => `${item.id}:${item.revision}:${item.updatedAt}`).join('|');
    if (signature === highlightSignature) return;
    resolutions = paintHighlights(article, visible, lesson.contentRevision);
    highlightSignature = signature;
  }

  if (publicAnnotationsEnabled) {
    $('[data-public-highlight-option]', palette).hidden = false;
    $('[data-public-reader-link]', reader).hidden = false;
    setupPublicReader({
      lesson, article, reader,
      onHighlights(items) {
        publicHighlights = items;
        paintVisibleHighlights(state?.highlights.filter(item => item.lessonId === lesson.id) ?? []);
      },
    });
  }
  return render;
}

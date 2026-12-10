import { saveNote } from './storage.js';
import { $, announce, contextLabel, errorMessage } from './ui.js';

export function noteEditor(refresh) {
  const dialog = $('#note-dialog');
  const form = $('[data-note-form]', dialog);
  const title = $('[data-note-title]', dialog);
  const body = $('[data-note-body]', dialog);
  const context = $('[data-note-context]', dialog);
  const status = $('[data-note-status]', dialog);
  const copy = $('[data-note-copy]', dialog);
  const save = $('button[type="submit"]', dialog);
  let original;
  let pending;
  let timer;
  let changed;

  function open(record, selectedText = '') {
    original = { ...record, id: record.id ?? crypto.randomUUID() };
    changed = false;
    title.value = record.title ?? '';
    body.value = record.bodyMarkdown ?? '';
    context.textContent = [contextLabel(record), selectedText].filter(Boolean).join(' · ');
    status.textContent = '';
    copy.hidden = true;
    dialog.showModal();
    body.focus();
  }

  async function store(next) {
    status.textContent = 'সংরক্ষণ হচ্ছে…';
    save.disabled = true;
    try {
      original = await saveNote(next, original.revision ?? null);
      status.textContent = 'সংরক্ষিত';
      copy.hidden = true;
      await refresh();
      return true;
    } catch (error) {
      status.textContent = errorMessage(error);
      copy.hidden = false;
      return false;
    } finally {
      pending = null;
      save.disabled = false;
    }
  }

  async function commit() {
    clearTimeout(timer);
    while (pending) {
      if (!await pending) return false;
    }
    if (!body.value.trim()) return false;
    const next = { ...original, title: title.value.trim(), bodyMarkdown: body.value.trim() };
    if (original.revision && next.bodyMarkdown === original.bodyMarkdown && next.title === original.title) return true;
    pending = store(next);
    return pending;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (await commit()) {
      dialog.close();
      announce('নোট সংরক্ষিত হয়েছে।');
    }
  });
  form.addEventListener('input', () => {
    changed = true;
    clearTimeout(timer);
    if (!body.value.trim()) {
      status.textContent = '';
      return;
    }
    status.textContent = 'সংরক্ষণের অপেক্ষায়…';
    timer = setTimeout(() => { void commit(); }, 650);
  });
  for (const control of [title, body]) control.addEventListener('blur', event => {
    if (changed && body.value.trim() && !form.contains(event.relatedTarget)) void commit();
  });

  async function close(event) {
    event.preventDefault();
    if (!changed || !body.value.trim() || await commit()) dialog.close();
    else status.textContent += ' আবার বন্ধ করতে চাপলে খসড়া বাদ যাবে।';
  }

  function requestClose(event) {
    if (copy.hidden) void close(event);
    else {
      event.preventDefault();
      clearTimeout(timer);
      dialog.close();
    }
  }

  dialog.addEventListener('cancel', requestClose);
  $('[data-close-dialog]', dialog).addEventListener('click', requestClose);
  copy.addEventListener('click', async () => {
    const draft = [title.value, body.value].filter(Boolean).join('\n\n');
    try {
      await navigator.clipboard.writeText(draft);
      status.textContent = 'খসড়া কপি হয়েছে।';
    } catch {
      body.focus();
      body.select();
    }
  });
  return { open };
}

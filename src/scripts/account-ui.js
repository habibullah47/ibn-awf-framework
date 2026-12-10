import { accountEnabled, observeAccount, signInWithGoogle, signOutAccount } from './account-auth.js';
import { copyLocalAnnotationsToAccount } from './storage.js';
import { $, $$, number } from './ui.js';

export function setupAccount() {
  if (!accountEnabled) return;
  const dialog = $('#account-dialog');
  const signIn = $('[data-account-sign-in]', dialog);
  const signOut = $('[data-account-sign-out]', dialog);
  const copy = $('[data-account-copy]', dialog);
  const status = $('[data-account-status]', dialog);
  const triggers = $$('[data-account-open]');
  let previousUid;
  let authFailed = false;

  // A restored back/forward-cache page must recheck the account before showing private content.
  window.addEventListener('pagehide', event => {
    if (event.persisted && previousUid) document.documentElement.dataset.studyAccount = 'suspended';
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && previousUid) window.location.reload();
  });

  for (const trigger of triggers) {
    trigger.addEventListener('click', () => {
      status.textContent = authFailed ? 'সাইন-ইনের সংযোগ খোলা যায়নি। পাতা আবার খোলো।' : '';
      dialog.showModal();
    });
  }
  $('[data-account-close]', dialog).addEventListener('click', () => dialog.close());
  signIn.addEventListener('click', async () => {
    signIn.disabled = true;
    status.textContent = 'Google সাইন-ইন খুলছে…';
    try {
      await signInWithGoogle();
    } catch (error) {
      const messages = {
        'auth/popup-closed-by-user': 'সাইন-ইন উইন্ডোটি বন্ধ হয়েছে। আবার চেষ্টা করতে পারো।',
        'auth/popup-blocked': 'পপ-আপ খুলতে পারেনি। Chrome বা Safari-তে পাঠটি খুলে আবার চেষ্টা করো।',
        'auth/unauthorized-domain': 'এই ঠিকানা থেকে Google সাইন-ইন এখনো চালু হয়নি।',
      };
      status.textContent = messages[error.code] ?? 'Google সাইন-ইন সম্পন্ন হয়নি। আবার চেষ্টা করো।';
      signIn.disabled = false;
    }
  });
  signOut.addEventListener('click', async () => {
    signOut.disabled = true;
    try {
      await signOutAccount();
    } catch {
      status.textContent = 'সাইন আউট হয়নি। আবার চেষ্টা করো।';
      signOut.disabled = false;
    }
  });
  copy.addEventListener('click', async () => {
    if (!window.confirm('এই ব্রাউজারের ব্যক্তিগত নোট ও হাইলাইট বর্তমান Google অ্যাকাউন্টে কপি করবে?')) return;
    copy.disabled = true;
    status.textContent = 'কপি হচ্ছে…';
    try {
      const { copied, skipped } = await copyLocalAnnotationsToAccount();
      status.textContent = copied || skipped
        ? `${number.format(copied)}টি কপি হয়েছে। ${number.format(skipped)}টি বাদ গেছে, কারণ সেগুলো আগে থেকেই আছে অথবা ক্লাউডে সেভের সীমা পেরিয়েছে।`
        : 'এই ব্রাউজারে কপি করার মতো অতিথি নোট বা হাইলাইট নেই।';
    } catch (error) {
      status.textContent = error.message || 'কপি করা যায়নি। আবার চেষ্টা করো।';
    } finally { copy.disabled = false; }
  });

  observeAccount(user => {
    const uid = user?.uid ?? null;
    if (previousUid !== undefined && previousUid !== uid) {
      window.location.reload();
      return;
    }
    previousUid = uid;
    document.documentElement.dataset.studyAccount = user ? 'signed-in' : 'guest';
    $('[data-account-guest]', dialog).hidden = Boolean(user);
    $('[data-account-member]', dialog).hidden = !user;
    $('[data-account-name]', dialog).textContent = user?.displayName ?? 'Google অ্যাকাউন্ট';
    $('[data-account-email]', dialog).textContent = user?.email ?? '';
    for (const trigger of triggers) {
      const label = user ? 'আমার অ্যাকাউন্ট' : 'সাইন ইন';
      trigger.setAttribute('aria-label', user ? 'আমার অ্যাকাউন্ট' : 'Google দিয়ে সাইন ইন');
      $('[data-account-label]', trigger).textContent = label;
      trigger.hidden = false;
    }
    for (const control of $$('[data-local-restore]')) control.hidden = Boolean(user);
    for (const control of $$('[data-cloud-backup-copy]')) control.hidden = !user;
    for (const control of $$('[data-account-settings]')) control.hidden = false;
    for (const label of $$('[data-study-storage-label]')) {
      label.textContent = user ? 'Google অ্যাকাউন্টে সংরক্ষণ' : 'এই ব্রাউজারে সংরক্ষিত';
    }
  }, () => {
    authFailed = true;
    for (const trigger of triggers) trigger.hidden = false;
    signIn.disabled = true;
    status.textContent = 'সাইন-ইনের সংযোগ খোলা যায়নি। পাতা আবার খোলো।';
  });
}

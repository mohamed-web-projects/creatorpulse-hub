/* CreatorPulse Hub — upload workspace logic
 *
 * Real Direct Post flow (TikTok Content Posting API):
 *   creator_info -> video/init -> chunked upload -> status/fetch polling
 * The client secret never reaches this file: the browser only talks to this
 * site's own /api routes, plus (when the host cannot relay the file) the
 * one-time upload_url TikTok itself issued for this post.
 */
(function () {
  'use strict';

  var COVER_POINTS = [0.08, 0.3, 0.55, 0.82];

  var state = {
    status: null,
    step: 0,
    file: null,
    videoEl: null,
    objectUrl: null,
    duration: 0,
    width: 0,
    height: 0,
    covers: [],
    coverIndex: 0,
    caption: '',
    // Post settings — every one of them starts empty/off on purpose.
    privacy: '',
    interaction: { comment: false, duet: false, stitch: false },
    disclosure: { on: false, organic: false, content: false },
    declaration: false,
    // Live creator info from TikTok.
    creator: null,
    creatorError: null,
    creatorBlocked: false,
    creatorLoading: false,
    transportHint: null,
    // Publishing
    publishing: false,
    published: false,
    publishId: null
  };

  var PRIVACY_LABELS = {
    PUBLIC_TO_EVERYONE: 'الجميع',
    MUTUAL_FOLLOW_FRIENDS: 'الأصدقاء المتبادلون',
    FOLLOWER_OF_CREATOR: 'متابعينك',
    SELF_ONLY: 'أنا فقط (خاص)'
  };

  var INTERACTIONS = [
    { key: 'comment', label: 'السماح بالتعليقات', flag: 'commentDisabled', off: 'التعليقات مقفولة في إعدادات حسابك على تيك توك.' },
    { key: 'duet', label: 'السماح بالدويتو', flag: 'duetDisabled', off: 'الدويتو مقفول في إعدادات حسابك على تيك توك.' },
    { key: 'stitch', label: 'السماح بالستيتش', flag: 'stitchDisabled', off: 'الستيتش مقفول في إعدادات حسابك على تيك توك.' }
  ];

  var DECLARATION_MUSIC = "By posting, you agree to TikTok's Music Usage Confirmation";
  var DECLARATION_BRANDED = "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation";

  var $ = function (id) { return document.getElementById(id); };

  var els = {
    stepper: $('stepper'),
    accountAlert: $('accountAlert'),
    accountBox: $('accountBox'),
    accountAvatar: $('accountAvatar'),
    accountName: $('accountName'),
    accountSub: $('accountSub'),
    accountBadge: $('accountBadge'),
    connectActions: $('connectActions'),
    dropzone: $('dropzone'),
    fileInput: $('fileInput'),
    fileRow: $('fileRow'),
    fileThumb: $('fileThumb'),
    fileName: $('fileName'),
    fileSpecs: $('fileSpecs'),
    clearFile: $('clearFile'),
    caption: $('caption'),
    captionCount: $('captionCount'),
    covers: $('covers'),
    coverHint: $('coverHint'),
    detailsAlert: $('detailsAlert'),
    creatorCard: $('creatorCard'),
    creatorAvatar: $('creatorAvatar'),
    creatorNickname: $('creatorNickname'),
    creatorHandle: $('creatorHandle'),
    privacySelect: $('privacySelect'),
    privacyNote: $('privacyNote'),
    interactionList: $('interactionList'),
    disclosureToggle: $('disclosureToggle'),
    disclosurePanel: $('disclosurePanel'),
    brandOrganic: $('brandOrganic'),
    brandContent: $('brandContent'),
    brandContentRow: $('brandContentRow'),
    disclosureNote: $('disclosureNote'),
    reviewList: $('reviewList'),
    reviewAlert: $('reviewAlert'),
    declarationCheck: $('declarationCheck'),
    declarationText: $('declarationText'),
    publishHint: $('publishHint'),
    publishBtn: $('publishBtn'),
    progress: $('publishProgress'),
    barFill: $('barFill'),
    phaseLabel: $('phaseLabel'),
    phasePct: $('phasePct'),
    phaseList: $('phaseList'),
    processingNotice: $('processingNotice'),
    publishError: $('publishError'),
    successBox: $('successBox'),
    successText: $('successText'),
    restartBtn: $('restartBtn'),
    reviewActions: $('reviewActions'),
    previewBadge: $('previewBadge'),
    previewVideo: $('previewVideo'),
    previewCover: $('previewCover'),
    previewCaption: $('previewCaption'),
    previewUser: $('previewUser'),
    previewAvatar: $('previewAvatar'),
    phonePlaceholder: $('phonePlaceholder'),
    previewNote: $('previewNote')
  };

  /* ------------------------------------------------------------ *
   * helpers
   * ------------------------------------------------------------ */

  function fmtSize(bytes) {
    if (!bytes) return '—';
    var mb = bytes / (1024 * 1024);
    return mb >= 1 ? mb.toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB';
  }

  function fmtDuration(sec) {
    if (!sec || !isFinite(sec)) return '—';
    var m = Math.floor(sec / 60);
    var s = Math.round(sec % 60);
    if (s === 60) { m += 1; s = 0; }
    return m + ':' + String(s).padStart(2, '0');
  }

  function initials(name) {
    if (!name) return '?';
    return name.replace(/^@/, '').slice(0, 2).toUpperCase();
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function alertBox(kind, html) {
    var icons = {
      warn: '<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
      info: '<circle cx="12" cy="12" r="9"/><path d="M12 8v.01M12 11v5"/>',
      ok: '<path d="M20 6 9 17l-5-5"/>',
      bad: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>'
    };
    return '<div class="alert alert-' + kind + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + icons[kind] + '</svg><div>' + html + '</div></div>';
  }

  function isConnected() {
    return Boolean(state.status && state.status.connected);
  }

  /* ------------------------------------------------------------ *
   * TikTok error codes -> sentences the creator can act on
   * ------------------------------------------------------------ */

  var BLOCKING_CREATOR_CODES = {
    reached_active_user_cap: 'التطبيق وصل لحد النشر اليومي المسموح. جرّب تاني بكرة.',
    spam_risk_too_many_posts: 'الحساب وصل لحد المنشورات المسموح في اليوم. جرّب تاني بعد شوية.',
    spam_risk_user_banned_from_posting: 'تيك توك قافل النشر على الحساب ده دلوقتي.',
    unauthorized: 'محتاج تسجيل دخول تاني بتيك توك.'
  };

  function errorText(err) {
    var code = (err && err.code) || '';
    var map = {
      not_connected: 'الحساب مش مربوط. سجّل الدخول بتيك توك الأول.',
      access_token_invalid: 'الربط انتهى. سجّل الدخول بتيك توك تاني.',
      scope_not_authorized: 'الصلاحيات ناقصة. سجّل الدخول تاني ووافق على صلاحية النشر.',
      privacy_required: 'اختار مستوى الخصوصية الأول.',
      privacy_level_option_mismatch: 'مستوى الخصوصية اللي اخترته مش متاح لحسابك دلوقتي. حدّث الصفحة واختار تاني.',
      branded_requires_public: 'المحتوى المدفوع ما ينفعش يكون «خاص». اختار مستوى ظهور تاني.',
      video_too_long: 'مدة الفيديو أطول من المسموح لحسابك.',
      video_too_large: 'حجم الفيديو أكبر من 4 جيجا.',
      title_too_long: 'الوصف أطول من 2200 حرف.',
      rate_limit_exceeded: 'ضغطنا على تيك توك أكتر من المسموح. استنى دقيقة وجرّب تاني.',
      spam_risk: 'تيك توك رفض الطلب لأسباب أمان. جرّب تاني بعد شوية.',
      spam_risk_text: 'تيك توك شايف إن نص الوصف فيه مخالفة. عدّل الوصف وجرّب تاني.',
      unaudited_client_can_only_post_to_private_accounts: 'التطبيق لسه ما عدّاش مراجعة تيك توك، فالنشر متاح للحسابات الخاصة بس.',
      duration_check_failed: 'مدة الفيديو مش مقبولة عند تيك توك.',
      file_format_check_failed: 'صيغة الفيديو مش مدعومة. جرّب MP4.',
      frame_rate_check_failed: 'معدل الإطارات في الفيديو مش مدعوم.',
      internal: 'مشكلة مؤقتة عند تيك توك. جرّب تاني.',
      ticket_invalid: 'جلسة الرفع انتهت. ابدأ النشر من جديد.',
      chunk_rejected: 'تيك توك رفض استلام الفيديو. جرّب تنشر تاني.',
      upload_network: 'الشبكة قطعت أثناء رفع الفيديو. جرّب تاني.',
      upload_failed: 'رفع الفيديو مكملش. جرّب تاني.',
      body_too_large: 'الملف أكبر من اللي السيرفر بيقدر يستلمه.'
    };
    if (map[code]) return map[code];
    if (BLOCKING_CREATOR_CODES[code]) return BLOCKING_CREATOR_CODES[code];
    return (err && err.message) || 'حصل خطأ غير متوقع. جرّب تاني.';
  }

  function failReasonText(reason) {
    var map = {
      auth_removed: 'الربط اتلغى أثناء الرفع.',
      duration_check_failed: 'مدة الفيديو مش مطابقة لمتطلبات تيك توك.',
      file_format_check_failed: 'صيغة الملف مش مدعومة.',
      frame_rate_check_failed: 'معدل الإطارات مش مدعوم.',
      spam_risk: 'تيك توك رفض المنشور لأسباب أمان.',
      spam_risk_text: 'تيك توك شايف إن نص الوصف فيه مخالفة.',
      spam_risk_too_many_posts: 'الحساب وصل لحد المنشورات اليومي.',
      spam_risk_user_banned_from_posting: 'الحساب ممنوع من النشر.',
      internal: 'مشكلة مؤقتة عند تيك توك.'
    };
    return map[reason] || ('تيك توك رجّع فشل' + (reason ? ': ' + reason : '') + '.');
  }

  function readJson(res) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      if (!res.ok || !data || data.ok === false) {
        var err = new Error((data && data.message) || ('HTTP ' + res.status));
        err.code = (data && data.code) || ('http_' + res.status);
        throw err;
      }
      return data;
    });
  }

  /* ------------------------------------------------------------ *
   * server state
   * ------------------------------------------------------------ */

  function loadState() {
    return fetch('/api/tiktok/status', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (s) { state.status = s; renderAccount(); })
      .catch(function () {
        els.accountAlert.innerHTML = alertBox('bad', 'مش قادر أوصل للسيرفر. حدّث الصفحة وحاول تاني.');
      });
  }

  // Keep the workspace in sync when the shared navbar signs the user in/out.
  document.addEventListener('creatorpulse:authchange', function (e) {
    state.status = e.detail && e.detail.status;
    renderAccount();
    if (isConnected()) loadCreator(true);
    else { state.creator = null; state.creatorError = null; state.creatorBlocked = false; renderCreator(); syncPublishEnabled(); }
  });

  function renderAccount() {
    var st = state.status || {};
    var u = st.connected ? st.user : null;
    var label = '@' + ((u && u.username) || 'account');

    if (u) {
      if (u.avatarUrl) {
        els.accountAvatar.innerHTML = '<img src="' + escapeHtml(u.avatarUrl) + '" alt="">';
      } else {
        els.accountAvatar.textContent = initials(u.username);
      }
      els.accountName.textContent = label;
      els.accountName.dir = 'ltr';
      els.accountSub.textContent = u.displayName ? u.displayName : 'مربوط بتيك توك';
      els.accountBadge.innerHTML = '<span class="badge badge-ok">متصل</span>';
      els.connectActions.style.display = 'none';
      els.previewUser.textContent = label;
      els.previewAvatar.innerHTML = u.avatarUrl ? '<img src="' + escapeHtml(u.avatarUrl) + '" alt="">' : initials(u.username);
    } else {
      els.accountAvatar.textContent = '?';
      els.accountName.textContent = 'مش مربوط';
      els.accountName.dir = 'rtl';
      els.accountSub.textContent = 'اضغط «تسجيل الدخول بتيك توك» للبدء';
      els.accountBadge.innerHTML = '<span class="badge badge-off">غير مربوط</span>';
      els.connectActions.style.display = 'grid';
    }
  }

  /* ------------------------------------------------------------ *
   * creator info — refreshed every time the post page renders
   * ------------------------------------------------------------ */

  function loadCreator(force) {
    if (!isConnected()) {
      state.creator = null;
      state.creatorError = null;
      state.creatorBlocked = false;
      renderCreator();
      renderPrivacyOptions();
      renderInteractions();
      renderDisclosure();
      syncPublishEnabled();
      return Promise.resolve();
    }
    if (state.creatorLoading && !force) return Promise.resolve();
    state.creatorLoading = true;
    els.creatorCard.classList.add('is-loading');

    return fetch('/api/tiktok/creator-info', { cache: 'no-store' })
      .then(readJson)
      .then(function (data) {
        state.creator = data.creator || {};
        state.transportHint = data.transport || null;
        state.creatorError = null;
        state.creatorBlocked = false;
        renderCreator();
        renderPrivacyOptions();
        renderInteractions();
        renderDisclosure();
        checkDuration();
        syncPublishEnabled();
      })
      .catch(function (err) {
        state.creator = null;
        state.creatorError = err;
        state.creatorBlocked = Boolean(BLOCKING_CREATOR_CODES[err.code]);
        renderCreator();
        renderPrivacyOptions();
        renderInteractions();
        syncPublishEnabled();
      })
      .then(function () {
        state.creatorLoading = false;
        els.creatorCard.classList.remove('is-loading');
      });
  }

  function renderCreator() {
    var c = state.creator;
    els.detailsAlert.innerHTML = '';

    if (!isConnected()) {
      els.creatorCard.hidden = true;
      els.detailsAlert.innerHTML = alertBox('warn',
        'الحساب مش مربوط، فمش قادر أجيب بيانات صاحب الحساب من تيك توك. <a href="/auth/tiktok" style="color:var(--accent);text-decoration:underline">سجّل الدخول بتيك توك</a>');
      return;
    }

    if (state.creatorError) {
      els.creatorCard.hidden = true;
      if (state.creatorBlocked) {
        els.detailsAlert.innerHTML = alertBox('warn',
          '<strong>مش هينفع تنشر دلوقتي.</strong> ' + escapeHtml(errorText(state.creatorError)) +
          ' <a href="#" id="retryCreator" style="color:var(--accent);text-decoration:underline">جرّب تاني</a>');
      } else {
        els.detailsAlert.innerHTML = alertBox('bad',
          '<strong>مش قادر أجيب بيانات الحساب من تيك توك.</strong> ' + escapeHtml(errorText(state.creatorError)) +
          ' <a href="#" id="retryCreator" style="color:var(--accent);text-decoration:underline">جرّب تاني</a>');
      }
      var retry = $('retryCreator');
      if (retry) retry.addEventListener('click', function (e) { e.preventDefault(); loadCreator(true); });
      return;
    }

    if (!c) {
      els.creatorCard.hidden = true;
      return;
    }

    els.creatorCard.hidden = false;
    els.creatorNickname.textContent = c.nickname || c.username || 'حساب تيك توك';
    els.creatorHandle.textContent = c.username ? '@' + c.username : '';
    els.creatorAvatar.innerHTML = c.avatarUrl
      ? '<img src="' + escapeHtml(c.avatarUrl) + '" alt="">'
      : initials(c.nickname || c.username);
  }

  function renderPrivacyOptions() {
    var options = (state.creator && state.creator.privacyLevelOptions) || [];
    var previous = state.privacy;
    var html = '<option value="">اختار مستوى الخصوصية…</option>';
    options.forEach(function (value) {
      html += '<option value="' + escapeHtml(value) + '">' + escapeHtml(PRIVACY_LABELS[value] || value) + '</option>';
    });
    els.privacySelect.innerHTML = html;

    if (!options.length) {
      els.privacySelect.disabled = true;
      els.privacyNote.textContent = 'مستويات الخصوصية بتظهر بعد ما يتم الربط ببيانات الحساب.';
      state.privacy = '';
    } else {
      els.privacySelect.disabled = false;
      // Keep the choice only while TikTok still offers it.
      state.privacy = options.indexOf(previous) >= 0 ? previous : '';
      els.privacySelect.value = state.privacy;
      els.privacyNote.textContent = 'القايمة دي جاية من تيك توك لحسابك — مفيش اختيار افتراضي، لازم تختار انت.';
    }
    applyBrandedPrivacyRule();
  }

  function renderInteractions() {
    var c = state.creator || {};
    els.interactionList.innerHTML = INTERACTIONS.map(function (item) {
      var disabled = Boolean(c[item.flag]);
      if (disabled) state.interaction[item.key] = false;
      return '<label class="switch-row' + (disabled ? ' is-disabled' : '') + '"' + (disabled ? ' title="' + escapeHtml(item.off) + '"' : '') + '>' +
        '<input type="checkbox" data-i="' + item.key + '"' + (state.interaction[item.key] ? ' checked' : '') + (disabled ? ' disabled' : '') + '>' +
        '<span class="switch" aria-hidden="true"></span>' +
        '<span class="switch-text">' + escapeHtml(item.label) +
        '<small>' + (disabled ? escapeHtml(item.off) : 'مقفول افتراضيًا — فعّله لو عايزه') + '</small></span>' +
        '</label>';
    }).join('');
  }

  function renderDisclosure() {
    els.disclosureToggle.checked = state.disclosure.on;
    els.disclosurePanel.hidden = !state.disclosure.on;
    els.brandOrganic.checked = state.disclosure.organic;
    els.brandContent.checked = state.disclosure.content;

    if (!state.disclosure.on) {
      els.disclosureNote.textContent = '';
      els.disclosurePanel.classList.remove('has-error');
      applyBrandedPrivacyRule();
      return;
    }
    var none = !state.disclosure.organic && !state.disclosure.content;
    els.disclosurePanel.classList.toggle('has-error', none);
    els.disclosureNote.textContent = none
      ? 'لازم تحدد إذا كان المحتوى بيعمل دعاية لنفسك، أو لطرف تاني، أو الاتنين.'
      : (state.disclosure.content
        ? 'الفيديو هيظهر عليه «شراكة مدفوعة» (Paid partnership).'
        : 'الفيديو هيظهر عليه «محتوى ترويجي» (Promotional content).');
    applyBrandedPrivacyRule();
  }

  /**
   * TikTok's rule: branded content cannot be private. Both directions are
   * enforced — picking "only me" disables the branded-content option, and
   * ticking branded content removes "only me" from the privacy list.
   */
  function applyBrandedPrivacyRule() {
    var onlyMe = els.privacySelect.querySelector('option[value="SELF_ONLY"]');
    var branded = state.disclosure.on && state.disclosure.content;

    if (onlyMe) onlyMe.disabled = branded;

    if (branded && state.privacy === 'SELF_ONLY') {
      state.privacy = '';
      els.privacySelect.value = '';
    }

    var privateChosen = state.privacy === 'SELF_ONLY';
    els.brandContent.disabled = privateChosen;
    els.brandContentRow.classList.toggle('is-disabled', privateChosen);
    els.brandContentRow.title = privateChosen
      ? 'المحتوى المدفوع ما ينفعش يكون «أنا فقط» — غيّر مستوى الظهور الأول.'
      : '';
    if (privateChosen && state.disclosure.content) {
      state.disclosure.content = false;
      els.brandContent.checked = false;
    }

    els.privacySelect.title = branded ? 'المحتوى المدفوع ما ينفعش يكون «أنا فقط».' : '';
  }

  function checkDuration() {
    var c = state.creator;
    if (!c || !state.file || !c.maxVideoPostDurationSec) return false;
    var tooLong = state.duration > c.maxVideoPostDurationSec + 0.5;
    if (tooLong) {
      els.detailsAlert.innerHTML = alertBox('warn',
        '<strong>الفيديو أطول من المسموح.</strong> أقصى مدة تقدر تنشرها على حسابك ' +
        c.maxVideoPostDurationSec + ' ثانية، والفيديو ده ' + Math.round(state.duration) + ' ثانية.');
    } else if (els.detailsAlert.querySelector('.alert-warn')) {
      els.detailsAlert.innerHTML = '';
    }
    return tooLong;
  }

  function durationTooLong() {
    var c = state.creator;
    if (!c || !c.maxVideoPostDurationSec || !state.file) return false;
    return state.duration > c.maxVideoPostDurationSec + 0.5;
  }

  /* ------------------------------------------------------------ *
   * steps
   * ------------------------------------------------------------ */

  function goStep(n) {
    if (n === 2 && !state.file) {
      flash($('dropzone'));
      return;
    }
    if (n === 3 && !state.file) {
      goStep(1);
      flash($('dropzone'));
      return;
    }
    if (state.publishing) return;

    state.step = n;
    paintStep(n);
    if (n === 3) renderReview();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function paintStep(n) {
    document.querySelectorAll('.ws-step').forEach(function (s) {
      s.classList.toggle('active', Number(s.dataset.step) === n);
    });
    els.stepper.querySelectorAll('.step-pill').forEach(function (p) {
      var i = Number(p.dataset.step);
      p.classList.toggle('active', i === n);
      p.classList.toggle('done', i < n);
      if (i === n) p.setAttribute('aria-current', 'step');
      else p.removeAttribute('aria-current');
    });
  }

  function flash(el) {
    if (!el) return;
    el.style.borderColor = 'var(--bad)';
    setTimeout(function () { el.style.borderColor = ''; }, 900);
  }

  document.querySelectorAll('[data-next]').forEach(function (b) {
    b.addEventListener('click', function () {
      var n = Number(b.dataset.next);
      // Entering the post page re-reads creator info, as TikTok requires.
      if (n >= 2) loadCreator(true);
      goStep(n);
    });
  });
  document.querySelectorAll('[data-back]').forEach(function (b) {
    b.addEventListener('click', function () { goStep(Number(b.dataset.back)); });
  });

  /* ------------------------------------------------------------ *
   * file handling
   * ------------------------------------------------------------ */

  els.dropzone.addEventListener('click', function () { els.fileInput.click(); });
  els.dropzone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.fileInput.click(); }
  });

  ['dragenter', 'dragover'].forEach(function (ev) {
    els.dropzone.addEventListener(ev, function (e) {
      e.preventDefault();
      els.dropzone.classList.add('drag');
    });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    els.dropzone.addEventListener(ev, function (e) {
      e.preventDefault();
      els.dropzone.classList.remove('drag');
    });
  });
  els.dropzone.addEventListener('drop', function (e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  els.fileInput.addEventListener('change', function () {
    if (els.fileInput.files && els.fileInput.files[0]) handleFile(els.fileInput.files[0]);
  });

  els.clearFile.addEventListener('click', function () {
    els.fileInput.value = '';
    resetFile();
    els.dropzone.style.display = '';
    els.fileRow.classList.remove('show');
  });

  function resetFile() {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
    state.file = null;
    state.covers = [];
    state.coverIndex = 0;
    state.duration = 0;
    els.previewVideo.hidden = true;
    els.previewVideo.removeAttribute('src');
    els.previewCover.hidden = true;
    els.previewCover.removeAttribute('src');
    els.phonePlaceholder.style.display = '';
    els.previewBadge.className = 'badge badge-off';
    els.previewBadge.textContent = 'فارغ';
    els.coverHint.textContent = 'الأغلفة بتتسحب من الفيديو نفسه';
    els.fileName.title = '';
    els.fileSpecs.title = '';
    els.covers.querySelectorAll('.cover').forEach(function (c, i) {
      c.classList.remove('active');
      c.innerHTML = '<span class="ph">غلاف ' + (i + 1) + '</span>';
    });
    syncPublishEnabled();
  }

  function handleFile(file) {
    if (!/^video\//.test(file.type) && !/\.(mp4|mov|webm|m4v)$/i.test(file.name)) {
      els.accountAlert.innerHTML = alertBox('bad', 'الملف ده مش فيديو. اختار MP4 أو MOV أو WebM.');
      return;
    }
    resetFile();
    state.file = file;
    els.dropzone.style.display = 'none';
    els.fileRow.classList.add('show');
    els.fileName.textContent = file.name;
    els.fileName.title = file.name;
    els.fileSpecs.textContent = fmtSize(file.size) + ' · جاري القراءة…';
    els.fileSpecs.title = els.fileSpecs.textContent;

    state.objectUrl = URL.createObjectURL(file);
    var v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    v.src = state.objectUrl;

    v.addEventListener('loadedmetadata', function () {
      state.videoEl = v;
      state.duration = v.duration || 0;
      state.width = v.videoWidth || 0;
      state.height = v.videoHeight || 0;
      els.fileSpecs.textContent =
        fmtDuration(state.duration) + ' · ' + state.width + '×' + state.height + ' · ' + fmtSize(file.size);
      els.fileSpecs.title = els.fileSpecs.textContent;

      // thumbnail
      els.fileThumb.innerHTML = '';
      els.fileThumb.appendChild(v);

      // live preview
      els.previewVideo.hidden = false;
      els.previewVideo.src = state.objectUrl;
      els.previewVideo.play().catch(function () {});
      els.phonePlaceholder.style.display = 'none';
      els.previewBadge.className = 'badge badge-ok';
      els.previewBadge.textContent = 'جاهز';
      els.previewNote.textContent = 'المعاينة تقريبية — الشكل النهائي بيتحدد على تيك توك.';

      extractCovers(v);
      checkDuration();
      syncPublishEnabled();
    });

    v.addEventListener('error', function () {
      els.fileSpecs.textContent = 'مش قادر أقرأ الملف — جرّب صيغة تانية (MP4)';
      els.fileSpecs.title = els.fileSpecs.textContent;
    });
  }

  function extractCovers(video) {
    var dur = video.duration;
    if (!dur || !isFinite(dur)) return;
    var W = 270, H = 480;
    var canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');
    var covers = [];

    function grab(i) {
      if (i >= COVER_POINTS.length) {
        state.covers = covers;
        paintCovers();
        els.coverHint.textContent = 'اختار الغلاف اللي يظهر قبل التشغيل';
        return;
      }
      var onSeek = function () {
        try {
          var vw = video.videoWidth, vh = video.videoHeight;
          var targetRatio = W / H;
          var srcRatio = vw / vh;
          var sw, sh, sx, sy;
          if (srcRatio > targetRatio) {
            sh = vh; sw = vh * targetRatio;
            sx = (vw - sw) / 2; sy = 0;
          } else {
            sw = vw; sh = vw / targetRatio;
            sx = 0; sy = (vh - sh) / 2;
          }
          ctx.drawImage(video, sx, sy, sw, sh, 0, 0, W, H);
          covers[i] = canvas.toDataURL('image/jpeg', 0.82);
        } catch (_) {
          covers[i] = null;
        }
        video.removeEventListener('seeked', onSeek);
        grab(i + 1);
      };
      video.addEventListener('seeked', onSeek);
      try {
        video.currentTime = Math.max(0.1, dur * COVER_POINTS[i]);
      } catch (_) {
        covers[i] = null;
        grab(i + 1);
      }
    }

    grab(0);
  }

  function paintCovers() {
    els.covers.querySelectorAll('.cover').forEach(function (btn, i) {
      var data = state.covers[i];
      btn.innerHTML = data
        ? '<img src="' + data + '" alt="غلاف ' + (i + 1) + '">'
        : '<span class="ph">غلاف ' + (i + 1) + '</span>';
      btn.classList.toggle('active', i === state.coverIndex);
    });
    if (state.covers[state.coverIndex]) applyCover(state.covers[state.coverIndex]);
  }

  els.covers.addEventListener('click', function (e) {
    var btn = e.target.closest('.cover');
    if (!btn) return;
    state.coverIndex = Number(btn.dataset.i);
    els.covers.querySelectorAll('.cover').forEach(function (c, i) {
      c.classList.toggle('active', i === state.coverIndex);
    });
    if (state.covers[state.coverIndex]) applyCover(state.covers[state.coverIndex]);
    syncPublishEnabled();
  });

  function applyCover(data) {
    els.previewVideo.hidden = true;
    els.previewVideo.pause();
    els.previewCover.hidden = false;
    els.previewCover.src = data;
    els.phonePlaceholder.style.display = 'none';
  }

  // The cover the creator picked becomes TikTok's video_cover_timestamp_ms.
  function coverTimestampMs() {
    if (!state.duration) return 0;
    var point = COVER_POINTS[state.coverIndex] || COVER_POINTS[0];
    return Math.max(0, Math.round(state.duration * point * 1000));
  }

  /* ------------------------------------------------------------ *
   * details
   * ------------------------------------------------------------ */

  els.caption.addEventListener('input', function () {
    state.caption = els.caption.value;
    var n = state.caption.length;
    els.captionCount.textContent = n + ' / 2200';
    els.captionCount.classList.toggle('over', n > 2200);
    els.previewCaption.textContent = state.caption || 'وصف الفيديو هيظهر هنا…';
    syncPublishEnabled();
  });

  els.privacySelect.addEventListener('change', function () {
    state.privacy = els.privacySelect.value;
    applyBrandedPrivacyRule();
    els.privacySelect.value = state.privacy;
    renderDisclosure();
    syncPublishEnabled();
  });

  els.interactionList.addEventListener('change', function (e) {
    var input = e.target.closest('input[data-i]');
    if (!input) return;
    state.interaction[input.dataset.i] = input.checked;
    syncPublishEnabled();
  });

  els.disclosureToggle.addEventListener('change', function () {
    state.disclosure.on = els.disclosureToggle.checked;
    if (!state.disclosure.on) {
      state.disclosure.organic = false;
      state.disclosure.content = false;
    }
    renderDisclosure();
    renderDeclaration();
    syncPublishEnabled();
  });

  els.brandOrganic.addEventListener('change', function () {
    state.disclosure.organic = els.brandOrganic.checked;
    renderDisclosure();
    renderDeclaration();
    syncPublishEnabled();
  });

  els.brandContent.addEventListener('change', function () {
    state.disclosure.content = els.brandContent.checked && !els.brandContent.disabled;
    applyBrandedPrivacyRule();
    renderDisclosure();
    renderDeclaration();
    syncPublishEnabled();
  });

  els.declarationCheck.addEventListener('change', function () {
    state.declaration = els.declarationCheck.checked;
    syncPublishEnabled();
  });

  /**
   * The declaration text follows TikTok's compliance rules: branded content
   * adds the Branded Content Policy to the Music Usage Confirmation.
   */
  function renderDeclaration() {
    var branded = state.disclosure.on && state.disclosure.content;
    els.declarationText.textContent = branded ? DECLARATION_BRANDED : DECLARATION_MUSIC;
    els.declarationCheck.checked = state.declaration;
  }

  /* ------------------------------------------------------------ *
   * review
   * ------------------------------------------------------------ */

  function visibilityLabel() {
    return PRIVACY_LABELS[state.privacy] || 'لسه ما اتحددش';
  }

  function interactionLabel() {
    var on = INTERACTIONS.filter(function (i) { return state.interaction[i.key]; })
      .map(function (i) { return i.label.replace('السماح بال', ''); });
    return on.length ? on.join(' · ') : 'مقفول';
  }

  function disclosureLabel() {
    if (!state.disclosure.on) return 'مفيش';
    var parts = [];
    if (state.disclosure.organic) parts.push('علامتك التجارية');
    if (state.disclosure.content) parts.push('محتوى مدفوع');
    return parts.length ? parts.join(' · ') : 'لسه ما اتحددش';
  }

  function renderReview() {
    var st = state.status || {};
    var user = st.user || {};
    var rows = [
      ['الحساب', user.username ? '@' + user.username : 'غير مربوط'],
      ['الملف', state.file ? state.file.name : '—'],
      ['المدة والدقة', fmtDuration(state.duration) + ' · ' + state.width + '×' + state.height],
      ['الحجم', state.file ? fmtSize(state.file.size) : '—'],
      ['الوصف', state.caption ? state.caption.slice(0, 60) + (state.caption.length > 60 ? '…' : '') : 'بدون وصف'],
      ['الغلاف', 'غلاف ' + (state.coverIndex + 1)],
      ['الخصوصية', visibilityLabel()],
      ['التفاعل', interactionLabel()],
      ['المحتوى التجاري', disclosureLabel()]
    ];

    els.reviewList.innerHTML = rows.map(function (r) {
      // keep Latin/number-only values in their natural order inside an RTL row
      var dir = /[\u0600-\u06FF]/.test(String(r[1])) ? 'rtl' : 'ltr';
      return '<div class="review-row"><span class="k">' + r[0] + '</span><span class="v" dir="' + dir + '" title="' + escapeHtml(r[1]) + '">' + escapeHtml(r[1]) + '</span></div>';
    }).join('');

    var alertHtml = '';
    if (!st.connected) {
      alertHtml = alertBox('warn',
        'الحساب مش مربوط. مش هينفع تنشر غير بعد تسجيل الدخول. <a href="#" id="backToAccount" style="color:var(--accent);text-decoration:underline">ارجع للخطوة 1</a>');
    } else if (state.creatorError) {
      alertHtml = alertBox('bad',
        '<strong>بيانات الحساب مش متاحة.</strong> ' + escapeHtml(errorText(state.creatorError)));
    } else if (!state.privacy) {
      alertHtml = alertBox('warn',
        'اختار مستوى الخصوصية في خطوة التفاصيل الأول — تيك توك مابيديش اختيار افتراضي.');
    } else if (durationTooLong()) {
      alertHtml = alertBox('warn',
        '<strong>الفيديو أطول من المسموح.</strong> أقصى مدة لحسابك ' + state.creator.maxVideoPostDurationSec + ' ثانية.');
    }
    els.reviewAlert.innerHTML = alertHtml;

    var back = $('backToAccount');
    if (back) back.addEventListener('click', function (e) { e.preventDefault(); goStep(0); });

    renderDeclaration();
    syncPublishEnabled();
  }

  /* ------------------------------------------------------------ *
   * publish gating
   * ------------------------------------------------------------ */

  function blockers() {
    var list = [];
    if (!isConnected()) list.push('محتاج تسجيل دخول بتيك توك');
    if (!state.file) list.push('اختار الفيديو');
    if (durationTooLong()) list.push('الفيديو أطول من المسموح');
    if (!state.privacy) list.push('اختار مستوى الخصوصية');
    if (state.disclosure.on && !state.disclosure.organic && !state.disclosure.content) {
      list.push('حدد نوع المحتوى التجاري');
    }
    if (!state.declaration) list.push('وافق على إقرار تيك توك');
    if (state.creatorError) list.push('بيانات الحساب مش متاحة');
    return list;
  }

  function refreshReviewIfVisible() {
    if (state.step === 3) renderReview();
  }

  function syncPublishEnabled() {
    if (!els.publishBtn) return;
    var list = blockers();
    var ready = list.length === 0 && !state.publishing && !state.published;
    els.publishBtn.disabled = !ready;
    els.publishBtn.title = list.length ? list.join(' · ') : '';

    if (state.publishing) {
      els.publishHint.textContent = '';
      return;
    }
    if (state.published) {
      els.publishHint.textContent = '';
      return;
    }
    els.publishHint.textContent = list.length ? 'ناقص: ' + list.join(' · ') : 'كل حاجة جاهزة — راجع الملخص وبعدين انشر.';
    els.publishHint.classList.toggle('is-ready', list.length === 0);
  }

  /* ------------------------------------------------------------ *
   * publish — real Direct Post
   * ------------------------------------------------------------ */

  function setPhase(index, label, pct) {
    els.phaseLabel.textContent = label;
    els.barFill.style.width = pct + '%';
    els.phasePct.textContent = Math.round(pct) + '%';
    els.phaseList.querySelectorAll('li').forEach(function (li) {
      var p = Number(li.dataset.p);
      li.classList.toggle('active', p === index);
      li.classList.toggle('done', p < index);
    });
  }

  function showPublishError(message) {
    state.publishing = false;
    els.publishBtn.disabled = false;
    els.publishBtn.textContent = 'نشر الآن';
    els.reviewActions.style.display = '';
    els.progress.classList.remove('show');
    els.publishError.hidden = false;
    els.publishError.innerHTML = alertBox('bad', '<strong>المنشور ماتنشرش.</strong> ' + escapeHtml(message));
    syncPublishEnabled();
  }

  els.publishBtn.addEventListener('click', function () {
    if (state.publishing || state.published) return;
    if (blockers().length) { syncPublishEnabled(); return; }

    state.publishing = true;
    state.publishId = null;
    els.publishError.hidden = true;
    els.publishError.innerHTML = '';
    els.publishBtn.disabled = true;
    els.publishBtn.textContent = 'جاري النشر…';
    els.progress.classList.add('show');
    els.processingNotice.hidden = true;
    els.reviewActions.style.display = 'none';
    setPhase(0, 'بنحضّر المنشور على تيك توك…', 6);

    var payload = {
      title: state.caption.trim(),
      privacyLevel: state.privacy,
      disableComment: !state.interaction.comment,
      disableDuet: !state.interaction.duet,
      disableStitch: !state.interaction.stitch,
      brandOrganic: state.disclosure.on && state.disclosure.organic,
      brandContent: state.disclosure.on && state.disclosure.content,
      coverTimestampMs: coverTimestampMs(),
      videoSize: state.file.size,
      durationSec: state.duration
    };

    fetch('/api/tiktok/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(readJson)
      .then(function (init) {
        state.publishId = init.publishId;
        setPhase(1, 'بنرفع الفيديو لتيك توك…', 12);
        return uploadAll(init);
      })
      .then(function (init) {
        return pollStatus(init.publishId);
      })
      .catch(function (err) {
        showPublishError(errorText(err));
      });
  });

  /* ------------------------------------------------------------ *
   * chunked upload
   * ------------------------------------------------------------ */

  function uploadAll(init) {
    var size = init.chunkSize;
    var total = init.totalChunkCount;
    var videoSize = state.file.size;
    var index = 0;
    var sentBytes = 0;

    return new Promise(function (resolve, reject) {
      function step() {
        if (index >= total) return resolve(init);

        var first = index * size;
        // The last chunk carries the remainder and can be longer than a normal
        // chunk; it always ends at the end of the file.
        var last = index === total - 1 ? videoSize - 1 : first + size - 1;
        var blob = state.file.slice(first, last + 1);

        sendChunk(init, index, blob, first, last, videoSize, function (loadedInChunk) {
          sentBytes = first + loadedInChunk;
          var pct = 12 + Math.round((sentBytes / videoSize) * 60);
          setPhase(1, 'بنرفع الفيديو لتيك توك… ' + Math.round((sentBytes / videoSize) * 100) + '%', Math.min(pct, 74));
        }).then(function () {
          index += 1;
          sentBytes = Math.min(videoSize, index * size);
          var pct = 12 + Math.round((sentBytes / videoSize) * 60);
          setPhase(1, 'اترفع ' + index + ' من ' + total + ' جزء', Math.min(pct, 76));
          step();
        }).catch(reject);
      }
      step();
    });
  }

  /**
   * Send one chunk. The host picks the transport in /api/tiktok/publish
   * ("server" = relay through this site, "browser" = straight to TikTok), and
   * if that transport fails at the network level we try the other one once.
   */
  function sendChunk(init, index, blob, first, last, totalSize, onProgress) {
    var order = init.transport === 'browser' ? ['browser', 'server'] : ['server', 'browser'];

    function attempt(k) {
      if (k >= order.length) {
        var err = new Error('upload failed');
        err.code = 'upload_failed';
        return Promise.reject(err);
      }
      var mode = order[k];
      if (mode === 'browser' && !init.uploadUrl) return attempt(k + 1);
      if (mode === 'server' && !init.ticket) return attempt(k + 1);

      var work = mode === 'browser'
        ? putDirect(init.uploadUrl, blob, first, last, totalSize, onProgress)
        : postChunk(init.ticket, index, blob, onProgress);

      return work.catch(function (err) {
        var transportFailure = err.code === 'upload_network' ||
          err.code === 'upload_http_413' ||
          err.code === 'body_too_large' ||
          err.code === 'chunk_rejected' ||
          err.code === 'chunk_size_mismatch' ||
          /^upload_http_5/.test(err.code || '');
        if (!transportFailure) throw err;
        return attempt(k + 1);
      });
    }

    return attempt(0);
  }

  function putDirect(url, blob, first, last, totalSize, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('PUT', url, true);
      xhr.setRequestHeader('Content-Type', 'video/mp4');
      xhr.setRequestHeader('Content-Range', 'bytes ' + first + '-' + last + '/' + totalSize);
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onProgress) onProgress(e.loaded);
      };
      xhr.onload = function () {
        if (xhr.status === 206 || xhr.status === 201) return resolve();
        var err = new Error('upload http ' + xhr.status);
        err.code = 'upload_http_' + xhr.status;
        reject(err);
      };
      xhr.onerror = function () {
        var err = new Error('upload network');
        err.code = 'upload_network';
        reject(err);
      };
      xhr.ontimeout = xhr.onerror;
      xhr.send(blob);
    });
  }

  function postChunk(ticket, index, blob, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/tiktok/publish/upload', true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Upload-Ticket', ticket);
      xhr.setRequestHeader('X-Chunk-Index', String(index));
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onProgress) onProgress(e.loaded);
      };
      xhr.onload = function () {
        var data = {};
        try { data = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300 && data.ok) return resolve();
        var err = new Error(data.message || ('upload http ' + xhr.status));
        err.code = data.code || ('upload_http_' + xhr.status);
        reject(err);
      };
      xhr.onerror = function () {
        var err = new Error('upload network');
        err.code = 'upload_network';
        reject(err);
      };
      xhr.ontimeout = xhr.onerror;
      xhr.send(blob);
    });
  }

  /* ------------------------------------------------------------ *
   * status polling
   * ------------------------------------------------------------ */

  function pollStatus(publishId) {
    var attempts = 0;
    var MAX_ATTEMPTS = 100; // ~6 minutes at 2-4s

    return new Promise(function (resolve) {
      function tick() {
        attempts += 1;
        setPhase(2, 'تيك توك بيستلم الفيديو ويعالجه…', Math.min(78 + attempts, 96));
        els.processingNotice.hidden = false;

        fetch('/api/tiktok/publish/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ publishId: publishId })
        })
          .then(readJson)
          .then(function (data) {
            if (data.status === 'PUBLISH_COMPLETE') return finishSuccess(publishId);
            if (data.status === 'FAILED') return finishFailed(failReasonText(data.failReason));
            if (attempts >= MAX_ATTEMPTS) return finishPending(publishId);
            setTimeout(tick, attempts < 5 ? 2000 : 4000);
          })
          .catch(function () {
            if (attempts >= MAX_ATTEMPTS) return finishPending(publishId);
            setTimeout(tick, 4000);
          });
      }
      tick();
    });
  }

  function finishSuccess(publishId) {
    state.publishing = false;
    state.published = true;
    els.phaseList.querySelectorAll('li').forEach(function (li) {
      li.classList.remove('active');
      li.classList.add('done');
    });
    els.phaseLabel.textContent = 'خلص';
    els.barFill.style.width = '100%';
    els.phasePct.textContent = '100%';
    els.progress.style.display = 'none';
    els.processingNotice.hidden = true;

    els.successText.textContent = 'المنشور اتبعت لحسابك @' +
      (state.status.user ? state.status.user.username : '') +
      '. ممكن ياخد شوية دقايق لحد ما يظهر على البروفايل بعد المعالجة.';
    els.successBox.classList.add('show');
    els.publishIdLabel.textContent = publishId ? 'publish_id: ' + publishId : '';
  }

  function finishPending(publishId) {
    state.publishing = false;
    state.published = true;
    els.phaseLabel.textContent = 'تيك توك لسه بيعالج';
    els.progress.style.display = 'none';
    els.processingNotice.hidden = true;
    els.successText.textContent = 'الفيديو وصل تيك توك وبيتعالج. ممكن ياخد شوية دقايق لحد ما يظهر على البروفايل — مش محتاج تعمل حاجة.';
    els.successBox.classList.add('show');
    els.publishIdLabel.textContent = publishId ? 'publish_id: ' + publishId : '';
  }

  function finishFailed(message) {
    state.publishing = false;
    els.progress.style.display = 'none';
    els.processingNotice.hidden = true;
    els.reviewActions.style.display = '';
    els.publishBtn.disabled = false;
    els.publishBtn.textContent = 'جرّب تنشر تاني';
    els.publishError.hidden = false;
    els.publishError.innerHTML = alertBox('bad', '<strong>تيك توك رفض المنشور.</strong> ' + escapeHtml(message));
    syncPublishEnabled();
  }

  els.restartBtn.addEventListener('click', function () {
    state.published = false;
    state.publishId = null;
    els.successBox.classList.remove('show');
    els.progress.classList.remove('show');
    els.progress.style.display = '';
    els.barFill.style.width = '0%';
    els.phasePct.textContent = '0%';
    els.phaseLabel.textContent = 'جاري التحضير…';
    els.phaseList.querySelectorAll('li').forEach(function (li) { li.classList.remove('active', 'done'); });
    els.publishBtn.disabled = false;
    els.publishBtn.textContent = 'نشر الآن';
    els.reviewActions.style.display = '';
    els.publishError.hidden = true;
    els.processingNotice.hidden = true;
    els.caption.value = '';
    state.caption = '';
    state.privacy = '';
    state.interaction = { comment: false, duet: false, stitch: false };
    state.disclosure = { on: false, organic: false, content: false };
    state.declaration = false;
    els.previewCaption.textContent = 'وصف الفيديو هيظهر هنا…';
    els.captionCount.textContent = '0 / 2200';
    resetFile();
    els.dropzone.style.display = '';
    els.fileRow.classList.remove('show');
    loadCreator(true);
    goStep(0);
  });

  /* ------------------------------------------------------------ *
   * query params + boot
   * ------------------------------------------------------------ */

  function handleQuery() {
    var q = new URLSearchParams(window.location.search);
    if (q.get('error')) {
      var msg = q.get('error');
      var friendly = msg === 'state_mismatch'
        ? 'جلسة الربط انتهت أو مش متطابقة. جرّب «تسجيل الدخول بتيك توك» تاني.'
        : msg === 'not_configured'
          ? 'الربط الحقيقي غير متاح حالياً.'
          : msg;
      els.accountAlert.innerHTML = alertBox('bad', '<strong>الربط مكمّلش.</strong> ' + escapeHtml(friendly));
      window.history.replaceState({}, '', '/upload.html');
    }
    if (q.get('connected')) {
      els.accountAlert.innerHTML = alertBox('ok', '<strong>تم ربط الحساب.</strong> تقدر تكمل للخطوة التالية.');
      window.history.replaceState({}, '', '/upload.html');
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    loadState().then(function () { return loadCreator(true); });
    handleQuery();
    goStep(0);
  });
})();

/* AI 비서실 — 웹 대시보드 (정적, GitHub Pages)
 * 비밀값 없음. config.js에는 GOOGLE_CLIENT_ID와 RELAY_BASE_URL만 둡니다.
 * 세션 토큰은 sessionStorage에만 저장합니다.
 */
(function () {
  'use strict';

  var cfg = window.AI_OFFICE_CONFIG || {};
  var RELAY = String(cfg.RELAY_BASE_URL || '').replace(/\/+$/, '');
  var params = new URLSearchParams(window.location.search);
  var PREVIEW = params.get('preview') === '1';
  var POLL_ORDERS = 25000;
  var POLL_ROOM = 28000;

  var KEY = {
    token: 'aiOffice.token',
    mode: 'aiOffice.mode',
    turns: 'aiOffice.turns',
    target: 'aiOffice.orderTarget',
    clearedAt: 'aiOffice.clearedAt'
  };

  function readSession(key) {
    try { return window.sessionStorage.getItem(key); } catch (e) { return null; }
  }
  function writeSession(key, value) {
    try {
      if (value === null || value === undefined) window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, String(value));
    } catch (e) { /* 사생활 보호 모드 등: 화면만 동작 */ }
  }

  var state = {
    token: readSession(KEY.token),
    tab: 'orders',
    mode: readSession(KEY.mode) === 'meeting' ? 'meeting' : 'single',
    turns: [4, 6, 8].indexOf(Number(readSession(KEY.turns))) >= 0 ? Number(readSession(KEY.turns)) : 4,
    orderTarget: readSession(KEY.target) === 'agent-room' ? 'agent-room' : 'pickle',
    clearedAt: readSession(KEY.clearedAt),
    feed: [],
    acked: {},
    polling: null,
    inflight: false,
    busy: false
  };

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    login: $('view-login'),
    main: $('view-main'),
    loginError: $('login-error'),
    googleButton: $('google-button'),
    logout: $('logout'),
    tabs: Array.prototype.slice.call(document.querySelectorAll('.tab')),
    panes: { orders: $('pane-orders'), room: $('pane-room') },
    threads: { orders: $('orders-thread'), room: $('room-thread') },
    waiting: { orders: $('orders-waiting'), room: $('room-waiting') },
    forms: { orders: $('orders-form'), room: $('room-form') },
    inputs: { orders: $('orders-input'), room: $('room-input') },
    errors: { orders: $('orders-error'), room: $('room-error') },
    sends: {
      orders: document.querySelector('#orders-form .send'),
      room: document.querySelector('#room-form .send')
    },
    targetChips: Array.prototype.slice.call(document.querySelectorAll('.chip[data-target]')),
    modeButtons: Array.prototype.slice.call(document.querySelectorAll('.mode__btn')),
    turnPills: Array.prototype.slice.call(document.querySelectorAll('.pill[data-turns]')),
    turnWrap: $('turn-pills'),
    ordersHint: $('orders-hint'),
    roomHint: $('room-hint'),
    clearRoom: $('clear-room'),
    undoClear: $('undo-clear'),
    clearedNote: $('cleared-note'),
    previewBanner: $('preview-banner'),
    toast: $('toast')
  };

  // ---------------------------------------------------------------------
  // 공통
  // ---------------------------------------------------------------------
  function roleName(role) {
    return role === 'pickle' ? '피클 AI' : role === 'muse' || role === 'agent-room' ? '메타 뮤즈' : '나';
  }
  function roleClass(source) {
    return source === 'pickle' ? 'pickle' : 'muse';
  }
  function timeLabel(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }
  function isMeeting(item) {
    return Boolean(item.meeting_id) && Number(item.max_turns || 1) > 1;
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    window.clearTimeout(showToast._timer);
    showToast._timer = window.setTimeout(function () { els.toast.hidden = true; }, 3200);
  }

  function setError(which, message) {
    var node = els.errors[which];
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
  }

  function api(path, options) {
    options = options || {};
    if (!RELAY) {
      return Promise.reject(new Error('config.js의 RELAY_BASE_URL이 비어 있어요.'));
    }
    var headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    return fetch(RELAY + path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    }).then(function (response) {
      if (response.status === 401) {
        signOut('세션이 만료됐어요. 다시 로그인해 주세요.');
        var error = new Error('unauthorized');
        error.name = 'Unauthorized';
        throw error;
      }
      return response.json().catch(function () { return null; }).then(function (data) {
        if (!response.ok) {
          var detail = data && data.detail;
          if (Array.isArray(detail)) detail = detail[0] && detail[0].msg;
          throw new Error(detail || ('요청이 실패했어요 (' + response.status + ')'));
        }
        return data || {};
      });
    });
  }

  // ---------------------------------------------------------------------
  // 로그인 / 세션
  // ---------------------------------------------------------------------
  function showLogin(message) {
    els.main.hidden = true;
    els.login.hidden = false;
    els.loginError.textContent = message || '';
    els.loginError.hidden = !message;
  }

  function showMain() {
    els.login.hidden = true;
    els.main.hidden = false;
  }

  function signOut(message) {
    state.token = null;
    state.feed = [];
    writeSession(KEY.token, null);
    stopPolling();
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch (e) { /* noop */ }
    showLogin(message);
    initGoogle();
  }

  function finishLogin(token) {
    state.token = token;
    writeSession(KEY.token, token);
    showMain();
    boot();
  }

  function onCredential(response) {
    if (!response || !response.credential) {
      els.loginError.textContent = 'Google 로그인 응답을 받지 못했어요.';
      els.loginError.hidden = false;
      return;
    }
    els.loginError.hidden = true;
    fetch(RELAY + '/api/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id_token: response.credential })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.detail || '로그인에 실패했어요.');
        return data;
      });
    }).then(function (data) {
      if (!data.token) throw new Error('세션 토큰을 받지 못했어요.');
      finishLogin(data.token);
    }).catch(function (error) {
      els.loginError.textContent = error.message || '로그인에 실패했어요.';
      els.loginError.hidden = false;
    });
  }

  function initGoogle() {
    if (PREVIEW) return;
    if (!RELAY) {
      els.loginError.textContent = 'config.js의 RELAY_BASE_URL을 먼저 설정해 주세요.';
      els.loginError.hidden = false;
      return;
    }
    var clientId = String(cfg.GOOGLE_CLIENT_ID || '');
    if (!clientId || clientId.indexOf('YOUR_') === 0) {
      els.loginError.textContent = 'config.js의 GOOGLE_CLIENT_ID를 설정해 주세요.';
      els.loginError.hidden = false;
      return;
    }
    if (!(window.google && window.google.accounts && window.google.accounts.id)) {
      window.setTimeout(initGoogle, 400);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: clientId,
      callback: onCredential,
      auto_select: false,
      cancel_on_tap_outside: true
    });
    window.google.accounts.id.renderButton(els.googleButton, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      shape: 'pill',
      text: 'signin_with',
      logo_alignment: 'left',
      locale: 'ko',
      width: 280
    });
  }

  // ---------------------------------------------------------------------
  // 렌더링
  // ---------------------------------------------------------------------
  function bubbleAvatar(role) {
    var avatar = document.createElement('div');
    avatar.className = 'avatar avatar--' + role;
    avatar.textContent = role === 'me' ? '🙂' : role === 'pickle' ? '🥒' : '🎭';
    avatar.setAttribute('aria-hidden', 'true');
    return avatar;
  }

  function messageNode(options) {
    var role = options.role; // me | pickle | muse
    var wrap = document.createElement('div');
    wrap.className = 'msg' + (role === 'me' ? ' msg--me' : '');

    var body = document.createElement('div');
    body.className = 'msg__body';

    var nameRow = document.createElement('div');
    nameRow.className = 'msg__name';
    var strong = document.createElement('strong');
    strong.textContent = options.name;
    nameRow.appendChild(strong);
    if (options.badge) {
      var badge = document.createElement('span');
      badge.className = 'badge-meeting';
      badge.textContent = options.badge;
      nameRow.appendChild(badge);
    }

    var bubble = document.createElement('div');
    bubble.className = 'bubble bubble--' + role;
    if (options.typing) {
      bubble.classList.add('bubble--typing');
      bubble.setAttribute('aria-label', options.name + ' 답변 작성 중');
      for (var i = 0; i < 3; i += 1) {
        var dot = document.createElement('span');
        dot.className = 'typing-dot';
        bubble.appendChild(dot);
      }
    } else {
      bubble.textContent = options.text;
    }

    body.appendChild(nameRow);
    body.appendChild(bubble);
    if (options.time) {
      var time = document.createElement('div');
      time.className = 'msg__time';
      time.textContent = options.time;
      body.appendChild(time);
    }

    wrap.appendChild(bubbleAvatar(role));
    wrap.appendChild(body);
    return wrap;
  }

  function relayBadge(item) {
    var node = document.createElement('div');
    var target = roleName(item.source);
    node.className = 'relay-badge' + (item.status === 'done' ? ' relay-badge--done' : '');
    node.textContent =
      '🤝 회의 ' + item.turn_index + '/' + item.max_turns + ' · ' +
      (item.status === 'done' ? target : target + '에게 전달 중');
    return node;
  }

  function itemNodes(item) {
    var nodes = [];
    var meeting = isMeeting(item);
    var badge = meeting ? '회의 ' + item.turn_index + '/' + item.max_turns : '';

    if (!meeting) {
      nodes.push(messageNode({
        role: 'me',
        name: '나',
        text: item.message,
        time: timeLabel(item.created_at),
        badge: ''
      }));
    } else if (Number(item.turn_index) === 1) {
      // 1턴 머리말([자동 회의 n/m] 주제:)을 떼고 주제 원문만 보여 준다.
      nodes.push(messageNode({
        role: 'me',
        name: '나',
        text: item.topic || stripHeader(item.message),
        time: timeLabel(item.created_at),
        badge: badge
      }));
    } else {
      nodes.push(relayBadge(item));
    }

    if (item.status === 'done' && item.reply) {
      nodes.push(messageNode({
        role: roleClass(item.source),
        name: roleName(item.source),
        text: item.reply,
        time: timeLabel(item.replied_at),
        badge: meeting ? badge : ''
      }));
    } else if (item.status === 'pending') {
      nodes.push(messageNode({
        role: roleClass(item.source),
        name: roleName(item.source),
        typing: true,
        badge: meeting ? badge : ''
      }));
    }
    return nodes;
  }

  function stripHeader(message) {
    return String(message || '').replace(/^\[자동 회의 \d+\/\d+\] 주제:\s*/, '');
  }

  function renderThread(which, items) {
    var thread = els.threads[which];
    var firstRender = thread.getAttribute('data-ready') !== '1';
    var nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
    thread.textContent = '';

    if (!items.length) {
      var empty = document.createElement('div');
      empty.className = 'thread__empty';
      var title = document.createElement('strong');
      title.textContent = which === 'orders' ? '아직 지시가 없어요' : '아직 대화가 없어요';
      var desc = document.createElement('span');
      desc.textContent = which === 'orders'
        ? '대상을 고르고 한 번만 물어보세요.'
        : '아래에서 1회 질문을 보내거나 자동 회의를 켜 보세요.';
      empty.appendChild(title);
      empty.appendChild(desc);
      thread.appendChild(empty);
      return;
    }

    var fragment = document.createDocumentFragment();
    items.forEach(function (item) {
      itemNodes(item).forEach(function (node) { fragment.appendChild(node); });
    });
    thread.appendChild(fragment);
    if (firstRender || nearBottom) {
      thread.scrollTop = thread.scrollHeight;
    }
    thread.setAttribute('data-ready', '1');
  }

  function visibleItems() {
    var single = state.feed.filter(function (item) { return !isMeeting(item); });
    var room = state.feed;
    if (state.clearedAt) {
      var cleared = Date.parse(state.clearedAt);
      room = room.filter(function (item) { return Date.parse(item.created_at || 0) > cleared; });
    }
    return { orders: single, room: room };
  }

  function updateWaiting(visible) {
    ['orders', 'room'].forEach(function (which) {
      var pending = visible[which].some(function (item) { return item.status === 'pending'; });
      els.waiting[which].hidden = !pending;
    });
    els.clearedNote.hidden = !state.clearedAt;
    els.undoClear.hidden = !state.clearedAt;
    els.clearRoom.hidden = Boolean(state.clearedAt);
  }

  function render() {
    var visible = visibleItems();
    renderThread('orders', visible.orders);
    renderThread('room', visible.room);
    updateWaiting(visible);
    ackItems(state.tab === 'orders' ? visible.orders : visible.room);
  }

  function ackItems(items) {
    if (PREVIEW || !state.token) return;
    var ids = items.filter(function (item) {
      return item.status === 'done' && !item.acked && !state.acked[item.id];
    }).map(function (item) { return item.id; });
    if (!ids.length) return;
    ids.forEach(function (id) { state.acked[id] = true; });
    api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } }).catch(function (error) {
      if (error.name === 'Unauthorized') return;
      ids.forEach(function (id) { delete state.acked[id]; });
    });
  }

  // ---------------------------------------------------------------------
  // 동기화
  // ---------------------------------------------------------------------
  function refresh() {
    if (PREVIEW || !state.token || state.inflight) return Promise.resolve();
    state.inflight = true;
    return api('/api/agent-chat/feed').then(function (data) {
      state.feed = Array.isArray(data.items) ? data.items : [];
      render();
    }).catch(function (error) {
      if (error.name !== 'Unauthorized') showToast(error.message || '피드를 불러오지 못했어요.');
    }).then(function () { state.inflight = false; });
  }

  function startPolling() {
    stopPolling();
    if (PREVIEW || !state.token) return;
    var interval = state.tab === 'room' ? POLL_ROOM : POLL_ORDERS;
    state.polling = window.setInterval(function () {
      if (!document.hidden) refresh();
    }, interval);
  }

  function stopPolling() {
    if (state.polling) window.clearInterval(state.polling);
    state.polling = null;
  }

  // ---------------------------------------------------------------------
  // 화면 조작
  // ---------------------------------------------------------------------
  function selectTab(tab) {
    state.tab = tab;
    els.tabs.forEach(function (button) {
      var active = button.getAttribute('data-tab') === tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    Object.keys(els.panes).forEach(function (key) {
      els.panes[key].hidden = key !== tab;
      els.panes[key].classList.toggle('is-active', key === tab);
    });
    render();
    startPolling();
    refresh();
  }

  function applyMode() {
    var meeting = state.mode === 'meeting';
    els.modeButtons.forEach(function (button) {
      button.classList.toggle('is-active', button.getAttribute('data-mode') === state.mode);
    });
    els.turnWrap.hidden = !meeting;
    els.turnPills.forEach(function (pill) {
      pill.classList.toggle('is-active', Number(pill.getAttribute('data-turns')) === state.turns);
    });
    els.roomHint.textContent = meeting
      ? state.turns + '턴 동안 메타 뮤즈와 피클 AI가 번갈아 이야기해요.'
      : '한 번 묻고 바로 답을 받아요.';
    els.inputs.room.placeholder = meeting
      ? state.turns + '턴 회의 주제를 적어 주세요…'
      : '피클 AI에게 한 번 물어보기…';
    writeSession(KEY.mode, state.mode);
    writeSession(KEY.turns, state.turns);
  }

  function applyTarget() {
    els.targetChips.forEach(function (chip) {
      chip.classList.toggle('is-active', chip.getAttribute('data-target') === state.orderTarget);
    });
    els.inputs.orders.placeholder = state.orderTarget === 'pickle'
      ? '피클 AI에게 한 번 질문하기…'
      : '메타 뮤즈에게 한 번 질문하기…';
    writeSession(KEY.target, state.orderTarget);
  }

  function autoGrow(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(textarea.scrollHeight, 112) + 'px';
  }

  function syncSendState(which) {
    var input = els.inputs[which];
    els.sends[which].disabled = state.busy || !input.value.trim() || PREVIEW;
  }

  function send(which) {
    if (PREVIEW) {
      showToast('미리보기에서는 보낼 수 없어요.');
      return;
    }
    var input = els.inputs[which];
    var text = input.value.trim();
    if (!text || state.busy) return;
    var payload = { message: text };
    if (which === 'orders') {
      payload.meeting_turns = 1;
      payload.target = state.orderTarget;
    } else if (state.mode === 'meeting') {
      payload.meeting_turns = state.turns;
      payload.target = 'pickle';
    } else {
      payload.meeting_turns = 1;
      payload.target = 'pickle';
    }

    state.busy = true;
    setError(which, '');
    syncSendState(which);
    els.sends[which].textContent = '…';
    api('/api/muse-chat/send', { method: 'POST', body: payload }).then(function () {
      input.value = '';
      autoGrow(input);
      return refresh();
    }).catch(function (error) {
      if (error.name !== 'Unauthorized') setError(which, error.message || '보내지 못했어요.');
    }).then(function () {
      state.busy = false;
      els.sends[which].textContent = '↑';
      syncSendState(which);
      input.focus();
    });
  }

  function bindEvents() {
    els.tabs.forEach(function (button) {
      button.addEventListener('click', function () { selectTab(button.getAttribute('data-tab')); });
    });

    els.targetChips.forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.orderTarget = chip.getAttribute('data-target');
        applyTarget();
      });
    });

    els.modeButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        state.mode = button.getAttribute('data-mode') === 'meeting' ? 'meeting' : 'single';
        applyMode();
      });
    });

    els.turnPills.forEach(function (pill) {
      pill.addEventListener('click', function () {
        var value = Number(pill.getAttribute('data-turns'));
        if ([4, 6, 8].indexOf(value) >= 0) {
          state.turns = value;
          applyMode();
        }
      });
    });

    Object.keys(els.forms).forEach(function (which) {
      var form = els.forms[which];
      var input = els.inputs[which];
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        send(which);
      });
      input.addEventListener('input', function () {
        autoGrow(input);
        syncSendState(which);
      });
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          form.requestSubmit();
        }
      });
    });

    els.clearRoom.addEventListener('click', function () {
      state.clearedAt = new Date().toISOString();
      writeSession(KEY.clearedAt, state.clearedAt);
      render();
      showToast('화면을 정리했어요. 되돌리기로 복원할 수 있어요.');
    });
    els.undoClear.addEventListener('click', function () {
      state.clearedAt = null;
      writeSession(KEY.clearedAt, null);
      render();
      showToast('정리하기 전으로 되돌렸어요.');
    });
    els.logout.addEventListener('click', function () { signOut('로그아웃했어요.'); });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refresh();
    });
    window.addEventListener('focus', function () { refresh(); });
  }

  // ---------------------------------------------------------------------
  // 미리보기(디자인 확인용, 실제 데이터 없음)
  // ---------------------------------------------------------------------
  function sampleFeed() {
    var now = Date.now();
    function ago(minutes) { return new Date(now - minutes * 60000).toISOString(); }
    return [
      {
        id: 'demo-s1', message: '오늘 저녁 예약 현황 알려줘', source: 'pickle', status: 'done',
        reply: '오늘은 5팀 15명이에요. 확정대기 0건, 18:30 한태우님 3명까지 확정됐어요.',
        created_at: ago(58), replied_at: ago(57), acked: true, meeting_id: null,
        topic: '오늘 저녁 예약 현황 알려줘', turn_index: 1, max_turns: 1, turns_left: 0
      },
      {
        id: 'demo-m1', message: '', source: 'agent-room', status: 'done',
        reply: '12월 단골 이벤트는 예약 쿠폰이 좋겠어요. 20일까지 3만원 이상 예약에 10% 할인, 안내 문자는 하루 전에 보내는 안이에요.',
        created_at: ago(34), replied_at: ago(33), acked: true, meeting_id: 'mtg_demo',
        topic: '12월 단골 이벤트 어떻게 할까?', turn_index: 1, max_turns: 4, turns_left: 3
      },
      {
        id: 'demo-m2', message: '', source: 'pickle', status: 'done',
        reply: '쿠폰 좋네요. 단골은 이미 자주 오시니 2인 이상 예약에 디저트 서비스가 반응이 좋아요. 문자는 예약 확정 직후에 보내면 취소도 줄어요.',
        created_at: ago(31), replied_at: ago(30), acked: true, meeting_id: 'mtg_demo',
        topic: '12월 단골 이벤트 어떻게 할까?', turn_index: 2, max_turns: 4, turns_left: 2
      },
      {
        id: 'demo-m3', message: '', source: 'agent-room', status: 'pending',
        reply: null, created_at: ago(1), replied_at: null, acked: false, meeting_id: 'mtg_demo',
        topic: '12월 단골 이벤트 어떻게 할까?', turn_index: 3, max_turns: 4, turns_left: 1
      }
    ];
  }

  // ---------------------------------------------------------------------
  // 시작
  // ---------------------------------------------------------------------
  function boot() {
    applyMode();
    applyTarget();
    syncSendState('orders');
    syncSendState('room');
    selectTab(state.tab);
    refresh();
  }

  bindEvents();

  if (PREVIEW) {
    state.feed = sampleFeed();
    els.previewBanner.hidden = false;
    els.logout.hidden = true;
    showMain();
    boot();
  } else if (state.token) {
    showMain();
    boot();
  } else {
    showLogin('');
    initGoogle();
  }
})();

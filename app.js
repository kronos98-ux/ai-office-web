(() => {
  const CFG = window.AI_OFFICE_CONFIG || {};
  const SESSION_KEY = "ai_office_session";
  const MODE_KEY = "ai_office_room_mode";
  const TURNS_KEY = "ai_office_meeting_turns";

  let directiveTarget = "agent-room";
  let roomMode = sessionStorage.getItem(MODE_KEY) || "single";
  let meetingTurns = Number(sessionStorage.getItem(TURNS_KEY) || 4);
  if (![3, 4, 6, 8].includes(meetingTurns)) meetingTurns = 4;

  let hiddenFeedIds = new Set();
  let directiveTimer = null;
  let roomTimer = null;

  const $ = (id) => document.getElementById(id);

  function getSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function setSession(sess) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(sess));
  }

  function clearSessionAndShowLogin(msg) {
    sessionStorage.removeItem(SESSION_KEY);
    if (directiveTimer) clearInterval(directiveTimer);
    if (roomTimer) clearInterval(roomTimer);
    $("dashboard").classList.add("hidden");
    $("login-gate").classList.remove("hidden");
    const err = $("login-error");
    if (msg) {
      err.textContent = msg;
      err.classList.remove("hidden");
    } else {
      err.classList.add("hidden");
    }
  }

  async function apiFetch(path, options = {}) {
    const sess = getSession();
    if (!sess || !sess.token) {
      clearSessionAndShowLogin();
      throw new Error("No session");
    }
    const headers = Object.assign(
      { "Content-Type": "application/json", Authorization: `Bearer ${sess.token}` },
      options.headers || {}
    );
    const res = await fetch(`${CFG.RELAY_BASE_URL}${path}`, Object.assign({}, options, { headers }));
    if (res.status === 401) {
      clearSessionAndShowLogin("세션이 만료되었거나 인증에 실패했습니다. 다시 로그인해 주세요.");
      throw new Error("401");
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `HTTP ${res.status}`);
    }
    return res.json();
  }

  function initGoogleButton() {
    if (!window.google || !window.google.accounts || !CFG.GOOGLE_CLIENT_ID) return;
    window.google.accounts.id.initialize({
      client_id: CFG.GOOGLE_CLIENT_ID,
      callback: async (response) => {
        try {
          const res = await fetch(`${CFG.RELAY_BASE_URL}/api/auth/google`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id_token: response.credential }),
          });
          if (!res.ok) {
            const errText = await res.text();
            throw new Error(errText || `HTTP ${res.status}`);
          }
          const data = await res.json();
          setSession(data);
          showDashboard();
        } catch (e) {
          clearSessionAndShowLogin(`로그인 실패: ${e.message}`);
        }
      },
    });
    window.google.accounts.id.renderButton($("google-signin-btn"), {
      theme: "outline",
      size: "large",
      width: 280,
    });
  }

  function showDashboard() {
    const sess = getSession();
    if (!sess) return clearSessionAndShowLogin();
    $("login-gate").classList.add("hidden");
    $("dashboard").classList.remove("hidden");
    $("user-email-label").textContent = sess.email || "";
    syncModeUI();
    pollDirectives();
    syncRoomFeed();
    if (directiveTimer) clearInterval(directiveTimer);
    if (roomTimer) clearInterval(roomTimer);
    directiveTimer = setInterval(pollDirectives, 25000);
    roomTimer = setInterval(syncRoomFeed, 28000);
  }

  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.remove("hidden");
    });
  });

  // Tab 1: Directive
  $("directive-targets").querySelectorAll(".pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      $("directive-targets").querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      directiveTarget = pill.dataset.target;
    });
  });

  $("directive-send-btn").addEventListener("click", async () => {
    const text = $("directive-input").value.trim();
    if (!text) return;
    $("directive-send-btn").disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({ message: text, source: directiveTarget, meeting_turns: 1 }),
      });
      $("directive-input").value = "";
      $("directive-poll-status").textContent = "지시 전송 완료 · 답변 대기 중";
      await pollDirectives();
    } finally {
      $("directive-send-btn").disabled = false;
    }
  });

  async function pollDirectives() {
    try {
      const data = await apiFetch("/api/muse-chat/replies");
      const items = (data.items || []).filter((it) => !it.meeting_id);
      renderDirectives(items);
      const unackedIds = items.filter((it) => !it.acked).map((it) => it.id);
      if (unackedIds.length > 0) {
        await apiFetch("/api/muse-chat/ack", {
          method: "POST",
          body: JSON.stringify({ ids: unackedIds }),
        });
      }
      $("directive-poll-status").textContent = `25초 폴링 · 최근 확인 ${new Date().toLocaleTimeString("ko-KR")}`;
    } catch {
      // handled in apiFetch
    }
  }

  function renderDirectives(items) {
    const list = $("directive-list");
    list.innerHTML = "";
    if (!items.length) {
      list.innerHTML = `<div class="status-note">아직 도착한 1회 지시 답변이 없습니다.</div>`;
      return;
    }
    [...items].reverse().forEach((it) => {
      const card = document.createElement("div");
      card.className = "directive-card";
      const who = it.source === "pickle" ? "피클AI" : it.source === "gemini" ? "제미나이" : "메타 뮤즈";
      card.innerHTML = `
        <div class="directive-meta"><span>${who}</span><span>${(it.replied_at || "").slice(11, 19)}</span></div>
        <div class="directive-q"></div>
        <div class="directive-a"></div>
      `;
      card.querySelector(".directive-q").textContent = it.message;
      card.querySelector(".directive-a").textContent = it.reply || "";
      list.appendChild(card);
    });
  }

  // Tab 2: Agent Room
  function syncModeUI() {
    sessionStorage.setItem(MODE_KEY, roomMode);
    sessionStorage.setItem(TURNS_KEY, String(meetingTurns));

    $("room-mode-toggle").querySelectorAll(".mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === roomMode);
    });
    $("meeting-turns-pills").classList.toggle("hidden", roomMode !== "meeting");
    $("meeting-turns-pills").querySelectorAll(".pill").forEach((p) => {
      p.classList.toggle("active", Number(p.dataset.turns) === meetingTurns);
    });

    if (roomMode === "meeting") {
      $("room-mode-guide").textContent = `자동 회의 모드 (${meetingTurns}턴): 메타 뮤즈 → 제미나이 → 피클AI 순으로 ${meetingTurns}턴 회의를 진행합니다.`;
      $("room-input").placeholder = `자동 회의(${meetingTurns}턴) 주제를 입력하세요...`;
    } else {
      $("room-mode-guide").textContent = "1회 질문 모드: 메타 뮤즈에게 바로 질문을 보냅니다.";
      $("room-input").placeholder = "메타 뮤즈에게 보낼 질문을 입력하세요...";
    }
  }

  $("room-mode-toggle").querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      roomMode = btn.dataset.mode;
      syncModeUI();
    });
  });

  $("meeting-turns-pills").querySelectorAll(".pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      meetingTurns = Number(pill.dataset.turns);
      syncModeUI();
    });
  });

  $("room-send-btn").addEventListener("click", async () => {
    const text = $("room-input").value.trim();
    if (!text) return;
    $("room-send-btn").disabled = true;
    const turns = roomMode === "meeting" ? meetingTurns : 1;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: text,
          source: turns >= 2 ? "agent-room" : "web",
          meeting_turns: turns,
          topic: turns >= 2 ? text : null,
        }),
      });
      $("room-input").value = "";
      await syncRoomFeed();
    } finally {
      $("room-send-btn").disabled = false;
    }
  });

  $("room-clear-btn").addEventListener("click", () => {
    document.querySelectorAll("#room-feed [data-item-id]").forEach((el) => {
      hiddenFeedIds.add(el.dataset.itemId);
    });
    $("room-restore-btn").classList.remove("hidden");
    syncRoomFeed();
  });

  $("room-restore-btn").addEventListener("click", () => {
    hiddenFeedIds.clear();
    $("room-restore-btn").classList.add("hidden");
    syncRoomFeed();
  });

  async function syncRoomFeed() {
    try {
      const data = await apiFetch("/api/agent-chat/feed");
      renderRoomFeed(data.items || []);
      $("room-sync-status").textContent = `28초 동기화 · ${new Date().toLocaleTimeString("ko-KR")}`;
    } catch {
      // handled in apiFetch
    }
  }

  function stripTurn1Prefix(msg) {
    return (msg || "").replace(/^\[자동 회의\s+\d+\/\d+\]\s*/u, "").trim();
  }

  function makeBubbleRow(role, name, avatarChar, text, badgeText, itemId) {
    const row = document.createElement("div");
    row.className = `msg-row ${role}`;
    if (itemId) row.dataset.itemId = itemId;

    const av = document.createElement("div");
    av.className = `avatar ${role}`;
    av.textContent = avatarChar;

    const col = document.createElement("div");
    col.className = "msg-col";

    const nm = document.createElement("div");
    nm.className = "msg-name";
    nm.textContent = name;
    if (badgeText) {
      const b = document.createElement("span");
      b.className = "turn-badge";
      b.textContent = badgeText;
      nm.appendChild(b);
    }

    const bub = document.createElement("div");
    bub.className = `bubble ${role}`;
    bub.textContent = text;

    col.appendChild(nm);
    col.appendChild(bub);
    row.appendChild(av);
    row.appendChild(col);
    return row;
  }

  function renderRoomFeed(items) {
    const feed = $("room-feed");
    feed.innerHTML = "";
    const visible = items.filter((it) => !hiddenFeedIds.has(it.id));
    const hasPending = visible.some((it) => it.status === "pending");
    $("room-wait-bar").classList.toggle("hidden", !hasPending);

    visible.forEach((it) => {
      const isMeeting = Boolean(it.meeting_id);
      const turnIndex = Number(it.turn_index || 1);
      const maxTurns = Number(it.max_turns || 1);
      const badge = isMeeting ? `회의 ${turnIndex}/${maxTurns}` : "";

      if (isMeeting && turnIndex >= 2) {
        const targetLabel = it.source === "pickle" ? "피클AI" : it.source === "gemini" ? "제미나이" : "메타 뮤즈";
        const relayRow = document.createElement("div");
        relayRow.className = "relay-badge-row";
        relayRow.dataset.itemId = it.id;
        const span = document.createElement("span");
        span.className = "relay-badge";
        span.textContent = `🤝 회의 ${turnIndex}/${maxTurns} · ${targetLabel}에게 전달 중`;
        relayRow.appendChild(span);
        feed.appendChild(relayRow);
      } else {
        const cleanMsg = isMeeting ? stripTurn1Prefix(it.message) : it.message;
        feed.appendChild(makeBubbleRow("user", "나", "나", cleanMsg, badge, it.id));
      }

      if (it.status === "done" && it.reply) {
        const role = it.source === "pickle" ? "pickle" : it.source === "gemini" ? "gemini" : "muse";
        const label = it.source === "pickle" ? "피클AI" : it.source === "gemini" ? "제미나이" : "메타 뮤즈";
        const avatarChar = it.source === "pickle" ? "ㅍ" : it.source === "gemini" ? "G" : "M";
        feed.appendChild(
          makeBubbleRow(
            role,
            label,
            avatarChar,
            it.reply,
            badge,
            it.id
          )
        );
      }
    });
    feed.scrollTop = feed.scrollHeight;
  }

  $("sync-now-btn").addEventListener("click", () => {
    pollDirectives();
    syncRoomFeed();
  });
  $("logout-btn").addEventListener("click", () => clearSessionAndShowLogin());

  window.addEventListener("load", () => {
    if (getSession()) {
      showDashboard();
    } else {
      setTimeout(initGoogleButton, 300);
    }
  });
})();

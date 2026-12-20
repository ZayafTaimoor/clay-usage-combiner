(() => {
  const composer = 'textarea.chat-input-placeholder';
  const status = document.createElement('div');
  status.id = 'clay-connection';
  status.setAttribute('role', 'status');
  document.addEventListener('DOMContentLoaded', () => document.body.append(status), { once: true });

  let chat;
  window.clayChatReady = () => chat?.readyState === WebSocket.OPEN;
  let blocked = false;
  let hideStatus;

  function update() {
    clearTimeout(hideStatus);
    if (chat?.readyState !== WebSocket.OPEN) {
      status.textContent = blocked
        ? 'Not sent. Wait for chat to reconnect, then send your draft again.'
        : 'Chat disconnected. Reconnecting…';
    } else {
      status.textContent = blocked ? 'Chat reconnected. You can send your draft now.' : '';
      blocked = false;
      hideStatus = setTimeout(() => { status.textContent = ''; }, 5000);
    }
  }

  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args);
      const url = new URL(this.url);
      if (url.host !== location.host || url.pathname !== '/ws') return;
      chat = this;
      this.addEventListener('open', update);
      this.addEventListener('close', () => { if (chat === this) update(); });
      // Lets Clay's own panels follow the chat stream (progress, quota notices).
      const state = (name, id) => window.dispatchEvent(new CustomEvent('clay-chat-state', { detail: { state: name, id } }));
      this.addEventListener('open', () => state('open'));
      this.addEventListener('close', () => { if (chat === this) state('close'); });
      this.addEventListener('message', event => {
        try {
          const data = JSON.parse(event.data);
          window.dispatchEvent(new CustomEvent('clay-ws', { detail: data }));
          if (data.kind === 'complete') state(data.aborted ? 'aborted' : 'complete', data.sessionId);
          else if (data.kind === 'error' || data.kind === 'permission_request') state(data.kind, data.sessionId);
        } catch {}
      });
    }
    send(data) {
      // Per-chat options (Bypass, effort) chosen in Clay's composer controls.
      if (this === chat && typeof data === 'string' && data.includes('"claude-command"') && window.clayChatOptions) {
        try {
          const message = JSON.parse(data);
          if (message.type === 'claude-command') {
            message.options = { ...message.options, clay: window.clayChatOptions(message) };
            window.dispatchEvent(new CustomEvent('clay-send', { detail: message }));
            data = JSON.stringify(message);
          }
        } catch {}
      }
      return super.send(data);
    }
  };

  // CloudCLI clears the composer even if its WebSocket send is a no-op.
  function guard(event) {
    if (chat?.readyState === WebSocket.OPEN) return;
    if (event.type === 'keydown') {
      if (!event.target.matches(composer) || event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      if (!event.ctrlKey && !event.metaKey && JSON.parse(localStorage.getItem('uiPreferences'))?.sendByCtrlEnter) return;
    } else {
      const form = event.type === 'submit' ? event.target : event.target.closest('button[type=submit]')?.form;
      if (!form?.querySelector(composer)) return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    blocked = true;
    update();
  }

  for (const type of ['keydown', 'mousedown', 'touchstart', 'submit']) {
    document.addEventListener(type, guard, { capture: true, passive: false });
  }
})();

import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { getAppToken, getProfileToken } from '../api';

const SPECIAL_KEY_MAP = {
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};

function getButtonName(btn) {
  if (btn === 0) return 'left';
  if (btn === 1) return 'middle';
  if (btn === 2) return 'right';
  return 'none';
}

export const LiveBrowserViewport = forwardRef(function LiveBrowserViewport(
  { tabId, containerKey, profileId, initialUrl, onMeta, onLoadingChange },
  ref
) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const wsRef = useRef(null);
  const remoteSizeRef = useRef({ width: 1280, height: 800 });
  const latestMetaCb = useRef(onMeta);
  const latestLoadingCb = useRef(onLoadingChange);
  const latestUrlRef = useRef(initialUrl);

  const [statusText, setStatusText] = useState('Connecting isolated tab...');
  const [hasFrame, setHasFrame] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [reconnectNonce, setReconnectNonce] = useState(0);

  latestMetaCb.current = onMeta;
  latestLoadingCb.current = onLoadingChange;
  latestUrlRef.current = initialUrl;

  const sendCmd = (payload) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  useImperativeHandle(ref, () => ({
    navigate: (url) => sendCmd({ type: 'navigate', url }),
    reload: () => sendCmd({ type: 'reload' }),
    back: () => sendCmd({ type: 'back' }),
    forward: () => sendCmd({ type: 'forward' }),
  }));

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;
    let retryCount = 0;
    let activeWs = null;

    setHasFrame(false);
    setErrorMsg('');
    setStatusText('Loading isolated session...');
    latestLoadingCb.current?.(true);

    const connect = () => {
      if (cancelled) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const token = getProfileToken(profileId);
      const appToken = getAppToken();
      const rect = wrapRef.current?.getBoundingClientRect();
      const initW = rect && rect.width > 100 ? Math.round(rect.width) : 1280;
      const initH = rect && rect.height > 100 ? Math.round(rect.height) : 720;
      const params = new URLSearchParams({
        tabId,
        containerKey,
        profileId,
        url: latestUrlRef.current,
        w: String(initW),
        h: String(initH),
      });
      if (token) params.set('token', token);
      if (appToken) params.set('appToken', appToken);

      const ws = new WebSocket(`${proto}//${window.location.host}/ws/live?${params.toString()}`);
      activeWs = ws;
      wsRef.current = ws;
      let opened = false;

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        opened = true;
        retryCount = 0;
        const rect = wrapRef.current?.getBoundingClientRect();
        if (rect && rect.width > 50 && rect.height > 50) {
          sendCmd({
            type: 'resize',
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          });
        }
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'frame' && msg.data) {
            remoteSizeRef.current = {
              width: msg.width || remoteSizeRef.current.width,
              height: msg.height || remoteSizeRef.current.height,
            };
            const img = new window.Image();
            img.onload = () => {
              if (cancelled) return;
              const canvas = canvasRef.current;
              if (!canvas) return;
              if (canvas.width !== img.width) canvas.width = img.width;
              if (canvas.height !== img.height) canvas.height = img.height;
              const ctx = canvas.getContext('2d');
              ctx?.drawImage(img, 0, 0);
              setHasFrame(true);
              latestLoadingCb.current?.(false);
            };
            img.src = `data:image/jpeg;base64,${msg.data}`;
          } else if (msg.type === 'meta') {
            latestMetaCb.current?.({ url: msg.url, title: msg.title });
          } else if (msg.type === 'status') {
            if (msg.message) setStatusText(msg.message);
            if (msg.status === 'ready') latestLoadingCb.current?.(false);
          } else if (msg.type === 'error') {
            setErrorMsg(msg.message || 'Connection error.');
            latestLoadingCb.current?.(false);
          }
        } catch {
          // Ignore malformed frame JSON
        }
      };

      ws.onerror = () => {
        if (cancelled) return;
        if (!opened && retryCount < 3) {
          retryCount += 1;
          setStatusText(`Connecting isolated tab (attempt ${retryCount + 1})...`);
          retryTimer = setTimeout(connect, 500);
          return;
        }
        setErrorMsg('Live browser stream failed to connect.');
        latestLoadingCb.current?.(false);
      };

      ws.onclose = () => {
        if (cancelled) return;
        if (!opened && retryCount < 3) {
          retryCount += 1;
          clearTimeout(retryTimer);
          retryTimer = setTimeout(connect, 500);
        }
      };
    };

    // Short delay avoids React StrictMode double-mount aborting an in-flight WebSocket handshake
    const startTimer = setTimeout(connect, 40);

    return () => {
      cancelled = true;
      clearTimeout(startTimer);
      clearTimeout(retryTimer);
      wsRef.current = null;
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        activeWs.close();
      }
    };
  }, [tabId, containerKey, profileId, reconnectNonce]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    let timer = null;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 100 || rect.height < 100) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        sendCmd({
          type: 'resize',
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }, 150);
    });
    ro.observe(el);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  const mapCoords = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = remoteSizeRef.current.width / Math.max(1, rect.width);
    const scaleY = remoteSizeRef.current.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const getModifiers = (e) =>
    (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

  return (
    <div
      ref={wrapRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        background: '#ffffff',
        overflow: 'hidden',
        outline: 'none',
      }}
    >
      {!hasFrame && !errorMsg && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            background: 'var(--bg-page)',
            color: 'var(--text-secondary)',
            zIndex: 5,
          }}
        >
          <div className="tab-spinner" style={{ width: 28, height: 28, borderWidth: 3 }} />
          <div style={{ fontSize: 14 }}>{statusText}</div>
        </div>
      )}

      {errorMsg && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            padding: 24,
            background: 'var(--bg-page)',
            zIndex: 6,
          }}
        >
          <div className="error-banner" style={{ maxWidth: 460, marginBottom: 0 }}>
            {errorMsg}
          </div>
          <button
            type="button"
            className="pill-btn primary"
            onClick={() => setReconnectNonce((n) => n + 1)}
          >
            Retry Connection
          </button>
        </div>
      )}

      <canvas
        ref={canvasRef}
        tabIndex={0}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          display: 'block',
          cursor: 'default',
          outline: 'none',
        }}
        onMouseDown={(e) => {
          e.currentTarget.focus();
          const { x, y } = mapCoords(e);
          sendCmd({
            type: 'mouse',
            eventType: 'mousePressed',
            x,
            y,
            button: getButtonName(e.button),
            clickCount: e.detail || 1,
          });
        }}
        onMouseUp={(e) => {
          const { x, y } = mapCoords(e);
          sendCmd({
            type: 'mouse',
            eventType: 'mouseReleased',
            x,
            y,
            button: getButtonName(e.button),
            clickCount: e.detail || 1,
          });
        }}
        onMouseMove={(e) => {
          const { x, y } = mapCoords(e);
          sendCmd({
            type: 'mouse',
            eventType: 'mouseMoved',
            x,
            y,
            button: 'none',
          });
        }}
        onWheel={(e) => {
          const { x, y } = mapCoords(e);
          sendCmd({
            type: 'mouse',
            eventType: 'mouseWheel',
            x,
            y,
            deltaX: e.deltaX,
            deltaY: e.deltaY,
          });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
        }}
        onPaste={(e) => {
          const text = e.clipboardData?.getData('text');
          if (text) {
            e.preventDefault();
            sendCmd({ type: 'insertText', text });
          }
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
            return;
          }
          if ((e.ctrlKey || e.metaKey) && ['t', 'w', 'l'].includes(e.key.toLowerCase())) {
            return;
          }
          e.preventDefault();
          const modifiers = getModifiers(e);
          const special = SPECIAL_KEY_MAP[e.key];
          if (special) {
            sendCmd({
              type: 'key',
              eventType: 'rawKeyDown',
              key: special.key,
              code: special.code,
              windowsVirtualKeyCode: special.keyCode,
              modifiers,
            });
            if (e.key === 'Enter') {
              sendCmd({
                type: 'key',
                eventType: 'char',
                key: 'Enter',
                text: '\r',
                windowsVirtualKeyCode: 13,
                modifiers,
              });
            }
          } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
            sendCmd({ type: 'insertText', text: e.key });
          } else {
            sendCmd({
              type: 'key',
              eventType: 'rawKeyDown',
              key: e.key,
              code: e.code,
              windowsVirtualKeyCode: e.keyCode || 0,
              modifiers,
            });
          }
        }}
        onKeyUp={(e) => {
          const special = SPECIAL_KEY_MAP[e.key];
          if (special) {
            sendCmd({
              type: 'key',
              eventType: 'keyUp',
              key: special.key,
              code: special.code,
              windowsVirtualKeyCode: special.keyCode,
              modifiers: getModifiers(e),
            });
          }
        }}
      />
    </div>
  );
});

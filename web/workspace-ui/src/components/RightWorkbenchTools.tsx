import { useBrowserWorkbench } from '../live/browser';
import { useWorkspaceData } from '../live/WorkspaceData';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Globe, Hand, Play, Plus, RotateCw, X } from 'lucide-react';

export const RoppoBrowserView: React.FC<{
  onInsertReference: (text: string) => void;
}> = ({ onInsertReference }) => {
  const live = useWorkspaceData();
  const browser = useBrowserWorkbench(live?.selected, live?.ensureThread, live?.report);
  const pages = browser.session?.tabs ?? [];
  const activePage = pages.find(tab => tab.active) ?? pages[0];
  const currentUrl = activePage?.url ?? '';
  const [urlDraft, setUrlDraft] = useState(currentUrl);
  const userControl = !!browser.session?.controlledByYou;
  useEffect(() => setUrlDraft(currentUrl), [currentUrl]);
  const pageData = {
    title: activePage?.title || browser.session?.title || currentUrl || '内置浏览器',
    summary: browser.enabled === false ? '浏览器未启用。'
      : browser.session ? '' : '输入网址或新建浏览器标签页。',
  };
  const navigate = (nextUrl: string) => {
    const clean = nextUrl.trim();
    if (!live || !clean) return;
    const url = /^[a-z][a-z0-9+.-]*:/i.test(clean) ? clean : 'https://' + clean;
    void browser.perform({ action: 'navigate', url });
  };

  const goStep = (delta: -1 | 1) => {
    if (live) void browser.perform({ action: delta === -1 ? 'back' : 'forward' });
  };

  const reload = () => {
    if (live && browser.session) void browser.perform({ action: 'reload' });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 9, height: '100%' }}>
      {/* Browser page tabs */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
        {pages.map((p, i) => {
          const active = p.id === activePage?.id;
          return (
            <div
              key={p.id}
              onClick={() => {
                if (live) void browser.perform({ action: 'select_tab', tab: p.id });
              }}
              style={{
                height: 25,
                padding: '0 8px',
                borderRadius: 999,
                background: active ? 'var(--workspace-control-hover, #EFEFF2)' : 'var(--workspace-control-hover, #F8F8FA)',
                fontSize: 11.2,
                fontWeight: active ? 600 : 450,
                color: active ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-subtle, #71717A)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                cursor: 'pointer',
              }}
            >
              <Globe size={11} />
              <span>页面 {i + 1}</span>
              {pages.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (live) void browser.perform({ action: 'close_tab', tab: p.id });
                  }}
                  style={{ color: 'var(--workspace-subtle, #9A9AA3)', display: 'inline-flex' }}
                >
                  <X size={10.5} />
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          title="新建浏览器标签页"
          onClick={() => {
            if (live) void browser.perform({ action: 'new_tab', url: 'about:blank' });
          }}
          style={{
            width: 24,
            height: 24,
            borderRadius: 999,
            background: 'var(--workspace-control-hover, #F4F4F6)',
            color: 'var(--workspace-subtle, #52525B)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Plus size={12.5} />
        </button>
      </div>

      {/* Navigation + URL bar + Take Control */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          navigate(urlDraft);
        }}
        style={{ display: 'flex', alignItems: 'center', gap: 5 }}
      >
        <button
          type="button"
          disabled={!browser.session}
          onClick={() => goStep(-1)}
          style={{
            width: 26,
            height: 26,
            borderRadius: 999,
            background: 'var(--workspace-control-hover, #F4F4F6)',
            color: (!browser.session) ? 'var(--workspace-border-strong, #C4C4CC)' : 'var(--workspace-control-ink, #3F3F46)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ArrowLeft size={13} />
        </button>
        <button
          type="button"
          disabled={!browser.session}
          onClick={() => goStep(1)}
          style={{
            width: 26,
            height: 26,
            borderRadius: 999,
            background: 'var(--workspace-control-hover, #F4F4F6)',
            color: (!browser.session) ? 'var(--workspace-border-strong, #C4C4CC)' : 'var(--workspace-control-ink, #3F3F46)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ArrowRight size={13} />
        </button>
        <button
          type="button"
          onClick={reload}
          style={{
            width: 26,
            height: 26,
            borderRadius: 999,
            background: 'var(--workspace-control-hover, #F4F4F6)',
            color: 'var(--workspace-control-ink, #3F3F46)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <RotateCw size={12.5} />
        </button>
        <input
          aria-label="浏览器地址"
          value={urlDraft}
          onChange={(e) => setUrlDraft(e.target.value)}
          style={{
            flex: 1,
            height: 28,
            padding: '0 11px',
            borderRadius: 999,
            background: 'var(--workspace-control, #F6F6F8)',
            border: '1px solid var(--workspace-border, #ECECF0)',
            fontSize: 11.8,
            color: 'var(--workspace-control-ink, #18181B)',
          }}
        />
        <button
          type="button"
          onClick={() => void browser.toggleControl()}
          style={{
            height: 28,
            padding: '0 10px',
            borderRadius: 999,
            background: userControl ? 'var(--roppo-active, #18181B)' : 'var(--workspace-control-hover, #F4F4F6)',
            color: userControl ? 'var(--roppo-on-active, #FFFFFF)' : 'var(--workspace-control-ink, #3F3F46)',
            fontSize: 11.2,
            fontWeight: 500,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
          }}
        >
          {userControl ? <Play size={11} /> : <Hand size={11.5} />}
          {userControl ? '交回助理' : '接管'}
        </button>
      </form>

      {/* Viewport */}
      <div
        style={{
          flex: 1,
          borderRadius: 16,
          border: '1px solid var(--workspace-border, #EFEFF2)',
          background: 'var(--workspace-control, #FFFFFF)',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 11,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11, color: 'var(--workspace-subtle, #8E8E95)' }}>
            {userControl ? '手动接管中' : browser.connected ? '沙箱浏览器已连接' : '尚未连接'}
          </span>
          <button
            type="button"
            disabled={!currentUrl}
            onClick={() =>
              onInsertReference(`[${pageData.title}](${currentUrl}) `)
            }
            style={{
              height: 24,
              padding: '0 10px',
              borderRadius: 999,
              background: 'var(--roppo-active, #18181B)',
              color: 'var(--roppo-on-active, #FFFFFF)',
              fontSize: 11,
            }}
          >
            引用页面
          </button>
        </div>

        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--workspace-control-ink, #18181B)' }}>
          {pageData.title}
        </h3>
        {live && browser.session && (
          <img
            ref={browser.image}
            alt={pageData.title}
            tabIndex={userControl ? 0 : -1}
            style={{ width: '100%', minHeight: 0, objectFit: 'contain' }}
            onClick={event => {
              const frame = browser.frame.current;
              const bounds = event.currentTarget.getBoundingClientRect();
              if (!userControl || !frame || !bounds.width || !bounds.height) return;
              void browser.input({ type: 'click', x: (event.clientX - bounds.left) * frame.width / bounds.width,
                y: (event.clientY - bounds.top) * frame.height / bounds.height });
              event.currentTarget.focus();
            }}
            onWheel={event => {
              const frame = browser.frame.current;
              const bounds = event.currentTarget.getBoundingClientRect();
              if (!userControl || !frame || !bounds.width || !bounds.height) return;
              const cap = (amount: number) => Math.max(-3000, Math.min(3000, amount));
              void browser.input({ type: 'wheel', x: (event.clientX - bounds.left) * frame.width / bounds.width,
                y: (event.clientY - bounds.top) * frame.height / bounds.height, deltaX: cap(event.deltaX), deltaY: cap(event.deltaY) });
            }}
            onKeyDown={event => {
              if (!userControl || event.key === 'Tab' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              const modifiers = Number(event.altKey) + 2 * Number(event.ctrlKey) + 4 * Number(event.metaKey) + 8 * Number(event.shiftKey);
              void browser.input(event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey
                ? { type: 'text', text: event.key } : { type: 'key', key: event.key, code: event.code, modifiers });
            }}
            onPaste={event => {
              const text = event.clipboardData.getData('text');
              if (userControl && text) {
                event.preventDefault();
                void browser.input({ type: 'text', text: text.slice(0, 4000) });
              }
            }}
          />
        )}
        {pageData.summary && <p style={{ margin: 0, fontSize: 12.6, color: 'var(--workspace-subtle, #52525B)', lineHeight: 1.6 }}>
          {pageData.summary}
        </p>}
      </div>
    </div>
  );
};

// Client half of @stevendinghaocheng-cpu/dsh-skyfall-npu.
//
// Renders a floating quick-ask window in the frame-wide `shell.overlay` slot.
// Pick a model + reasoning effort + permission preset, type a prompt, and it
// creates a new session, applies the choices, opens it and sends the prompt.

  window.__ModuleLoader__.load({
    id: '@stevendinghaocheng-cpu/dsh-skyfall-npu',
    factory(require) {
      const React = require('react');
      const ReactDOM = require('react-dom');
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;

    const findRootContainer = () => {
      for (const el of document.body.children) {
        if (Object.keys(el).some((k) => k.startsWith('__reactContainer'))) return el;
      }
      return document.body;
    };

    const DICTS = {
      en: {
        quickAsk: 'Quick ask',
        placeholder: 'Type a prompt, Enter to send…',
        model: 'Model',
        effort: 'Reasoning effort',
        permission: 'Permission',
        send: 'Send',
        sending: 'Sending…',
        close: 'Collapse',
        failed: 'Failed to send',
        noEffort: 'No effort options',
        pickModel: 'Select a model',
      },
      zh: {
        quickAsk: '快速提问',
        placeholder: '输入提示词，回车发送…',
        model: '模型',
        effort: '推理强度',
        permission: '权限',
        send: '发送',
        sending: '发送中…',
        close: '收起',
        failed: '发送失败',
        noEffort: '无强度选项',
        pickModel: '选择模型',
      },
      ja: {
        quickAsk: 'クイック質問',
        placeholder: 'プロンプトを入力、Enter で送信…',
        model: 'モデル',
        effort: '推論強度',
        permission: '権限',
        send: '送信',
        sending: '送信中…',
        close: '閉じる',
        failed: '送信に失敗',
        noEffort: '強度なし',
        pickModel: 'モデルを選択',
      },
    };

    function FloatWindow(ctx) {
      return function Component() {
      const portalTarget = findRootContainer();
      const t = ctx.locale.bind('dsh-skyfall');
      const [open, setOpen] = useState(false);
      const [text, setText] = useState('');
      const [catalog, setCatalog] = useState(null);
      const [permCatalog, setPermCatalog] = useState(null);
      const [provider, setProvider] = useState('');
      const [model, setModel] = useState('');
      const [effort, setEffort] = useState('');
      const [preset, setPreset] = useState('');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const inputRef = useRef(null);
      const pillRef = useRef(null);

      useEffect(() => {
        if (!open) return;
        let cancelled = false;
        // Defensive: remote channels may be absent (missing inject) — never
        // throw synchronously inside the effect or React unmounts the portal.
        const remote = ctx.remote || {};
        const modelsApi = remote.models || null;
        const permApi = remote.permissionPresets || null;
        // Both catalog() calls return a Result wrapper { ok, value } — unwrap.
        Promise.all([
          modelsApi?.catalog?.().then((r) => (r && r.ok ? r.value : null)).catch(() => null) ?? Promise.resolve(null),
          permApi?.catalog?.().then((r) => (r && r.ok ? r.value : null)).catch(() => null) ?? Promise.resolve(null),
        ]).then(([mc, pc]) => {
          if (cancelled) return;
          if (mc) {
            setCatalog(mc);
            const d = mc.default || {};
            if (d.provider && d.model) {
              setProvider(d.provider);
              setModel(d.model);
              setEffort(d.reasoningEffort || '');
            } else {
              // No default: preselect the first model so Send works immediately.
              const g = (mc.groups || [])[0];
              const m = g && (g.models || [])[0];
              if (g && m) {
                setProvider(g.id);
                setModel(m.id);
                setEffort(m.reasoning?.defaultEffort || '');
              }
            }
          }
          if (pc) {
            setPermCatalog(pc);
            if (pc.defaultPreset) {
              setPreset(pc.defaultPreset);
            } else {
              const o = (pc.options || [])[0];
              if (o) setPreset(o.value);
            }
          }
        });
        inputRef.current?.focus();
        return () => { cancelled = true; };
      }, [open]);

      // Resolve reasoning efforts for the currently selected model.
      const selectedModelEntry = (() => {
        if (!catalog || !provider || !model) return null;
        const group = (catalog.groups || []).find((g) => g.id === provider);
        return group ? (group.models || []).find((m) => m.id === model) || null : null;
      })();
      const efforts = selectedModelEntry?.reasoning?.efforts || [];

      const onModelChange = (nextProvider, nextModel) => {
        setProvider(nextProvider);
        setModel(nextModel);
        const group = (catalog?.groups || []).find((g) => g.id === nextProvider);
        const entry = group ? (group.models || []).find((m) => m.id === nextModel) : null;
        setEffort(entry?.reasoning?.defaultEffort || '');
      };

      const send = async () => {
        const prompt = text.trim();
        if (!prompt || !provider || !model || busy) return;
        setBusy(true);
        setError('');
        try {
          const remote = ctx.remote || {};
          if (!remote.session) throw new Error('remote session unavailable');
          const rawCreated = await remote.session.create({});
          // session.create may return a Result wrapper { ok, value } — unwrap.
          const created = rawCreated && rawCreated.ok !== undefined && rawCreated.value !== undefined ? rawCreated.value : rawCreated;
          const sessionId = created?.sessionId;
          if (!sessionId) throw new Error('session.create returned no sessionId');
          const selection = { sessionId, provider, model };
          if (effort) selection.reasoningEffort = effort;
          await ctx.remote.session.selectModel(selection);
          if (preset) {
            await remote.permissionPresets?.set?.({ sessionId, preset });
          }
          ctx.uiWorkspace?.openSession?.(sessionId);
          await ctx.remote.session.prompt({
            requestId: `dsh-skyfall:${Date.now()}:${Math.random().toString(36).slice(2)}`,
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text: prompt }],
          });
          setText('');
          setOpen(false);
        } catch (e) {
          setError(e?.message || String(e));
        } finally {
          setBusy(false);
        }
      };

      const style = {
        pill: {
          position: 'fixed', right: 16, bottom: 16, zIndex: 9999,
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '10px 16px', borderRadius: 999,
          background: 'rgba(17,18,22,0.82)', color: '#f4f4f5',
          border: '1px solid rgba(255,255,255,0.14)',
          fontSize: 14, fontWeight: 600, cursor: 'pointer',
          backdropFilter: 'blur(20px) saturate(1.2)',
          WebkitBackdropFilter: 'blur(20px) saturate(1.2)',
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
        },
        panel: {
          position: 'fixed', right: 16, bottom: 16, zIndex: 9999,
          width: 360, maxWidth: 'calc(100vw - 32px)',
          background: 'rgba(17,18,22,0.88)', color: '#f4f4f5',
          border: '1px solid rgba(255,255,255,0.14)',
          borderRadius: 18, padding: 14,
          backdropFilter: 'blur(28px) saturate(1.2)',
          WebkitBackdropFilter: 'blur(28px) saturate(1.2)',
          boxShadow: '0 14px 40px rgba(0,0,0,0.52), 0 0 0 1px rgba(77,107,254,0.18)',
          display: 'flex', flexDirection: 'column', gap: 10,
          fontSize: 14,
        },
        label: { fontSize: 12, fontWeight: 600, color: 'rgba(244,244,245,0.72)', marginBottom: 4, display: 'block' },
        input: {
          width: '100%', boxSizing: 'border-box',
          border: '1px solid rgba(255,255,255,0.14)', borderRadius: 12,
          background: 'rgba(255,255,255,0.06)', color: '#f4f4f5',
          padding: '10px 11px', fontSize: 14, fontFamily: 'inherit',
          outline: 'none',
        },
        row: { display: 'flex', gap: 8 },
        half: { flex: 1 },
        sendBtn: {
          background: '#4d6bfe', color: '#fff', border: 'none',
          borderRadius: 12, padding: '10px 14px', fontSize: 14,
          fontWeight: 600, cursor: 'pointer',
        },
        closeBtn: {
          background: 'transparent', color: 'rgba(244,244,245,0.72)', border: '1px solid rgba(255,255,255,0.14)',
          borderRadius: 12, padding: '10px 12px', fontSize: 14, cursor: 'pointer',
        },
      };

      if (!open) {
        return ReactDOM.createPortal(h('button', {
          ref: pillRef,
          style: style.pill, onClick: () => setOpen(true),
          'aria-label': t('quickAsk'),
        }, '⚡ ', t('quickAsk')), portalTarget);
      }

      return ReactDOM.createPortal(h('div', { style: style.panel, role: 'dialog', 'aria-label': t('quickAsk') },
        h('textarea', {
          ref: inputRef,
          style: { ...style.input, minHeight: 84, resize: 'vertical' },
          value: text,
          placeholder: t('placeholder'),
          onChange: (e) => setText(e.target.value),
          onKeyDown: (e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
          },
        }),
        h('label', null,
          h('span', { style: style.label }, t('model')),
          h('select', {
            style: style.input,
            value: provider && model ? `${provider}|${model}` : '',
            onChange: (e) => {
              const [p, m] = e.target.value.split('|');
              if (p && m) onModelChange(p, m);
            },
          },
            h('option', { value: '' }, t('pickModel')),
            (catalog?.groups || []).map((g) =>
              h('optgroup', { key: g.id, label: g.name || g.id },
                (g.models || []).map((m) =>
                  h('option', { key: `${g.id}|${m.id}`, value: `${g.id}|${m.id}` },
                    m.name || m.id)
                )
              )
            )
          )
        ),
        h('div', { style: style.row },
          h('label', { style: style.half },
            h('span', { style: style.label }, t('effort')),
            h('select', {
              style: style.input,
              value: effort,
              disabled: efforts.length === 0,
              onChange: (e) => setEffort(e.target.value),
            },
              h('option', { value: '' }, efforts.length ? '—' : t('noEffort')),
              efforts.map((ef) =>
                h('option', { key: ef.id, value: ef.id }, ef.name || ef.id)
              )
            )
          ),
          h('label', { style: style.half },
            h('span', { style: style.label }, t('permission')),
            h('select', {
              style: style.input,
              value: preset,
              onChange: (e) => setPreset(e.target.value),
            },
              (permCatalog?.options || []).map((o) =>
                h('option', { key: o.value, value: o.value }, o.name || o.value)
              )
            )
          )
        ),
        error ? h('div', { style: { color: '#fca5a5', fontSize: 13 } }, `${t('failed')}: ${error}`) : null,
        h('div', { style: style.row },
          h('button', { style: { ...style.sendBtn, flex: 1 }, onClick: send, disabled: busy || !text.trim() || !model },
            busy ? t('sending') : t('send')),
          h('button', { style: style.closeBtn, onClick: () => setOpen(false) }, t('close'))
        )
      ), portalTarget);
      };
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote:models', 'remote:session', 'remote:permissionPresets', 'uiWorkspace'],
      // 'remote' bare entry provides the ctx.remote proxy object itself;
      // 'remote:<ns>' entries register the individual channels on it.
      // Without 'remote', ctx.remote is undefined and .models.catalog()
      // throws synchronously in the effect, crashing the portal (unmountError).
      // 'uiWorkspace' is the cordis service behind ctx.uiWorkspace.openSession
      // (send path); without it the reflect proxy throws
      // `cannot get property "uiWorkspace" without inject`.
      apply(ctx) {
        for (const [locale, dict] of Object.entries(DICTS)) {
          try { ctx.locale.register('dsh-skyfall', locale, dict); } catch { /* duplicate */ }
        }
        const Component = FloatWindow(ctx);
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            { name: 'shell.overlay', id: 'dsh-skyfall-float', order: 10 },
            Component
          )
        );
      },
    };
  },
});

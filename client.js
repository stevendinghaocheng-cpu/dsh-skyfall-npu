// Client half of @stevendinghaocheng-cpu/dsh-skyfall.
//
// Renders a floating quick-ask window in the frame-wide `shell.overlay` slot.
// Pick a model + reasoning effort + permission preset, type a prompt, and it
// creates a new session, applies the choices, opens it and sends the prompt.

window.__ModuleLoader__.load({
  id: '@stevendinghaocheng-cpu/dsh-skyfall',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;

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

      useEffect(() => {
        if (!open) return;
        let cancelled = false;
        Promise.all([
          ctx.remote.model.catalog().catch(() => null),
          ctx.remote.permissionPresets.catalog().catch(() => null),
        ]).then(([mc, pc]) => {
          if (cancelled) return;
          if (mc) {
            setCatalog(mc);
            const d = mc.default || {};
            if (d.provider && d.model) {
              setProvider(d.provider);
              setModel(d.model);
              setEffort(d.reasoningEffort || '');
            }
          }
          if (pc) {
            setPermCatalog(pc);
            if (pc.defaultPreset) setPreset(pc.defaultPreset);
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
          const created = await ctx.remote.session.create({});
          const sessionId = created.sessionId;
          const selection = { sessionId, provider, model };
          if (effort) selection.reasoningEffort = effort;
          await ctx.remote.session.selectModel(selection);
          if (preset) {
            await ctx.remote.permissionPresets.set({ sessionId, preset });
          }
          ctx.uiWorkspace.openSession(sessionId);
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
          background: '#1d4ed8', color: '#fff', border: 'none',
          fontSize: 14, fontWeight: 600, cursor: 'pointer',
          boxShadow: '0 6px 20px rgba(0,0,0,0.25)',
        },
        panel: {
          position: 'fixed', right: 16, bottom: 16, zIndex: 9999,
          width: 360, maxWidth: 'calc(100vw - 32px)',
          background: '#fff', color: '#111',
          borderRadius: 14, padding: 14,
          boxShadow: '0 12px 40px rgba(0,0,0,0.28)',
          display: 'flex', flexDirection: 'column', gap: 10,
          fontSize: 14,
        },
        label: { fontSize: 12, fontWeight: 600, color: '#555', marginBottom: 4, display: 'block' },
        input: {
          width: '100%', boxSizing: 'border-box',
          border: '1px solid #ccc', borderRadius: 8,
          padding: '8px 10px', fontSize: 14, fontFamily: 'inherit',
        },
        row: { display: 'flex', gap: 8 },
        half: { flex: 1 },
        sendBtn: {
          background: '#1d4ed8', color: '#fff', border: 'none',
          borderRadius: 8, padding: '9px 14px', fontSize: 14,
          fontWeight: 600, cursor: 'pointer',
        },
        closeBtn: {
          background: 'transparent', color: '#555', border: '1px solid #ddd',
          borderRadius: 8, padding: '9px 12px', fontSize: 14, cursor: 'pointer',
        },
      };

      if (!open) {
        return h('button', {
          style: style.pill, onClick: () => setOpen(true),
          'aria-label': t('quickAsk'),
        }, '⚡ ', t('quickAsk'));
      }

      return h('div', { style: style.panel, role: 'dialog', 'aria-label': t('quickAsk') },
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
        error ? h('div', { style: { color: '#b91c1c', fontSize: 13 } }, `${t('failed')}: ${error}`) : null,
        h('div', { style: style.row },
          h('button', { style: { ...style.sendBtn, flex: 1 }, onClick: send, disabled: busy || !text.trim() || !model },
            busy ? t('sending') : t('send')),
          h('button', { style: style.closeBtn, onClick: () => setOpen(false) }, t('close'))
        )
      );
      };
    }

    return {
      inject: ['slots', 'locale'],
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

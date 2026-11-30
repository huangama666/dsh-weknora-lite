window.__ModuleLoader__.load({
  id: 'dsh-weknora-lite-local',
  factory(require) {
    const { createElement: h, useEffect, useState } = require('react')
    const { Button, IconDatabaseOutlineRegular, Modal } = require('@deepseek-ai/dsh-client-ui-primitives')
    const panel = 'weknora-lite'
    const namespace = 'weknoraLiteSetup'
    const seenKey = 'dsh-weknora-lite-local.workspace-seen'
    const en = {
      panel: '企业知识库', title: 'Set up 企业知识库', close: 'Close', later: 'Later', hide: 'Run in background', install: 'Install and connect', retry: 'Try again', enter: 'Open the knowledge base',
      status: 'Installation status', loading: 'Opening the knowledge base…', viewUnavailable: 'Could not open the local knowledge base.',
      description: 'WeKnora runs on this Mac and uses the two local Ollama models below.', progress: 'Installation progress',
      ready: 'Ready', missing: 'Required', pending: 'Waiting', installing: 'Installing', failed: 'Failed',
      ollama: 'Ollama service', embedding: 'Qwen3 Embedding 0.6B', chat: 'Qwen3 8B', weknora: 'WeKnora Lite', connect: 'Connect and load the local models',
      unavailable: 'Unable to check dependencies. Open the Harness Web interface on this Mac and try again.',
    }
    const zh = {
      panel: '企业知识库', title: '配置企业知识库', close: '关闭', later: '稍后', hide: '转到后台', install: '安装并连接', retry: '重试', enter: '进入企业知识库',
      status: '安装状态', loading: '正在打开企业知识库…', viewUnavailable: '暂时无法打开本地知识库。',
      description: 'WeKnora 在这台 Mac 上运行，使用下列两个 Ollama 本地模型。', progress: '安装进度',
      ready: '已就绪', missing: '待安装', pending: '等待中', installing: '安装中', failed: '失败',
      ollama: 'Ollama 服务', embedding: 'Qwen3 Embedding 0.6B', chat: 'Qwen3 8B', weknora: 'WeKnora Lite', connect: '连接并加载本地模型',
      unavailable: '暂时无法检查依赖。请在这台 Mac 上打开 Harness Web 界面后重试。',
    }

    async function request(method, signal) {
      const result = await fetch(new URL('weknora-lite/setup', document.baseURI), {
        method, signal, headers: method === 'POST' ? { 'x-weknora-setup': 'install' } : undefined,
      })
      if (!result.ok) throw new Error('setup request failed')
      return result.json()
    }

    function firstOpen() {
      try {
        if (localStorage.getItem(seenKey) === 'yes') return false
        localStorage.setItem(seenKey, 'yes')
        return true
      } catch (_error) {
        return true
      }
    }

    function Workspace({ t }) {
      const [status, setStatus] = useState(null)
      const [dialog, setDialog] = useState(false)
      const [problem, setProblem] = useState(false)
      const [submitting, setSubmitting] = useState(false)
      const [view, setView] = useState(null)
      const [viewError, setViewError] = useState(false)
      const [viewAttempt, setViewAttempt] = useState(0)
      const running = status?.phase === 'installing' || submitting
      const ready = status?.phase === 'ready'
      const progress = status ? Math.floor(status.steps.reduce((sum, step) => sum + step.fraction, 0) * 100 / status.steps.length) : 0

      useEffect(() => {
        const lifetime = new AbortController()
        request('GET', lifetime.signal).then(value => {
          if (lifetime.signal.aborted) return
          setStatus(value)
          setDialog(firstOpen())
        }, () => { if (!lifetime.signal.aborted) setProblem(true) })
        return () => lifetime.abort()
      }, [])

      useEffect(() => {
        if (!running) return undefined
        const lifetime = new AbortController()
        let timer
        async function poll() {
          try {
            const value = await request('GET', lifetime.signal)
            setStatus(value)
            if (value.phase === 'installing') timer = setTimeout(poll, 1100)
          } catch (_error) {
            if (!lifetime.signal.aborted) { setProblem(true); timer = setTimeout(poll, 2200) }
          }
        }
        timer = setTimeout(poll, 1100)
        return () => { lifetime.abort(); clearTimeout(timer) }
      }, [running])

      useEffect(() => {
        if (!ready) return undefined
        const lifetime = new AbortController()
        setViewError(false)
        fetch(new URL('api/weknora-lite/view', document.baseURI), {
          method: 'POST', signal: lifetime.signal, headers: { 'content-type': 'application/json' }, body: '{}',
        }).then(async response => {
          if (!response.ok) throw new Error('workspace unavailable')
          const { url } = await response.json()
          if (!lifetime.signal.aborted) setView(url)
        }).catch(_error => { if (!lifetime.signal.aborted) setViewError(true) })
        return () => lifetime.abort()
      }, [ready, viewAttempt])

      async function install() {
        setSubmitting(true)
        setProblem(false)
        try { setStatus(await request('POST')) }
        catch (_error) { setProblem(true) }
        finally { setSubmitting(false) }
      }

      return h('section', {
        'aria-label': t('panel'), 'data-weknora-panel': '',
        style: { display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0, minHeight: 0 },
      },
        h('header', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', padding: '8px 16px', flexShrink: 0 } },
          h('h1', { style: { fontSize: '16px', fontWeight: 500, margin: 0 } }, t('panel')),
          h(Button, { size: 'sm', variant: 'outline', onClick: () => setDialog(true) }, t('status'))),
        ready && view ? h('iframe', {
          src: view, title: t('panel'), sandbox: 'allow-scripts allow-same-origin allow-forms allow-downloads',
          style: { width: '100%', flex: '1 1 auto', minHeight: 0, border: 0 },
        }) : h('div', { style: { padding: '16px' } },
          problem ? h('p', { role: 'alert' }, t('unavailable')) : null,
          viewError ? h('div', { role: 'alert' },
            h('p', null, t('viewUnavailable')), h(Button, { variant: 'outline', onClick: () => setViewAttempt(attempt => attempt + 1) }, t('retry')))
            : h('p', { role: 'status' }, t(ready || !status ? 'loading' : 'description'))),
        h(Modal, {
          open: dialog,
          onClose: () => setDialog(false),
          title: t('title'), closeLabel: t('close'), description: t('description'),
          footer: h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', width: '100%' } },
            ready ? h(Button, { variant: 'primary', onClick: () => setDialog(false), 'data-modal-autofocus': '' }, t('enter'))
              : h(Button, { onClick: () => setDialog(false) }, t(running ? 'hide' : 'later')),
            ready ? null : h(Button, { variant: 'primary', disabled: running, onClick: install, 'data-modal-autofocus': '' }, t(status?.phase === 'failed' || problem ? 'retry' : 'install'))),
        },
        problem ? h('p', { role: 'alert' }, t('unavailable')) : null,
        h('ul', { style: { display: 'grid', gap: '8px', padding: 0, margin: '0 0 16px', listStyle: 'none' } },
          status?.steps.map(step => h('li', { key: step.id },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '12px' } },
              h('span', null, t(step.id)), h('span', null, t(step.state))),
            step.error ? h('p', { role: 'alert', style: { overflowWrap: 'anywhere' } }, step.error) : null))),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
          h('progress', { value: progress, max: 100, 'aria-label': t('progress'), style: { width: '100%' } }), h('span', null, `${progress}%`))),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(namespace)
        ctx.effect(() => ctx.locale.register(namespace, { en, zh }))
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel, locale: namespace }, Workspace)))
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: panel, order: 5, label: () => t('panel'), locale: namespace,
        }, ({ size }) => h(IconDatabaseOutlineRegular, { size, 'aria-hidden': true }))))
      },
    }
  },
})
